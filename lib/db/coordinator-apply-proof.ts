import type { getDb } from "./client";
import {
  coordinatorEditPayloadChecksum,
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
// @ts-expect-error Node's strip-only test runner needs the explicit source extension.
import { lockQuestEndpoints, lockQuestGraph } from "./quest-prerequisites.ts";
// @ts-expect-error Node's strip-only test runner needs the explicit source extension.
import { recordProjectEvent } from "./project-events.ts";

type Tx = ReturnType<typeof getDb>["sql"];
type Row = Record<string, unknown>;

export class CoordinatorApplyProofError extends Error {
  readonly reason: "conflict" | "unsupported" | "stale" | "integrity";

  constructor(
    message: string,
    reason: CoordinatorApplyProofError["reason"] = "conflict",
  ) {
    super(message);
    this.name = "CoordinatorApplyProofError";
    this.reason = reason;
  }
}

export type CoordinatorApplyProofInput = CoordinatorPreflightInput & {
  requestId: string;
  /** Test-only fault injection; the temporary proof table is never durable. */
  failAfterItem?: number;
  /** Test-only mutation between the two source/target validations. */
  afterInitialPreflight?: (tx: Tx) => Promise<void>;
};

export type CoordinatorApplyProofReceipt = {
  requestId: string;
  runId: string;
  proposalVersion: number;
  immutableArtifactChecksum: string;
  selectionFingerprint: string;
  items: Array<{
    itemId: string;
    kind: "project" | "quest";
    targetId: string;
    version: number;
  }>;
};

function fail(
  message: string,
  reason: CoordinatorApplyProofError["reason"] = "conflict",
): never {
  throw new CoordinatorApplyProofError(message, reason);
}

function stringValue(row: Row, key: string) {
  const value = row[key];
  if (typeof value !== "string" || !value)
    fail(`Apply proof row is missing ${key}.`, "integrity");
  return value;
}

function selectedEdits(proposal: CoordinatorProposal, itemIds: Set<string>) {
  const byId = new Map(
    [
      ...proposal.projectEdits,
      ...proposal.questEdits,
      ...proposal.prerequisiteEdits,
    ].map((edit) => [edit.itemId, edit] as const),
  );
  return [...itemIds]
    .map((itemId) => byId.get(itemId))
    .filter((edit): edit is CoordinatorEdit => edit !== undefined);
}

function projectPayload(edit: CoordinatorEdit): CoordinatorProjectPayload {
  if (edit.kind !== "project")
    fail("Selection kind is not a project.", "integrity");
  return edit.payload as CoordinatorProjectPayload;
}

function questPayload(edit: CoordinatorEdit): CoordinatorQuestPayload {
  if (edit.kind !== "quest")
    fail("Selection kind is not a quest.", "integrity");
  return edit.payload as CoordinatorQuestPayload;
}

async function lockLibrarySources(tx: Tx, sourceIds: string[]) {
  for (const id of [...new Set(sourceIds)].sort()) {
    const rows = await tx`
      SELECT id,owner_key,version,status,body
      FROM content_items
      WHERE id=${id} AND owner_key='local'
      FOR UPDATE
    `;
    if (!rows[0]) fail(`Library source ${id} is missing.`, "stale");
  }
}

async function lockMilestones(tx: Tx, ids: string[]) {
  for (const id of [...new Set(ids)].sort()) {
    const rows = await tx`
      SELECT m.id,m.owner_key,m.project_id,p.owner_key AS project_owner_key,p.state
      FROM project_milestones m
      LEFT JOIN projects p ON p.id=m.project_id
      WHERE m.id=${id} AND m.owner_key='local'
      FOR UPDATE OF m
    `;
    if (!rows[0]) fail(`Milestone ${id} is missing.`, "stale");
  }
}

async function lockProjects(tx: Tx, ids: string[]) {
  for (const id of [...new Set(ids)].sort()) {
    const rows = await tx`
      SELECT id,owner_key,state,version
      FROM projects
      WHERE id=${id} AND owner_key='local'
      FOR UPDATE
    `;
    if (!rows[0]) fail(`Project ${id} is missing.`, "stale");
  }
}

async function lockForApply(
  tx: Tx,
  checked: Awaited<ReturnType<typeof preflightCoordinatorTx>>,
) {
  // Library sources are the only source rows locked before the shared graph
  // order. Quest/checkpoint sources are covered by the endpoint/project locks.
  await lockLibrarySources(
    tx,
    checked.sources
      .filter((source) => source.ref.kind === "library")
      .map((source) => source.ref.id),
  );
  await lockQuestGraph(tx);
  await lockQuestEndpoints(tx, checked.lockOrder.quests);
  await lockMilestones(tx, checked.lockOrder.milestones);
  await lockProjects(tx, checked.lockOrder.projects);
}

function receiptIdentity(input: CoordinatorApplyProofInput, itemIds: string[]) {
  return {
    requestId: input.requestId,
    runId: input.runId,
    proposalVersion: input.proposalVersion,
    immutableArtifactChecksum: input.immutableArtifactChecksum,
    selectionFingerprint: input.selectionFingerprint,
    itemIds,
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

function replayReceipt(
  row: Row,
  input: CoordinatorApplyProofInput,
  itemIds: string[],
): CoordinatorApplyProofReceipt {
  const saved = receiptIdentity(
    {
      ...input,
      requestId: stringValue(row, "request_id"),
      runId: stringValue(row, "run_id"),
      proposalVersion: Number(row.proposal_version),
      immutableArtifactChecksum: stringValue(
        row,
        "immutable_artifact_checksum",
      ),
      selectionFingerprint: stringValue(row, "selection_fingerprint"),
    },
    (jsonValue(row.item_ids) as string[]) ?? [],
  );
  const requested = receiptIdentity(input, itemIds);
  if (JSON.stringify(saved) !== JSON.stringify(requested))
    fail("Apply request ID belongs to a different reviewed selection.");
  const result = jsonValue(row.result);
  if (!result || typeof result !== "object" || Array.isArray(result))
    fail("Apply proof receipt is malformed.", "integrity");
  return result as CoordinatorApplyProofReceipt;
}

function ensureExistingTarget(edit: CoordinatorEdit) {
  if (!edit.targetId || edit.expectedVersion === null)
    fail(
      `New ${edit.kind} items are held until transaction-aware M13 helpers exist.`,
      "unsupported",
    );
}

async function applyProject(
  tx: Tx,
  edit: CoordinatorEdit,
  requestId: string,
): Promise<{
  itemId: string;
  kind: "project";
  targetId: string;
  version: number;
}> {
  ensureExistingTarget(edit);
  const targetId = edit.targetId as string;
  const payload = projectPayload(edit);
  if (payload.state !== undefined || payload.action !== undefined)
    fail(
      "Project state transitions are held for the M13 apply helper.",
      "unsupported",
    );
  const [current] = await tx`
    SELECT id,owner_key,name,description,state,last_decision,next_action,
      checkpoint_at,version
    FROM projects
    WHERE id=${targetId} AND owner_key='local'
    FOR UPDATE
  `;
  if (!current) fail(`Project ${targetId} is missing.`, "stale");
  if (Number(current.version) !== edit.expectedVersion)
    fail(`Project ${targetId} changed after review.`, "stale");
  if (String(current.state) === "archived")
    fail(`Project ${targetId} is archived.`, "stale");
  const checkpoint = payload.checkpoint;
  const nextName = payload.name ?? String(current.name);
  const nextDescription =
    payload.description ?? String(current.description ?? "");
  const nextDecision =
    checkpoint?.lastDecision ?? String(current.last_decision ?? "");
  const nextAction =
    checkpoint?.nextAction ?? String(current.next_action ?? "");
  const checkpointChanged =
    checkpoint !== undefined &&
    (nextDecision !== String(current.last_decision ?? "") ||
      nextAction !== String(current.next_action ?? ""));
  if (
    nextName === String(current.name) &&
    nextDescription === String(current.description ?? "") &&
    !checkpointChanged
  )
    return {
      itemId: edit.itemId,
      kind: "project",
      targetId,
      version: Number(current.version),
    };
  const [updated] = await tx`
    UPDATE projects
    SET name=${nextName}, description=${nextDescription},
      last_decision=${checkpointChanged ? nextDecision : current.last_decision},
      next_action=${checkpointChanged ? nextAction : current.next_action},
      checkpoint_at=${checkpointChanged ? new Date().toISOString() : current.checkpoint_at},
      updated_at=${new Date().toISOString()}, version=version+1
    WHERE id=${targetId} AND owner_key='local' AND version=${edit.expectedVersion}
    RETURNING version
  `;
  if (!updated) fail(`Project ${targetId} changed while applying.`, "stale");
  await recordProjectEvent(tx, targetId, "project_updated", {
    requestId,
    name: { from: String(current.name), to: nextName },
    description: {
      from: String(current.description ?? ""),
      to: nextDescription,
    },
  });
  return {
    itemId: edit.itemId,
    kind: "project",
    targetId,
    version: Number(updated.version),
  };
}

async function applyQuest(
  tx: Tx,
  edit: CoordinatorEdit,
  requestId: string,
): Promise<{
  itemId: string;
  kind: "quest";
  targetId: string;
  version: number;
}> {
  ensureExistingTarget(edit);
  const targetId = edit.targetId as string;
  const payload = questPayload(edit);
  const [current] = await tx`
    SELECT q.id,q.owner_key,q.project_id,q.title,q.notes,q.estimate_minutes,
      q.status,q.blocked_reason,q.parent_quest_id,q.milestone_id,q.source_item_id,
      q.archived_at,
      q.version,p.state AS project_state
    FROM quests q
    LEFT JOIN projects p ON p.id=q.project_id
    WHERE q.id=${targetId} AND q.owner_key='local'
    FOR UPDATE OF q
  `;
  if (!current) fail(`Quest ${targetId} is missing.`, "stale");
  if (Number(current.version) !== edit.expectedVersion)
    fail(`Quest ${targetId} changed after review.`, "stale");
  if (String(current.project_state) === "archived")
    fail(`Quest ${targetId} belongs to an archived project.`, "stale");
  if (current.archived_at != null)
    fail(`Quest ${targetId} is archived.`, "stale");
  const currentProjectId = current.project_id
    ? String(current.project_id)
    : null;
  if (payload.projectId !== undefined && payload.projectId !== currentProjectId)
    fail(
      "Quest moves are held for the shared M13 graph helper.",
      "unsupported",
    );
  if (
    payload.parentQuestId !== undefined &&
    payload.parentQuestId !==
      (current.parent_quest_id ? String(current.parent_quest_id) : null)
  )
    fail(
      "Quest parent changes are held for the shared M13 graph helper.",
      "unsupported",
    );
  if (
    payload.milestoneId !== undefined &&
    payload.milestoneId !==
      (current.milestone_id ? String(current.milestone_id) : null)
  )
    fail(
      "Quest milestone changes are held for the shared M13 graph helper.",
      "unsupported",
    );
  const nextTitle = payload.title ?? String(current.title);
  const nextNotes = payload.notes ?? String(current.notes ?? "");
  const nextEstimate =
    payload.estimateMinutes === undefined
      ? current.estimate_minutes
      : payload.estimateMinutes;
  const nextStatus = payload.status ?? String(current.status);
  const nextBlockedReason =
    payload.blockedReason === undefined
      ? current.blocked_reason
      : payload.blockedReason?.trim() || null;
  if (nextStatus !== String(current.status)) {
    const [activeRun] = await tx`
      SELECT 1 FROM agent_runs
      WHERE owner_key='local' AND quest_id=${targetId}
        AND (status IN ('queued','running','awaiting_approval')
          OR (status='completed' AND review_state='pending'))
      LIMIT 1
    `;
    if (activeRun) fail(`Quest ${targetId} has an unresolved run.`, "conflict");
  }
  if (
    nextTitle === String(current.title) &&
    nextNotes === String(current.notes ?? "") &&
    nextEstimate === current.estimate_minutes &&
    nextStatus === String(current.status) &&
    nextBlockedReason === current.blocked_reason
  )
    return {
      itemId: edit.itemId,
      kind: "quest",
      targetId,
      version: Number(current.version),
    };
  const [updated] = await tx`
    UPDATE quests
    SET title=${nextTitle}, notes=${nextNotes}, estimate_minutes=${nextEstimate},
      status=${nextStatus}, blocked_reason=${nextBlockedReason},
      updated_at=${new Date().toISOString()}, version=version+1
    WHERE id=${targetId} AND owner_key='local' AND version=${edit.expectedVersion}
    RETURNING version
  `;
  if (!updated) fail(`Quest ${targetId} changed while applying.`, "stale");
  if (currentProjectId)
    await recordProjectEvent(tx, currentProjectId, "quest_updated", {
      requestId,
      questId: targetId,
      title: { from: String(current.title), to: nextTitle },
      status: { from: String(current.status), to: nextStatus },
    });
  return {
    itemId: edit.itemId,
    kind: "quest",
    targetId,
    version: Number(updated.version),
  };
}

/**
 * Disposable M17 apply proof. The caller must create the temporary receipt
 * table in the same database session; no production migration owns it.
 * Only existing project/quest field edits are enabled in this proof.
 */
export async function applyCoordinatorSelectionProofInTransaction(
  tx: Tx,
  input: CoordinatorApplyProofInput,
) {
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${input.requestId},131))`;
  const supplied = await tx`
    SELECT request_id,run_id,proposal_version,immutable_artifact_checksum,
      selection_fingerprint,item_ids,result
    FROM m17_coordinator_apply_proof_receipts
    WHERE request_id=${input.requestId}
    FOR UPDATE
  `;
  const selectedIds =
    (supplied[0] ? (jsonValue(supplied[0].item_ids) as string[]) : undefined) ??
    [];
  if (supplied[0])
    return {
      created: false as const,
      receipt: replayReceipt(supplied[0] as Row, input, selectedIds),
    };

  const first = await preflightCoordinatorTx(tx, input);
  if (input.afterInitialPreflight) await input.afterInitialPreflight(tx);
  await lockForApply(tx, first);
  const checked = await preflightCoordinatorTx(tx, input);
  const itemIds = checked.selection.items.map((item) => item.itemId);
  const edits = selectedEdits(checked.proposal, new Set(itemIds));
  if (edits.length !== itemIds.length)
    fail("The selected item set is not canonical.", "integrity");
  const applied: CoordinatorApplyProofReceipt["items"] = [];
  for (const edit of edits) {
    const selectionItem = checked.selection.items.find(
      (item) => item.itemId === edit.itemId,
    );
    if (
      !selectionItem ||
      selectionItem.payloadChecksum !== coordinatorEditPayloadChecksum(edit)
    )
      fail(`Selection item ${edit.itemId} is stale.`, "stale");
    const result =
      edit.kind === "project"
        ? await applyProject(tx, edit, input.requestId)
        : edit.kind === "quest"
          ? await applyQuest(tx, edit, input.requestId)
          : fail(
              "Milestone and prerequisite apply is held for M13 helpers.",
              "unsupported",
            );
    applied.push(result);
    if (input.failAfterItem === applied.length)
      fail("Injected apply-proof failure.", "conflict");
  }
  const receipt: CoordinatorApplyProofReceipt = {
    requestId: input.requestId,
    runId: input.runId,
    proposalVersion: input.proposalVersion,
    immutableArtifactChecksum: input.immutableArtifactChecksum,
    selectionFingerprint: input.selectionFingerprint,
    items: applied,
  };
  await tx`
    INSERT INTO m17_coordinator_apply_proof_receipts
      (request_id,run_id,proposal_version,immutable_artifact_checksum,
       selection_fingerprint,item_ids,result)
    VALUES
      (${input.requestId},${input.runId},${input.proposalVersion},
       ${input.immutableArtifactChecksum},${input.selectionFingerprint},
       ${JSON.stringify(itemIds)}::text::jsonb,${JSON.stringify(receipt)}::text::jsonb)
  `;
  return { created: true as const, receipt };
}
