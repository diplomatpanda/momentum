import { createHash } from "node:crypto";
import { canonicalJson } from "../../scripts/m20-canonical-json.mjs";
import type { RunScope } from "../../worker/types";
import type { getDb } from "./client";
import {
  coordinatorLiveEditError,
  type CoordinatorProposal,
  // @ts-expect-error Node's strip-only test runner needs the explicit source extension.
} from "../coordinator-codec.ts";
import {
  readCoordinatorOwnerReviewInTransaction,
  // @ts-expect-error Node's strip-only test runner needs the explicit source extension.
} from "./coordinator-read.ts";
import {
  coordinatorProposalSelectionFingerprint,
  // @ts-expect-error Node's strip-only test runner needs the explicit source extension.
} from "./coordinator-edit.ts";

type Tx = ReturnType<typeof getDb>["sql"];
type Row = Record<string, unknown>;

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/;
const APPROVAL_DOMAIN = "momentum:m17-coordinator-approval:v1\0";

export class CoordinatorAcceptanceError extends Error {
  readonly reason: "conflict" | "integrity" | "invalid" | "stale";

  constructor(
    message: string,
    reason: CoordinatorAcceptanceError["reason"] = "conflict",
  ) {
    super(message);
    this.name = "CoordinatorAcceptanceError";
    this.reason = reason;
  }
}

export type CoordinatorAcceptanceInput = {
  requestId: string;
  runId: string;
  expectedVersion: number;
  proposalVersion: number;
  immutableArtifactChecksum: string;
  selectionFingerprint: string;
  selectedItemIds: string[];
};

export type CoordinatorAcceptedProof = {
  requestId: string;
  runId: string;
  expectedVersion: number;
  acceptedVersion: number;
  proposalVersion: number;
  immutableArtifactChecksum: string;
  selectionFingerprint: string;
  selectedItemIds: string[];
  approvalFingerprint: string;
  eventSequence: number;
};

export type CoordinatorAcceptanceResult = {
  created: boolean;
  proof: CoordinatorAcceptedProof;
};

function fail(
  reason: CoordinatorAcceptanceError["reason"],
  message: string,
): never {
  throw new CoordinatorAcceptanceError(message, reason);
}

function uuid(value: unknown, field: string) {
  if (typeof value !== "string" || !UUID_V4.test(value))
    fail("invalid", `${field} must be a UUID-v4.`);
  return value.toLowerCase();
}

function version(value: unknown, field: string) {
  if (!Number.isSafeInteger(value) || Number(value) < 1)
    fail("invalid", `${field} must be a positive safe integer.`);
  return Number(value);
}

function checksum(value: unknown, field: string) {
  if (typeof value !== "string" || !SHA256.test(value))
    fail("invalid", `${field} must be a lowercase SHA-256 checksum.`);
  return value;
}

function selectedIds(values: unknown) {
  if (!Array.isArray(values) || values.length < 1 || values.length > 25)
    fail("invalid", "selectedItemIds must contain 1 through 25 items.");
  const normalized = values.map((value, index) =>
    uuid(value, `selectedItemIds[${index}]`),
  );
  if (new Set(normalized).size !== normalized.length)
    fail("invalid", "selectedItemIds must not contain duplicates.");
  return normalized.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function approvalIdentity(input: CoordinatorAcceptanceInput) {
  return {
    requestId: input.requestId,
    runId: input.runId,
    expectedVersion: input.expectedVersion,
    proposalVersion: input.proposalVersion,
    immutableArtifactChecksum: input.immutableArtifactChecksum,
    selectionFingerprint: input.selectionFingerprint,
    selectedItemIds: input.selectedItemIds,
  };
}

function approvalFingerprint(input: CoordinatorAcceptanceInput) {
  return createHash("sha256")
    .update(
      Buffer.from(
        APPROVAL_DOMAIN + canonicalJson(approvalIdentity(input)),
        "utf8",
      ),
    )
    .digest("hex");
}

function normalizeInput(
  input: CoordinatorAcceptanceInput,
): CoordinatorAcceptanceInput {
  const allowed = new Set([
    "requestId",
    "runId",
    "expectedVersion",
    "proposalVersion",
    "immutableArtifactChecksum",
    "selectionFingerprint",
    "selectedItemIds",
  ]);
  if (
    !input ||
    typeof input !== "object" ||
    Object.keys(input as unknown as Record<string, unknown>).some(
      (key) => !allowed.has(key),
    )
  )
    fail("invalid", "Coordinator acceptance input has unsupported fields.");
  const requestId = uuid(input.requestId, "requestId");
  const runId = uuid(input.runId, "runId");
  const expectedVersion = version(input.expectedVersion, "expectedVersion");
  const proposalVersion = version(input.proposalVersion, "proposalVersion");
  const immutableArtifactChecksum = checksum(
    input.immutableArtifactChecksum,
    "immutableArtifactChecksum",
  );
  const selectionFingerprint = checksum(
    input.selectionFingerprint,
    "selectionFingerprint",
  );
  return {
    requestId,
    runId,
    expectedVersion,
    proposalVersion,
    immutableArtifactChecksum,
    selectionFingerprint,
    selectedItemIds: selectedIds(input.selectedItemIds),
  };
}

function jsonValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

function rowString(row: Row, key: string) {
  if (typeof row[key] !== "string" || !row[key])
    fail("integrity", `Acceptance event is missing ${key}.`);
  return String(row[key]);
}

function eventProof(row: Row): CoordinatorAcceptedProof {
  const payload = jsonValue(row.payload);
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    fail("integrity", "Coordinator acceptance payload is malformed.");
  const value = payload as Record<string, unknown>;
  const expectedKeys = new Set([
    "action",
    "approvalRequestId",
    "expectedRunVersion",
    "acceptedRunVersion",
    "proposalVersion",
    "immutableArtifactChecksum",
    "selectionFingerprint",
    "selectedItemIds",
    "approvalFingerprint",
  ]);
  if (
    Object.keys(value).length !== expectedKeys.size ||
    Object.keys(value).some((key) => !expectedKeys.has(key))
  )
    fail("integrity", "Coordinator acceptance payload shape is invalid.");
  if (value.action !== "accept")
    fail("integrity", "Coordinator acceptance action is invalid.");
  const eventRequestId = rowString(row, "request_id");
  const payloadRequestId = uuid(value.approvalRequestId, "approvalRequestId");
  if (eventRequestId !== payloadRequestId)
    fail("integrity", "Coordinator acceptance request identity is invalid.");
  const selected = selectedIds(value.selectedItemIds);
  const proof = {
    requestId: eventRequestId,
    runId: rowString(row, "run_id"),
    expectedVersion: version(value.expectedRunVersion, "expectedRunVersion"),
    acceptedVersion: version(value.acceptedRunVersion, "acceptedRunVersion"),
    proposalVersion: version(value.proposalVersion, "proposalVersion"),
    immutableArtifactChecksum: checksum(
      value.immutableArtifactChecksum,
      "immutableArtifactChecksum",
    ),
    selectionFingerprint: checksum(
      value.selectionFingerprint,
      "selectionFingerprint",
    ),
    selectedItemIds: selected,
    approvalFingerprint: checksum(
      value.approvalFingerprint,
      "approvalFingerprint",
    ),
    eventSequence: version(row.sequence, "event sequence"),
  } satisfies CoordinatorAcceptedProof;
  if (proof.acceptedVersion !== proof.expectedVersion + 1)
    fail("integrity", "Coordinator acceptance version pair is invalid.");
  const expectedIdentity = approvalFingerprint({
    requestId: proof.requestId,
    runId: proof.runId,
    expectedVersion: proof.expectedVersion,
    proposalVersion: proof.proposalVersion,
    immutableArtifactChecksum: proof.immutableArtifactChecksum,
    selectionFingerprint: proof.selectionFingerprint,
    selectedItemIds: proof.selectedItemIds,
  });
  if (proof.approvalFingerprint !== expectedIdentity)
    fail("integrity", "Coordinator acceptance identity checksum is invalid.");
  return proof;
}

function assertSameProof(
  input: CoordinatorAcceptanceInput,
  proof: CoordinatorAcceptedProof,
) {
  const expected = approvalIdentity(input);
  const saved = {
    requestId: proof.requestId,
    runId: proof.runId,
    expectedVersion: proof.expectedVersion,
    proposalVersion: proof.proposalVersion,
    immutableArtifactChecksum: proof.immutableArtifactChecksum,
    selectionFingerprint: proof.selectionFingerprint,
    selectedItemIds: proof.selectedItemIds,
  };
  if (canonicalJson(saved) !== canonicalJson(expected))
    fail(
      "conflict",
      "Approval request ID belongs to a different coordinator review.",
    );
}

async function readExistingAcceptance(tx: Tx, requestId: string) {
  const [row] = await tx`
    SELECT run_id,sequence,type,request_id,payload
    FROM run_events
    WHERE request_id=${requestId}
    FOR UPDATE
  `;
  if (!row) return null;
  if (String(row.type) !== "accepted")
    fail("conflict", "Approval request ID belongs to another run event.");
  return eventProof(row as Row);
}

export function assertSelectedProposalItems(
  proposal: CoordinatorProposal,
  selected: string[],
) {
  const edits = new Map(
    [
      ...proposal.projectEdits,
      ...proposal.questEdits,
      ...proposal.prerequisiteEdits,
    ].map((edit) => [edit.itemId, edit] as const),
  );
  const selectedIds = new Set(selected);
  for (const id of selectedIds) {
    const edit = edits.get(id);
    if (!edit) fail("conflict", "A selected proposal item is stale.");
    const payload = edit.payload as Record<string, unknown>;
    for (const field of [
      "projectId",
      "questId",
      "prerequisiteQuestId",
      "parentQuestId",
      "milestoneId",
    ]) {
      const reference = payload[field];
      if (
        typeof reference === "string" &&
        edits.has(reference) &&
        !selectedIds.has(reference)
      )
        fail("conflict", "Also select its required project or quest.");
    }
  }
}

async function readPendingReview(tx: Tx, input: CoordinatorAcceptanceInput) {
  const [run] = await tx`
    SELECT r.id,r.request_id,r.status,r.review_state,r.version,r.scenario,
      r.adapter_id,r.scope AS run_scope,r.quest_id,r.content_item_id,
      ar.kind AS request_kind,ar.scope AS request_scope,ar.destination,
      ar.question,a.template_id
    FROM agent_runs r
    JOIN assistant_requests ar ON ar.id=r.assistant_request_id AND ar.owner_key=r.owner_key
    JOIN agents a ON a.id=r.agent_id AND a.owner_key=r.owner_key
    WHERE r.id=${input.runId} AND r.owner_key='local'
      AND r.run_kind='assistant_coordinator'
    FOR UPDATE OF r,ar
  `;
  if (!run) fail("stale", "Coordinator run is missing.");
  if (
    run.status !== "completed" ||
    run.review_state !== "pending" ||
    Number(run.version) !== input.expectedVersion
  )
    fail(
      "conflict",
      "Coordinator review is no longer pending at the expected version.",
    );
  if (
    run.scenario !== "draft" ||
    (run.adapter_id !== "mock" &&
      run.adapter_id !== "opencode" &&
      run.adapter_id !== "opencode-go") ||
    run.quest_id !== null ||
    run.content_item_id !== null ||
    run.request_kind !== "coordinator" ||
    (run.destination !== "mock" && run.destination !== "opencode") ||
    run.template_id !== "movement"
  )
    fail("integrity", "Coordinator run identity is invalid.");
  const requestScope = jsonValue(run.request_scope);
  const runScope = jsonValue(run.run_scope);
  if (
    !requestScope ||
    !runScope ||
    typeof requestScope !== "object" ||
    typeof runScope !== "object"
  )
    fail("integrity", "Coordinator scope is malformed.");
  const scope = requestScope as Record<string, unknown>;
  const runScopeValue = runScope as Record<string, unknown>;
  const { kind: runKind, ...runScopeFields } = runScopeValue;
  const liveScope = scope.kind === "assistant_coordinator";
  const review = await readCoordinatorOwnerReviewInTransaction(tx, input.runId);
  if (!review) fail("integrity", "Coordinator review recipe is invalid.");
  const expectedSelectionFingerprint = liveScope
    ? coordinatorProposalSelectionFingerprint(
        input.runId,
        review.selection.proposalVersion,
        review.selection.immutableArtifactChecksum,
        review.proposal.proposal,
        input.selectedItemIds,
      )
    : review.selection.selectionFingerprint;
  if (
    review.selection.proposalVersion !== input.proposalVersion ||
    review.selection.immutableArtifactChecksum !==
      input.immutableArtifactChecksum ||
    expectedSelectionFingerprint !== input.selectionFingerprint ||
    runKind !== "assistant_coordinator" ||
    (liveScope
      ? canonicalJson(runScopeValue) !== canonicalJson(scope)
      : canonicalJson(runScopeFields) !== canonicalJson(scope))
  )
    fail("conflict", "Coordinator approval identity is stale.");
  if (
    review.selection.proposalVersion !== input.proposalVersion ||
    review.selection.immutableArtifactChecksum !==
      input.immutableArtifactChecksum ||
    expectedSelectionFingerprint !== input.selectionFingerprint
  )
    fail("conflict", "Coordinator approval identity is stale.");
  const proposal = review.proposal.proposal;
  if (liveScope) {
    const { normalizeCoordinatorArtifact } =
      await import("../movement-execution");
    const validated = normalizeCoordinatorArtifact(
      canonicalJson(proposal),
      scope as RunScope,
    );
    if ("error" in validated) fail("invalid", validated.error);
  }
  if (proposal.goal !== review.request.question.trim())
    fail("integrity", "Coordinator artifact goal does not match its request.");
  assertSelectedProposalItems(proposal, input.selectedItemIds);
  return run;
}

export async function readCoordinatorAcceptedProofInTransaction(
  tx: Tx,
  runId: string,
): Promise<CoordinatorAcceptedProof | null> {
  const id = uuid(runId, "runId");
  const [run] = await tx`
    SELECT r.id,r.status,r.review_state,r.version,r.run_kind,
      r.scope AS run_scope,ar.scope AS request_scope,ar.question,
      ar.kind AS request_kind,ar.destination,a.template_id,
      artifact.body,artifact.checksum
    FROM agent_runs r
    JOIN assistant_requests ar ON ar.id=r.assistant_request_id AND ar.owner_key=r.owner_key
    JOIN agents a ON a.id=r.agent_id AND a.owner_key=r.owner_key
    LEFT JOIN run_artifacts artifact ON artifact.run_id=r.id
    WHERE r.id=${id} AND r.owner_key='local' AND r.run_kind='assistant_coordinator'
    FOR UPDATE OF r,ar
  `;
  if (!run) return null;
  if (run.status !== "completed" || run.review_state !== "accepted")
    return null;
  const events = await tx`
    SELECT run_id,sequence,type,request_id,payload
    FROM run_events WHERE run_id=${id} ORDER BY sequence
  `;
  const accepted = events.filter((event) => String(event.type) === "accepted");
  if (accepted.length !== 1 || accepted[0] !== events[events.length - 1])
    fail("integrity", "Coordinator acceptance event chain is invalid.");
  const live = run.destination === "opencode";
  if (
    (!live && events.length < 3) ||
    Number(events[0].sequence) !== 1 ||
    String(events[0].type) !== "queued" ||
    (!live && Number(events[1].sequence) !== 2) ||
    (!live && String(events[1].type) !== "assistant_completed")
  )
    fail("integrity", "Coordinator base event chain is invalid.");
  const proof = eventProof(accepted[0] as Row);
  if (
    proof.runId !== id ||
    proof.acceptedVersion !== Number(run.version) ||
    run.request_kind !== "coordinator" ||
    (run.destination !== "mock" && run.destination !== "opencode") ||
    run.template_id !== "movement" ||
    run.run_kind !== "assistant_coordinator" ||
    !run.body
  )
    fail("integrity", "Coordinator accepted version does not match its run.");
  const body = String(run.body);
  const artifactChecksum = createHash("sha256")
    .update(Buffer.from(body, "utf8"))
    .digest("hex");
  if (
    artifactChecksum !== proof.immutableArtifactChecksum ||
    String(run.checksum) !== artifactChecksum
  )
    fail("integrity", "Coordinator accepted artifact checksum is invalid.");
  const requestScope = jsonValue(run.request_scope);
  const runScope = jsonValue(run.run_scope);
  if (
    !requestScope ||
    !runScope ||
    typeof requestScope !== "object" ||
    typeof runScope !== "object"
  )
    fail("integrity", "Coordinator accepted scope is malformed.");
  const { kind, ...runScopeFields } = runScope as Record<string, unknown>;
  const scope = requestScope as Record<string, unknown>;
  const liveScope = scope.kind === "assistant_coordinator";
  if (
    kind !== "assistant_coordinator" ||
    (liveScope
      ? canonicalJson(runScope) !== canonicalJson(scope)
      : canonicalJson(runScopeFields) !== canonicalJson(scope)) ||
    !run.body
  )
    fail("integrity", "Coordinator accepted scope identity is invalid.");
  const review = await readCoordinatorOwnerReviewInTransaction(tx, id);
  if (!review) fail("integrity", "Coordinator accepted review is missing.");
  if (
    review.selection.proposalVersion !== proof.proposalVersion ||
    review.selection.immutableArtifactChecksum !==
      proof.immutableArtifactChecksum ||
    (run.destination === "opencode"
      ? coordinatorProposalSelectionFingerprint(
          id,
          review.selection.proposalVersion,
          review.selection.immutableArtifactChecksum,
          review.proposal.proposal,
          proof.selectedItemIds,
        )
      : review.selection.selectionFingerprint) !== proof.selectionFingerprint
  )
    fail("integrity", "Coordinator accepted selection identity is invalid.");
  const proposal = review.proposal.proposal;
  if (liveScope) {
    const editError = coordinatorLiveEditError(proposal);
    if (editError) fail("invalid", editError);
  }
  if (proposal.goal !== String(run.question).trim())
    fail("integrity", "Coordinator accepted artifact goal is invalid.");
  assertSelectedProposalItems(proposal, proof.selectedItemIds);
  return proof;
}

export async function acceptCoordinatorInTransaction(
  tx: Tx,
  rawInput: CoordinatorAcceptanceInput,
): Promise<CoordinatorAcceptanceResult> {
  const input = normalizeInput(rawInput);
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${input.requestId}, 136))`;
  const replay = await readExistingAcceptance(tx, input.requestId);
  if (replay) {
    assertSameProof(input, replay);
    return { created: false, proof: replay };
  }
  await readPendingReview(tx, input);
  const approval = approvalFingerprint(input);
  const acceptedVersion = input.expectedVersion + 1;
  const [updated] = await tx`
    SELECT COALESCE(MAX(sequence),0) AS sequence
    FROM run_events WHERE run_id=${input.runId}
  `;
  const sequence = Number(updated.sequence) + 1;
  await tx`
    INSERT INTO run_events
      (id,run_id,sequence,type,payload,request_id)
    VALUES
      (gen_random_uuid(),${input.runId},${sequence},'accepted',
       ${JSON.stringify({
         action: "accept",
         approvalRequestId: input.requestId,
         expectedRunVersion: input.expectedVersion,
         acceptedRunVersion: acceptedVersion,
         proposalVersion: input.proposalVersion,
         immutableArtifactChecksum: input.immutableArtifactChecksum,
         selectionFingerprint: input.selectionFingerprint,
         selectedItemIds: input.selectedItemIds,
         approvalFingerprint: approval,
       })}::text::jsonb,${input.requestId})
  `;
  const [updatedRun] = await tx`
    UPDATE agent_runs
    SET review_state='accepted',version=${acceptedVersion},updated_at=now()
    WHERE id=${input.runId} AND owner_key='local' AND run_kind='assistant_coordinator'
      AND status='completed' AND review_state='pending' AND version=${input.expectedVersion}
    RETURNING version
  `;
  if (!updatedRun) fail("stale", "Coordinator review changed while accepting.");
  return {
    created: true,
    proof: {
      ...input,
      acceptedVersion,
      approvalFingerprint: approval,
      eventSequence: sequence,
    },
  };
}

export async function acceptCoordinator(
  input: CoordinatorAcceptanceInput,
): Promise<CoordinatorAcceptanceResult> {
  const { getDb } = await import("./client");
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read", (tx) =>
    acceptCoordinatorInTransaction(tx, input),
  );
}
