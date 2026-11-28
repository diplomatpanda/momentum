import { createHash, randomUUID } from "node:crypto";
import { canonicalJson } from "../../scripts/m20-canonical-json.mjs";
import type { getDb } from "./client";
import { normalizeCoordinatorArtifact } from "../movement-execution";
import type { RunScope } from "../../worker/types";
import { readMovementSources, readMovementTarget } from "./movement-sources";
import {
  coordinatorEditPayloadChecksum,
  coordinatorProposalChecksum,
  coordinatorSelectionFingerprint,
  type CoordinatorEdit,
  type CoordinatorProposal,
  type CoordinatorProjectPayload,
  type CoordinatorQuestPayload,
  // @ts-expect-error Node's strip-only test runner needs the explicit source extension.
} from "../coordinator-codec.ts";
import {
  preflightCoordinatorTx,
  type CoordinatorPreflightInput,
  // @ts-expect-error Node's strip-only test runner needs the explicit source extension.
} from "./coordinator-preflight.ts";
import {
  readCoordinatorAcceptedProofInTransaction,
  type CoordinatorAcceptedProof,
  // @ts-expect-error Node's strip-only test runner needs the explicit source extension.
} from "./coordinator-acceptance.ts";
import {
  coordinatorEffectiveProposal,
  // @ts-expect-error Node's strip-only test runner needs the explicit source extension.
} from "./coordinator-edit.ts";
import {
  addQuestPrerequisiteTx,
  lockQuestEndpoints,
  lockQuestGraph,
  removeQuestPrerequisiteTx,
  // @ts-expect-error Node's strip-only test runner needs the explicit source extension.
} from "./quest-prerequisites.ts";
import {
  insertProjectTx,
  insertQuestTx,
  updateProjectTx,
  updateQuestTx,
  // @ts-expect-error Node's strip-only test runner needs the explicit source extension.
} from "./workspace.ts";

type Tx = ReturnType<typeof getDb>["sql"];
type Row = Record<string, unknown>;

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/;
const RESULT_DOMAIN = "momentum:m17-coordinator-apply-result:v1\0";

export class CoordinatorApplyError extends Error {
  readonly reason:
    "conflict" | "integrity" | "invalid" | "stale" | "unsupported";

  constructor(
    message: string,
    reason: CoordinatorApplyError["reason"] = "conflict",
  ) {
    super(message);
    this.name = "CoordinatorApplyError";
    this.reason = reason;
  }
}

export type CoordinatorApplyInput = { requestId: string; runId: string };

export type CoordinatorApplyResultItem = {
  itemId: string;
  kind: "project" | "quest" | "prerequisite";
  targetId: string;
  expectedVersion: number | null;
  resultingVersion: number;
};

export type CoordinatorApplyResult = {
  requestId: string;
  runId: string;
  acceptedRunVersion: number;
  proposalVersion: number;
  immutableArtifactChecksum: string;
  selectionFingerprint: string;
  approvalFingerprint: string;
  selectedItemIds: string[];
  items: CoordinatorApplyResultItem[];
};

export type CoordinatorApplyOutcome = {
  created: boolean;
  result: CoordinatorApplyResult;
};

function fail(reason: CoordinatorApplyError["reason"], message: string): never {
  throw new CoordinatorApplyError(message, reason);
}

function uuid(value: unknown, field: string) {
  if (typeof value !== "string" || !UUID_V4.test(value))
    fail("invalid", `${field} must be a UUID-v4.`);
  return value.toLowerCase();
}

function checksum(value: unknown, field: string) {
  if (typeof value !== "string" || !SHA256.test(value))
    fail("integrity", `${field} must be a lowercase SHA-256 checksum.`);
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

function resultChecksum(result: CoordinatorApplyResult) {
  return createHash("sha256")
    .update(Buffer.from(RESULT_DOMAIN + canonicalJson(result), "utf8"))
    .digest("hex");
}

function editIndex(proposal: CoordinatorProposal) {
  return new Map(
    [
      ...proposal.projectEdits,
      ...proposal.questEdits,
      ...proposal.prerequisiteEdits,
    ].map((edit) => [edit.itemId, edit] as const),
  );
}

function selectedEdits(proposal: CoordinatorProposal, itemIds: string[]) {
  const index = editIndex(proposal);
  return itemIds.map((itemId) => {
    const edit = index.get(itemId);
    if (!edit)
      fail(
        "integrity",
        `Selected item ${itemId} is missing from the artifact.`,
      );
    return edit;
  });
}

function descriptorItems(edits: CoordinatorEdit[]) {
  return edits
    .map((edit) => ({
      itemId: edit.itemId,
      kind: edit.kind,
      targetId: edit.targetId,
      expectedVersion: edit.expectedVersion,
      payloadChecksum: coordinatorEditPayloadChecksum(edit),
    }))
    .sort((a, b) => (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0));
}

function parseResult(row: Row): CoordinatorApplyResult {
  const value = jsonValue(row.result);
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail("integrity", "Coordinator apply result is malformed.");
  const result = value as CoordinatorApplyResult;
  const storedChecksum = checksum(row.result_checksum, "result_checksum");
  let computedChecksum: string;
  try {
    computedChecksum = resultChecksum(result);
  } catch {
    fail("integrity", "Coordinator apply result is malformed.");
  }
  if (computedChecksum !== storedChecksum)
    fail("integrity", "Coordinator apply result checksum is invalid.");
  return result;
}

export async function readCoordinatorApplyResult(tx: Tx, runId: string) {
  const [row] =
    await tx`SELECT result,result_checksum FROM coordinator_apply_results
    WHERE owner_key='local' AND run_id=${runId}`;
  if (!row) return null;
  const result = parseResult(row as Row);
  if (result.runId !== runId || !Array.isArray(result.items))
    fail("integrity", "Coordinator apply result identity is invalid.");
  return result;
}

function assertReplay(
  row: Row,
  input: CoordinatorApplyInput,
  proof: CoordinatorAcceptedProof,
): CoordinatorApplyResult {
  if (
    String(row.run_id) !== input.runId ||
    Number(row.accepted_run_version) !== proof.acceptedVersion ||
    Number(row.proposal_version) !== proof.proposalVersion ||
    String(row.immutable_artifact_checksum) !==
      proof.immutableArtifactChecksum ||
    String(row.selection_fingerprint) !== proof.selectionFingerprint ||
    String(row.approval_fingerprint) !== proof.approvalFingerprint
  )
    fail(
      "conflict",
      "Apply request ID belongs to a different coordinator batch.",
    );
  const savedIds = jsonValue(row.selected_item_ids);
  if (!Array.isArray(savedIds))
    fail("integrity", "Coordinator apply selected items are malformed.");
  if (canonicalJson(savedIds) !== canonicalJson(proof.selectedItemIds))
    fail(
      "conflict",
      "Apply request ID belongs to a different coordinator selection.",
    );
  const result = parseResult(row);
  if (result.requestId !== input.requestId || result.runId !== input.runId)
    fail("integrity", "Coordinator apply result identity is invalid.");
  return result;
}

async function lockSourcesAndGraph(
  tx: Tx,
  checked: Awaited<ReturnType<typeof preflightCoordinatorTx>>,
) {
  for (const id of checked.sources
    .filter((source) => source.ref.kind === "library")
    .map((source) => source.ref.id)
    .sort()) {
    const [row] = await tx`
      SELECT id FROM content_items
      WHERE id=${id} AND owner_key='local' FOR UPDATE
    `;
    if (!row) fail("stale", `Library source ${id} is missing.`);
  }
  await lockQuestGraph(tx);
  await lockQuestEndpoints(tx, checked.lockOrder.quests);
  for (const id of checked.lockOrder.milestones) {
    const [row] = await tx`
      SELECT id FROM project_milestones
      WHERE id=${id} AND owner_key='local' FOR UPDATE
    `;
    if (!row) fail("stale", `Milestone ${id} is missing.`);
  }
  for (const id of checked.lockOrder.projects) {
    const [row] = await tx`
      SELECT id FROM projects
      WHERE id=${id} AND owner_key='local' FOR UPDATE
    `;
    if (!row) fail("stale", `Project ${id} is missing.`);
  }
}

function projectInput(
  edit: CoordinatorEdit,
): Parameters<typeof updateProjectTx>[2] {
  if (!edit.targetId || edit.expectedVersion === null)
    fail(
      "unsupported",
      "New project input must be handled by the create path.",
    );
  const payload = edit.payload as CoordinatorProjectPayload;
  if (payload.state !== undefined || payload.action !== undefined)
    fail(
      "unsupported",
      "Project state transitions are not supported by coordinator apply.",
    );
  return {
    version: edit.expectedVersion,
    ...(payload.name === undefined ? {} : { name: payload.name }),
    ...(payload.description === undefined
      ? {}
      : { description: payload.description }),
    ...(payload.checkpoint === undefined
      ? {}
      : { checkpoint: payload.checkpoint }),
  };
}

function questInput(
  edit: CoordinatorEdit,
): Parameters<typeof updateQuestTx>[2] {
  if (!edit.targetId || edit.expectedVersion === null)
    fail("unsupported", "New quest input must be handled by the create path.");
  const payload = edit.payload as CoordinatorQuestPayload;
  return {
    version: edit.expectedVersion,
    ...(payload.title === undefined ? {} : { title: payload.title }),
    ...(payload.notes === undefined ? {} : { notes: payload.notes }),
    ...(payload.estimateMinutes === undefined
      ? {}
      : { estimateMinutes: payload.estimateMinutes }),
    ...(payload.status === undefined ? {} : { status: payload.status }),
    ...(payload.blockedReason === undefined
      ? {}
      : { blockedReason: payload.blockedReason }),
  };
}

async function assertQuestGraphUnchanged(
  tx: Tx,
  edit: CoordinatorEdit,
  resolveId: (id: string | null | undefined) => string | null | undefined,
) {
  if (!edit.targetId || edit.expectedVersion === null)
    fail("unsupported", "New quest input must be handled by the create path.");
  const payload = edit.payload as CoordinatorQuestPayload;
  if (
    payload.projectId === undefined &&
    payload.parentQuestId === undefined &&
    payload.milestoneId === undefined
  )
    return;
  const [current] = await tx`
    SELECT project_id,parent_quest_id,milestone_id,archived_at
    FROM quests
    WHERE id=${edit.targetId} AND owner_key='local'
    FOR UPDATE
  `;
  if (!current) fail("stale", `Quest ${edit.targetId} is missing.`);
  if (current.archived_at != null)
    fail("stale", `Quest ${edit.targetId} is archived.`);
  const currentProjectId = current.project_id
    ? String(current.project_id)
    : null;
  const currentParentId = current.parent_quest_id
    ? String(current.parent_quest_id)
    : null;
  const currentMilestoneId = current.milestone_id
    ? String(current.milestone_id)
    : null;
  if (
    (payload.projectId !== undefined &&
      resolveId(payload.projectId) !== currentProjectId) ||
    (payload.parentQuestId !== undefined &&
      resolveId(payload.parentQuestId) !== currentParentId) ||
    (payload.milestoneId !== undefined &&
      resolveId(payload.milestoneId) !== currentMilestoneId)
  )
    fail(
      "unsupported",
      "Quest graph moves are not supported by coordinator apply.",
    );
}

async function applyEdit(
  tx: Tx,
  edit: CoordinatorEdit,
  resolveId: (id: string | null | undefined) => string | null | undefined,
) {
  if (edit.kind === "project") {
    if (!edit.targetId) {
      const payload = edit.payload as CoordinatorProjectPayload;
      if (!payload.name) fail("invalid", "New projects require a name.");
      if (
        payload.state !== undefined ||
        payload.action !== undefined ||
        payload.checkpoint !== undefined
      )
        fail("unsupported", "New projects support only name and description.");
      const created = await insertProjectTx(tx, {
        requestId: randomUUID(),
        name: payload.name,
        description: payload.description,
      });
      return {
        itemId: edit.itemId,
        kind: "project" as const,
        targetId: created.entity.id,
        expectedVersion: null,
        resultingVersion: created.entity.version,
      };
    }
    const applied = await updateProjectTx(
      tx,
      edit.targetId as string,
      projectInput(edit),
    );
    if (!applied) fail("stale", `Project ${edit.targetId} is missing.`);
    if (applied.conflict)
      fail("stale", `Project ${edit.targetId} changed after review.`);
    return {
      itemId: edit.itemId,
      kind: "project" as const,
      targetId: edit.targetId as string,
      expectedVersion: edit.expectedVersion as number,
      resultingVersion: applied.project.version,
    };
  }
  if (edit.kind === "quest") {
    if (!edit.targetId) {
      const payload = edit.payload as CoordinatorQuestPayload;
      const projectId = resolveId(payload.projectId);
      if (payload.status !== undefined && payload.status !== "ready")
        fail("unsupported", "New quests must start in Ready status.");
      if (payload.parentQuestId || payload.milestoneId) {
        if (!projectId) fail("invalid", "Grouped quests require a project.");
      }
      const created = await insertQuestTx(tx, {
        requestId: randomUUID(),
        title: payload.title ?? "Untitled quest",
        notes: payload.notes,
        projectId,
        estimateMinutes: payload.estimateMinutes,
        blockedReason: payload.blockedReason,
        parentQuestId: resolveId(payload.parentQuestId),
        milestoneId: resolveId(payload.milestoneId),
      });
      return {
        itemId: edit.itemId,
        kind: "quest" as const,
        targetId: created.entity.id,
        expectedVersion: null,
        resultingVersion: created.entity.version,
      };
    }
    await assertQuestGraphUnchanged(tx, edit, resolveId);
    const applied = await updateQuestTx(
      tx,
      edit.targetId as string,
      questInput(edit),
    );
    if (!applied) fail("stale", `Quest ${edit.targetId} is missing.`);
    if (applied.conflict)
      fail("stale", `Quest ${edit.targetId} changed after review.`);
    return {
      itemId: edit.itemId,
      kind: "quest" as const,
      targetId: edit.targetId as string,
      expectedVersion: edit.expectedVersion as number,
      resultingVersion: applied.quest.version,
    };
  }
  if (edit.kind === "prerequisite") {
    const payload = edit.payload as {
      projectId: string;
      questId: string;
      prerequisiteQuestId: string;
      action: "add" | "remove";
    };
    const questId = resolveId(payload.questId);
    const prerequisiteQuestId = resolveId(payload.prerequisiteQuestId);
    if (!questId || !prerequisiteQuestId)
      fail("invalid", "Prerequisite endpoints could not be resolved.");
    const requestId = randomUUID();
    if (payload.action === "add") {
      const result = await addQuestPrerequisiteTx(tx, {
        questId,
        prerequisiteQuestId,
        requestId,
      });
      return {
        itemId: edit.itemId,
        kind: "prerequisite" as const,
        targetId: result.edge.id,
        expectedVersion: edit.expectedVersion,
        resultingVersion: result.edge.version,
      };
    }
    if (!edit.targetId || edit.expectedVersion === null)
      fail("invalid", "Removing a prerequisite requires its edge and version.");
    const result = await removeQuestPrerequisiteTx(tx, {
      questId,
      edgeId: resolveId(edit.targetId) as string,
      version: edit.expectedVersion,
      requestId,
    });
    return {
      itemId: edit.itemId,
      kind: "prerequisite" as const,
      targetId: edit.targetId,
      expectedVersion: edit.expectedVersion,
      resultingVersion: result.edge.version,
    };
  }
  fail("unsupported", `Coordinator apply does not support ${edit.kind} items.`);
}

export async function applyCoordinatorInTransaction(
  tx: Tx,
  rawInput: CoordinatorApplyInput,
): Promise<CoordinatorApplyOutcome> {
  const input = {
    requestId: uuid(rawInput.requestId, "requestId"),
    runId: uuid(rawInput.runId, "runId"),
  };
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${input.requestId}, 137))`;
  const [existing] = await tx`
    SELECT * FROM coordinator_apply_results
    WHERE owner_key='local' AND request_id=${input.requestId}
    FOR UPDATE
  `;
  const proof = await readCoordinatorAcceptedProofInTransaction(
    tx,
    input.runId,
  );
  if (existing) {
    if (!proof) fail("conflict", "Coordinator review has not been accepted.");
    return {
      created: false,
      result: assertReplay(existing as Row, input, proof),
    };
  }
  if (!proof) fail("conflict", "Coordinator review has not been accepted.");
  const [otherRun] = await tx`
    SELECT request_id FROM coordinator_apply_results
    WHERE owner_key='local' AND run_id=${input.runId}
    FOR UPDATE
  `;
  if (otherRun)
    fail("conflict", "Coordinator run already has an apply result.");

  const [artifact] = await tx`
    SELECT body,checksum FROM run_artifacts WHERE run_id=${input.runId}
  `;
  if (!artifact) fail("integrity", "Coordinator run has no artifact.");
  const artifactBody = String(artifact.body);
  const artifactChecksum = createHash("sha256")
    .update(Buffer.from(artifactBody, "utf8"))
    .digest("hex");
  if (
    artifactChecksum !== proof.immutableArtifactChecksum ||
    String(artifact.checksum) !== artifactChecksum
  )
    fail(
      "integrity",
      "Coordinator artifact checksum does not match its proof.",
    );
  const eventRows = await tx`
    SELECT type,payload,request_id FROM run_events WHERE run_id=${input.runId} ORDER BY sequence
  `;
  const effective = coordinatorEffectiveProposal(
    artifactBody,
    eventRows as Row[],
  );
  const proposal = effective.proposal;
  const [scopeRow] = await tx`
    SELECT ar.scope
    FROM assistant_requests ar
    JOIN agent_runs r ON r.assistant_request_id=ar.id AND r.owner_key=ar.owner_key
    WHERE r.id=${input.runId} AND ar.owner_key='local'
  `;
  const movementScope = scopeRow?.scope as RunScope | undefined;
  if (movementScope?.movement) {
    const normalized = normalizeCoordinatorArtifact(
      canonicalJson(proposal),
      movementScope,
    );
    if ("error" in normalized) fail("integrity", normalized.error);
  }
  const selected = selectedEdits(proposal, proof.selectedItemIds);
  const fullSelection = {
    runId: input.runId,
    proposalVersion: effective.proposalVersion,
    immutableArtifactChecksum: proof.immutableArtifactChecksum,
    items: descriptorItems([
      ...proposal.projectEdits,
      ...proposal.questEdits,
      ...proposal.prerequisiteEdits,
    ]),
  };
  const selectedSelection = {
    ...fullSelection,
    items: descriptorItems(selected),
  };
  const fullFingerprint = coordinatorSelectionFingerprint(fullSelection);
  const selectedFingerprint =
    coordinatorSelectionFingerprint(selectedSelection);
  if (
    proof.selectionFingerprint !== fullFingerprint &&
    proof.selectionFingerprint !== selectedFingerprint
  )
    fail(
      "integrity",
      "Coordinator selection proof does not match the artifact.",
    );
  const preflightInput: CoordinatorPreflightInput = {
    runId: input.runId,
    proposalVersion: effective.proposalVersion,
    immutableArtifactChecksum: proof.immutableArtifactChecksum,
    proposal,
    proposalChecksum: coordinatorProposalChecksum(proposal),
    selection: selectedSelection,
    selectionFingerprint: selectedFingerprint,
  };
  const first = await preflightCoordinatorTx(tx, preflightInput);
  await lockSourcesAndGraph(tx, first);
  await preflightCoordinatorTx(tx, preflightInput);
  if (movementScope?.movement) {
    const { unresolved } = await readMovementSources(
      tx,
      movementScope.guideSources ?? [],
    );
    if (unresolved.length)
      fail("stale", "The reviewed Movement sources have changed.");
    const target = movementScope.movement.target;
    if (target?.kind === "existing_project") {
      if (!target.projectId)
        fail("integrity", "The reviewed Movement target is invalid.");
      const current = await readMovementTarget(tx, {
        kind: "existing_project",
        projectId: target.projectId,
      });
      if (
        current?.kind !== "existing_project" ||
        current.version !== target.version
      )
        fail("stale", "The reviewed Movement project has changed.");
    }
  }
  const lockedProof = await readCoordinatorAcceptedProofInTransaction(
    tx,
    input.runId,
  );
  if (!lockedProof || canonicalJson(lockedProof) !== canonicalJson(proof))
    fail("conflict", "Coordinator acceptance changed before apply.");
  const createdIds = new Map<string, string>();
  const resolveId = (id: string | null | undefined) =>
    id == null ? id : (createdIds.get(id) ?? id);
  const appliedByItem = new Map<string, CoordinatorApplyResultItem>();
  // Projects must exist before quests can point at them; prerequisites are
  // last so both endpoints may be newly created in this same atomic batch.
  const order = (edit: CoordinatorEdit) =>
    edit.kind === "project" ? 0 : edit.kind === "quest" ? 1 : 2;
  for (const edit of [...selected].sort((a, b) => order(a) - order(b))) {
    const result = await applyEdit(tx, edit, resolveId);
    appliedByItem.set(edit.itemId, result);
    if (!edit.targetId) createdIds.set(edit.itemId, result.targetId);
  }
  const applied = selected.map((edit) => {
    const result = appliedByItem.get(edit.itemId);
    if (!result)
      fail("integrity", `Coordinator item ${edit.itemId} was not applied.`);
    return result;
  });
  const result: CoordinatorApplyResult = {
    requestId: input.requestId,
    runId: input.runId,
    acceptedRunVersion: proof.acceptedVersion,
    proposalVersion: proof.proposalVersion,
    immutableArtifactChecksum: proof.immutableArtifactChecksum,
    selectionFingerprint: proof.selectionFingerprint,
    approvalFingerprint: proof.approvalFingerprint,
    selectedItemIds: proof.selectedItemIds,
    items: applied,
  };
  await tx`
    INSERT INTO coordinator_apply_results
      (id,owner_key,request_id,run_id,run_kind,accepted_run_version,
       proposal_version,immutable_artifact_checksum,selection_fingerprint,
       approval_fingerprint,selected_item_ids,expected_items,result,result_checksum)
    VALUES
      (${randomUUID()},'local',${input.requestId},${input.runId},
       'assistant_coordinator',${proof.acceptedVersion},${proof.proposalVersion},
       ${proof.immutableArtifactChecksum},${proof.selectionFingerprint},
       ${proof.approvalFingerprint},${JSON.stringify(proof.selectedItemIds)}::text::jsonb,
       ${JSON.stringify(descriptorItems(selected))}::text::jsonb,
       ${JSON.stringify(result)}::text::jsonb,
       ${resultChecksum(result)})
  `;
  return { created: true, result };
}

export async function applyCoordinator(
  input: CoordinatorApplyInput,
): Promise<CoordinatorApplyOutcome> {
  const { getDb } = await import("./client");
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read", (tx) =>
    applyCoordinatorInTransaction(tx, input),
  );
}
