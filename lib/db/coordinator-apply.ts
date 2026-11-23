import { createHash, randomUUID } from "node:crypto";
import { canonicalJson } from "../../scripts/m20-canonical-json.mjs";
import type { getDb } from "./client";
import {
  coordinatorEditPayloadChecksum,
  coordinatorSelectionFingerprint,
  validateCoordinatorProposal,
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
// @ts-expect-error Node's strip-only test runner needs the explicit source extension.
import { lockQuestEndpoints, lockQuestGraph } from "./quest-prerequisites.ts";
// @ts-expect-error Node's strip-only test runner needs the explicit source extension.
import { updateProjectTx, updateQuestTx } from "./workspace.ts";

type Tx = ReturnType<typeof getDb>["sql"];
type Row = Record<string, unknown>;

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/;
const RESULT_DOMAIN = "momentum:m17-coordinator-apply-result:v1\0";

export class CoordinatorApplyError extends Error {
  readonly reason: "conflict" | "integrity" | "invalid" | "stale" | "unsupported";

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
  kind: "project" | "quest";
  targetId: string;
  expectedVersion: number;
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

function fail(
  reason: CoordinatorApplyError["reason"],
  message: string,
): never {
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
    if (!edit) fail("integrity", `Selected item ${itemId} is missing from the artifact.`);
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

function proposalFromArtifact(body: unknown): CoordinatorProposal {
  try {
    if (typeof body !== "string") throw new Error("artifact body is not text");
    return validateCoordinatorProposal(JSON.parse(body));
  } catch {
    fail("integrity", "Coordinator artifact is malformed.");
  }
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

function assertReplay(
  row: Row,
  input: CoordinatorApplyInput,
  proof: CoordinatorAcceptedProof,
): CoordinatorApplyResult {
  if (
    String(row.run_id) !== input.runId ||
    Number(row.accepted_run_version) !== proof.acceptedVersion ||
    Number(row.proposal_version) !== proof.proposalVersion ||
    String(row.immutable_artifact_checksum) !== proof.immutableArtifactChecksum ||
    String(row.selection_fingerprint) !== proof.selectionFingerprint ||
    String(row.approval_fingerprint) !== proof.approvalFingerprint
  )
    fail("conflict", "Apply request ID belongs to a different coordinator batch.");
  const savedIds = jsonValue(row.selected_item_ids);
  if (!Array.isArray(savedIds))
    fail("integrity", "Coordinator apply selected items are malformed.");
  if (canonicalJson(savedIds) !== canonicalJson(proof.selectedItemIds))
    fail("conflict", "Apply request ID belongs to a different coordinator selection.");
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
  await lockQuestGraph(tx, checked.lockOrder.projects);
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

function projectInput(edit: CoordinatorEdit): Parameters<typeof updateProjectTx>[2] {
  if (!edit.targetId || edit.expectedVersion === null)
    fail("unsupported", "New project records are not supported by coordinator apply.");
  const payload = edit.payload as CoordinatorProjectPayload;
  if (payload.state !== undefined || payload.action !== undefined)
    fail("unsupported", "Project state transitions are not supported by coordinator apply.");
  return {
    version: edit.expectedVersion,
    ...(payload.name === undefined ? {} : { name: payload.name }),
    ...(payload.description === undefined ? {} : { description: payload.description }),
    ...(payload.checkpoint === undefined ? {} : { checkpoint: payload.checkpoint }),
  };
}

function questInput(edit: CoordinatorEdit): Parameters<typeof updateQuestTx>[2] {
  if (!edit.targetId || edit.expectedVersion === null)
    fail("unsupported", "New quest records are not supported by coordinator apply.");
  const payload = edit.payload as CoordinatorQuestPayload;
  return {
    version: edit.expectedVersion,
    ...(payload.title === undefined ? {} : { title: payload.title }),
    ...(payload.notes === undefined ? {} : { notes: payload.notes }),
    ...(payload.estimateMinutes === undefined
      ? {}
      : { estimateMinutes: payload.estimateMinutes }),
    ...(payload.status === undefined ? {} : { status: payload.status }),
    ...(payload.blockedReason === undefined ? {} : { blockedReason: payload.blockedReason }),
  };
}

async function assertQuestGraphUnchanged(tx: Tx, edit: CoordinatorEdit) {
  if (!edit.targetId || edit.expectedVersion === null)
    fail("unsupported", "New quest records are not supported by coordinator apply.");
  const payload = edit.payload as CoordinatorQuestPayload;
  if (
    payload.projectId === undefined &&
    payload.parentQuestId === undefined &&
    payload.milestoneId === undefined
  )
    return;
  const [current] = await tx`
    SELECT project_id,parent_quest_id,milestone_id
    FROM quests
    WHERE id=${edit.targetId} AND owner_key='local'
    FOR UPDATE
  `;
  if (!current) fail("stale", `Quest ${edit.targetId} is missing.`);
  const currentProjectId = current.project_id ? String(current.project_id) : null;
  const currentParentId = current.parent_quest_id ? String(current.parent_quest_id) : null;
  const currentMilestoneId = current.milestone_id ? String(current.milestone_id) : null;
  if (
    (payload.projectId !== undefined && payload.projectId !== currentProjectId) ||
    (payload.parentQuestId !== undefined && payload.parentQuestId !== currentParentId) ||
    (payload.milestoneId !== undefined && payload.milestoneId !== currentMilestoneId)
  )
    fail("unsupported", "Quest graph moves are not supported by coordinator apply.");
}

async function applyEdit(tx: Tx, edit: CoordinatorEdit) {
  if (edit.kind === "project") {
    const applied = await updateProjectTx(tx, edit.targetId as string, projectInput(edit));
    if (!applied) fail("stale", `Project ${edit.targetId} is missing.`);
    if (applied.conflict) fail("stale", `Project ${edit.targetId} changed after review.`);
    return {
      itemId: edit.itemId,
      kind: "project" as const,
      targetId: edit.targetId as string,
      expectedVersion: edit.expectedVersion as number,
      resultingVersion: applied.project.version,
    };
  }
  if (edit.kind === "quest") {
    await assertQuestGraphUnchanged(tx, edit);
    const applied = await updateQuestTx(tx, edit.targetId as string, questInput(edit));
    if (!applied) fail("stale", `Quest ${edit.targetId} is missing.`);
    if (applied.conflict) fail("stale", `Quest ${edit.targetId} changed after review.`);
    return {
      itemId: edit.itemId,
      kind: "quest" as const,
      targetId: edit.targetId as string,
      expectedVersion: edit.expectedVersion as number,
      resultingVersion: applied.quest.version,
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
  const proof = await readCoordinatorAcceptedProofInTransaction(tx, input.runId);
  if (existing)
    return { created: false, result: assertReplay(existing as Row, input, proof as CoordinatorAcceptedProof) };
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
    fail("integrity", "Coordinator artifact checksum does not match its proof.");
  const proposal = proposalFromArtifact(artifactBody);
  const selected = selectedEdits(proposal, proof.selectedItemIds);
  const fullSelection = {
    runId: input.runId,
    proposalVersion: proof.proposalVersion,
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
  const selectedFingerprint = coordinatorSelectionFingerprint(selectedSelection);
  if (
    proof.selectionFingerprint !== fullFingerprint &&
    proof.selectionFingerprint !== selectedFingerprint
  )
    fail("integrity", "Coordinator selection proof does not match the artifact.");
  const preflightInput: CoordinatorPreflightInput = {
    runId: input.runId,
    proposalVersion: proof.proposalVersion,
    immutableArtifactChecksum: proof.immutableArtifactChecksum,
    proposal,
    selection: selectedSelection,
    selectionFingerprint: selectedFingerprint,
  };
  const first = await preflightCoordinatorTx(tx, preflightInput);
  await lockSourcesAndGraph(tx, first);
  await preflightCoordinatorTx(tx, preflightInput);
  const lockedProof = await readCoordinatorAcceptedProofInTransaction(tx, input.runId);
  if (!lockedProof || canonicalJson(lockedProof) !== canonicalJson(proof))
    fail("conflict", "Coordinator acceptance changed before apply.");
  const applied: CoordinatorApplyResultItem[] = [];
  for (const edit of selected) applied.push(await applyEdit(tx, edit));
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
