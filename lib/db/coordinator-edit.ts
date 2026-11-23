import { createHash } from "node:crypto";
import type { RunScope } from "../../worker/types";
import type { getDb } from "./client";
import {
  coordinatorEditPayloadChecksum,
  coordinatorSelectionFingerprint,
  selectionDescriptor,
  validateCoordinatorProposal,
  type CoordinatorProposal,
  // @ts-expect-error Node's strip-only test runner needs the explicit source extension.
} from "../coordinator-codec.ts";
import { canonicalJson } from "../../scripts/m20-canonical-json.mjs";

type Tx = ReturnType<typeof getDb>["sql"];
type Row = Record<string, unknown>;
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/;
const replacementKeys =
  "prerequisiteEdits,projectEdits,questEdits,recommendations";

export class CoordinatorEditError extends Error {
  readonly reason: "conflict" | "integrity" | "invalid" | "stale";
  constructor(
    message: string,
    reason: CoordinatorEditError["reason"] = "conflict",
  ) {
    super(message);
    this.name = "CoordinatorEditError";
    this.reason = reason;
  }
}

export type CoordinatorEditInput = {
  requestId: string;
  runId: string;
  expectedVersion: number;
  baseArtifactChecksum: string;
  baseProposalVersion: number;
  replace: unknown;
};

export type CoordinatorEditResult = {
  created: boolean;
  proposalVersion: number;
  immutableArtifactChecksum: string;
  selectionFingerprint: string;
  proposal: CoordinatorProposal;
  eventSequence: number;
};

function fail(reason: CoordinatorEditError["reason"], message: string): never {
  throw new CoordinatorEditError(message, reason);
}
function uuid(value: unknown, field: string) {
  if (typeof value !== "string" || !UUID_V4.test(value))
    fail("invalid", `${field} must be a UUID-v4.`);
  return value.toLowerCase();
}
function positive(value: unknown, field: string) {
  if (!Number.isSafeInteger(value) || Number(value) < 1)
    fail("invalid", `${field} must be a positive integer.`);
  return Number(value);
}
function checksum(value: unknown, field: string) {
  if (typeof value !== "string" || !SHA256.test(value))
    fail("invalid", `${field} must be a lowercase SHA-256 checksum.`);
  return value;
}
function jsonValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}
function sha256(value: string) {
  return createHash("sha256").update(Buffer.from(value, "utf8")).digest("hex");
}
function exactObject(value: unknown, field: string) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail("invalid", `${field} must be an object.`);
  return value as Record<string, unknown>;
}

export function coordinatorEffectiveProposal(
  artifactBody: string,
  events: Row[],
): {
  proposal: CoordinatorProposal;
  proposalVersion: number;
  selectionFingerprint: string;
} {
  let proposal: CoordinatorProposal;
  try {
    proposal = validateCoordinatorProposal(JSON.parse(artifactBody));
  } catch {
    fail("integrity", "Coordinator artifact is malformed.");
  }
  let version = 1;
  let selectionFingerprint = "";
  for (const event of events) {
    if (String(event.type) !== "coordinator_edit") continue;
    const payload = exactObject(
      jsonValue(event.payload),
      "coordinator_edit payload",
    );
    const replacement = exactObject(
      payload.replace,
      "coordinator_edit payload.replace",
    );
    if (
      Object.keys(payload).sort().join(",") !==
        [
          "action",
          "baseArtifactChecksum",
          "baseProposalVersion",
          "proposalVersion",
          "replace",
          "requestId",
          "selectionFingerprint",
        ]
          .sort()
          .join(",") ||
      Object.keys(replacement).sort().join(",") !== replacementKeys
    )
      fail("integrity", "Coordinator edit event shape is invalid.");
    if (
      payload.action !== "edit" ||
      payload.requestId !== String(event.request_id ?? event.requestId) ||
      payload.baseArtifactChecksum !== sha256(artifactBody) ||
      Number(payload.baseProposalVersion) !== version ||
      Number(payload.proposalVersion) !== version + 1
    )
      fail("integrity", "Coordinator edit event chain is invalid.");
    proposal = validateCoordinatorProposal({
      ...proposal,
      projectEdits: replacement.projectEdits,
      questEdits: replacement.questEdits,
      prerequisiteEdits: replacement.prerequisiteEdits,
      recommendations: replacement.recommendations,
    });
    selectionFingerprint = checksum(
      payload.selectionFingerprint,
      "selectionFingerprint",
    );
    version += 1;
  }
  return { proposal, proposalVersion: version, selectionFingerprint };
}

export function coordinatorProposalSelectionFingerprint(
  runId: string,
  proposalVersion: number,
  artifactChecksum: string,
  proposal: CoordinatorProposal,
  selectedItemIds?: string[],
) {
  const allEdits = [
    ...proposal.projectEdits,
    ...proposal.questEdits,
    ...proposal.prerequisiteEdits,
  ];
  const selected = selectedItemIds ? new Set(selectedItemIds) : undefined;
  const edits = selected
    ? allEdits.filter((edit) => selected.has(edit.itemId))
    : allEdits;
  const selection = selectionDescriptor({
    runId,
    proposalVersion,
    immutableArtifactChecksum: artifactChecksum,
    items: edits.map((edit) => ({
      itemId: edit.itemId,
      kind: edit.kind,
      targetId: edit.targetId,
      expectedVersion: edit.expectedVersion,
      payloadChecksum: coordinatorEditPayloadChecksum(edit),
    })),
  });
  return coordinatorSelectionFingerprint(selection);
}

function normalizeInput(input: CoordinatorEditInput): CoordinatorEditInput {
  const value = exactObject(input, "edit");
  const allowed = new Set([
    "requestId",
    "runId",
    "expectedVersion",
    "baseArtifactChecksum",
    "baseProposalVersion",
    "replace",
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key)))
    fail("invalid", "Coordinator edit has unsupported fields.");
  return {
    requestId: uuid(value.requestId, "requestId"),
    runId: uuid(value.runId, "runId"),
    expectedVersion: positive(value.expectedVersion, "expectedVersion"),
    baseArtifactChecksum: checksum(
      value.baseArtifactChecksum,
      "baseArtifactChecksum",
    ),
    baseProposalVersion: positive(
      value.baseProposalVersion,
      "baseProposalVersion",
    ),
    replace: value.replace,
  };
}

export async function editCoordinatorInTransaction(
  tx: Tx,
  rawInput: CoordinatorEditInput,
): Promise<CoordinatorEditResult> {
  const input = normalizeInput(rawInput);
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${input.requestId},138))`;
  const [replay] = await tx`
    SELECT run_id,sequence,payload FROM run_events
    WHERE request_id=${input.requestId} AND type='coordinator_edit'
    FOR UPDATE
  `;
  if (replay) {
    const payload = exactObject(
      jsonValue(replay.payload),
      "coordinator_edit payload",
    );
    if (
      String(replay.run_id) !== input.runId ||
      payload.baseArtifactChecksum !== input.baseArtifactChecksum ||
      Number(payload.baseProposalVersion) !== input.baseProposalVersion ||
      canonicalJson(payload.replace) !== canonicalJson(input.replace)
    )
      fail(
        "conflict",
        "Edit request ID belongs to a different coordinator edit.",
      );
    const [artifact] =
      await tx`SELECT body,checksum FROM run_artifacts WHERE run_id=${input.runId}`;
    if (!artifact) fail("integrity", "Coordinator artifact is missing.");
    const events = await tx`SELECT type,payload,request_id FROM run_events
        WHERE run_id=${input.runId} AND sequence<=${Number(replay.sequence)}
        ORDER BY sequence`;
    const effective = coordinatorEffectiveProposal(
      String(artifact.body),
      events as Row[],
    );
    return {
      created: false,
      proposalVersion: effective.proposalVersion,
      immutableArtifactChecksum: String(artifact.checksum),
      selectionFingerprint: effective.selectionFingerprint,
      proposal: effective.proposal,
      eventSequence: Number(replay.sequence),
    };
  }
  const [run] = await tx`
    SELECT r.id,r.status,r.review_state,r.version,r.run_kind,r.scope,ar.scope AS request_scope
    FROM agent_runs r JOIN assistant_requests ar ON ar.id=r.assistant_request_id AND ar.owner_key=r.owner_key
    WHERE r.id=${input.runId} AND r.owner_key='local' AND r.run_kind='assistant_coordinator'
    FOR UPDATE OF r
  `;
  if (!run) fail("stale", "Coordinator review is missing.");
  if (
    run.status !== "completed" ||
    run.review_state !== "pending" ||
    Number(run.version) !== input.expectedVersion
  )
    fail(
      "conflict",
      "Coordinator review is no longer pending at the expected version.",
    );
  const [artifact] =
    await tx`SELECT body,checksum FROM run_artifacts WHERE run_id=${input.runId}`;
  if (!artifact || sha256(String(artifact.body)) !== String(artifact.checksum))
    fail("integrity", "Coordinator artifact checksum is invalid.");
  if (String(artifact.checksum) !== input.baseArtifactChecksum)
    fail("conflict", "Coordinator artifact changed since the edit preview.");
  const events =
    await tx`SELECT type,payload,request_id FROM run_events WHERE run_id=${input.runId} ORDER BY sequence`;
  const effective = coordinatorEffectiveProposal(
    String(artifact.body),
    events as Row[],
  );
  if (effective.proposalVersion !== input.baseProposalVersion)
    fail("conflict", "Coordinator proposal changed since the edit preview.");
  const replacement = exactObject(input.replace, "replace");
  if (Object.keys(replacement).sort().join(",") !== replacementKeys)
    fail("invalid", "Coordinator edit replacement is incomplete.");
  const proposal = validateCoordinatorProposal({
    ...effective.proposal,
    projectEdits: replacement.projectEdits,
    questEdits: replacement.questEdits,
    prerequisiteEdits: replacement.prerequisiteEdits,
    recommendations: replacement.recommendations,
  });
  const requestScope = exactObject(
    jsonValue(run.request_scope),
    "request scope",
  );
  if (requestScope.kind === "assistant_coordinator") {
    const { normalizeCoordinatorArtifact } =
      await import("../movement-execution");
    const validated = normalizeCoordinatorArtifact(
      canonicalJson(proposal),
      requestScope as RunScope,
    );
    if ("error" in validated) fail("invalid", validated.error);
  }
  const proposalVersion = effective.proposalVersion + 1;
  const selectionFingerprint = coordinatorProposalSelectionFingerprint(
    input.runId,
    proposalVersion,
    input.baseArtifactChecksum,
    proposal,
  );
  const sequence =
    Number(
      (
        await tx`SELECT COALESCE(MAX(sequence),0) AS sequence FROM run_events WHERE run_id=${input.runId}`
      )[0].sequence,
    ) + 1;
  await tx`
    INSERT INTO run_events (id,run_id,sequence,type,payload,request_id)
    VALUES (gen_random_uuid(),${input.runId},${sequence},'coordinator_edit',
      ${JSON.stringify({
        action: "edit",
        baseArtifactChecksum: input.baseArtifactChecksum,
        baseProposalVersion: input.baseProposalVersion,
        proposalVersion,
        replace: proposal && {
          projectEdits: proposal.projectEdits,
          questEdits: proposal.questEdits,
          prerequisiteEdits: proposal.prerequisiteEdits,
          recommendations: proposal.recommendations,
        },
        requestId: input.requestId,
        selectionFingerprint,
      })}::text::jsonb,${input.requestId})
  `;
  const [updated] = await tx`
    UPDATE agent_runs SET version=${input.expectedVersion + 1},updated_at=now()
    WHERE id=${input.runId} AND status='completed' AND review_state='pending' AND version=${input.expectedVersion}
    RETURNING version
  `;
  if (!updated) fail("stale", "Coordinator review changed while editing.");
  return {
    created: true,
    proposalVersion,
    immutableArtifactChecksum: input.baseArtifactChecksum,
    selectionFingerprint,
    proposal,
    eventSequence: sequence,
  };
}

export async function editCoordinator(rawInput: CoordinatorEditInput) {
  const { getDb } = await import("./client");
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read", (tx) =>
    editCoordinatorInTransaction(tx, rawInput),
  );
}
