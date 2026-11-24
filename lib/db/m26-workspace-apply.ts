import { createHash } from "node:crypto";
import type postgres from "postgres";
import { recordProjectEvent } from "./project-events";
import type { TransactionSql } from "./note-relations";
import {
  assertSyntheticBatchLeaseInTransaction,
  buildSyntheticAbsentApplySnapshot,
  buildSyntheticApplyReceiptEvidence,
  buildSyntheticPresentApplySnapshot,
  readSyntheticApplyReceiptWithProofInTransaction,
  recordSyntheticOperationReceiptInTransaction,
  refreshSyntheticActualCountsInTransaction,
  SyntheticImportLeaseError,
} from "./m26-import";
import {
  assertSyntheticImportPlanEntries,
  assertSyntheticImportPlanIntegrity,
  M26_PERMISSION_VERSION,
  permissionSnapshotChecksum,
  receiptChecksum,
  stableJson,
  type SyntheticImportEntry,
  type SyntheticImportPlan,
} from "../m26-synthetic-import";

type WorkspaceApplyInput = {
  plan: SyntheticImportPlan;
  entry: SyntheticImportEntry;
  batchId: string;
  leaseOwner: string;
  leaseFence: number;
  ownerKey?: string;
};

type WorkspaceApplyResult = {
  entryId: string;
  sourceKey: string;
  entryKind: "project" | "quest" | "link";
  destinationId: string;
  result: "created" | "reused" | "linked";
  status: "committed" | "unchanged";
};

type ProjectLibraryLinkResult = {
  entryId: string;
  sourceKey: string;
  entryKind: "link";
  destinationId: string;
  result: "linked";
  status: "committed" | "unchanged";
};

type ReceiptLike = {
  id: string;
  requestId: string;
  beforeFingerprint: string | null;
  afterFingerprint: string | null;
  result: string;
  reasonCode: string | null;
  receiptChecksum: string;
};

type PersistedEntry = {
  id: string;
  sequence: number;
  source_key: string;
  entry_kind: string;
  source_path: string;
  source_checksum: string;
  occurrence_locator: string | null;
  destination_kind: string | null;
  destination_id: string | null;
  planned_fingerprint: string;
  decision: string;
  candidate_destinations: unknown[];
  provenance: Record<string, unknown>;
  reason_code: string | null;
  retry_class: string | null;
};

type WorkspaceSnapshot = Record<string, unknown> & {
  id: string;
  entryKind: "project" | "quest";
  sourceKey: string;
  requestId: string;
  ownerKey: string;
  mutableChecksum: string;
  observedVersion: number;
};

function operationReceiptId(entryId: string) {
  const hex = createHash("sha256")
    .update(`m26:workspace-apply:${entryId}`, "utf8")
    .digest("hex")
    .slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function entryShape(plan: SyntheticImportPlan, entry: SyntheticImportEntry) {
  return {
    id: entry.id,
    sequence: entry.sequence,
    sourceKey: entry.sourceKey,
    entryKind: entry.entryKind,
    sourcePath: entry.sourcePath,
    sourceChecksum: entry.sourceChecksum,
    occurrenceLocator: entry.occurrenceLocator ?? null,
    destinationKind: entry.destinationKind ?? null,
    destinationId: entry.destinationId,
    plannedFingerprint: entry.plannedFingerprint,
    decision: entry.decision,
    candidateDestinations: [...(entry.candidateDestinations ?? [])],
    mapping: entry.mapping,
    provenance: canonicalProvenance(plan, entry),
    reasonCode: entry.reasonCode ?? null,
    retryClass: entry.retryClass ?? null,
  };
}

function canonicalProvenance(
  plan: SyntheticImportPlan,
  entry: SyntheticImportEntry,
) {
  return {
    sourceKind: plan.batch.sourceKind,
    fixtureRevision: plan.batch.fixtureRevision,
    sourcePath: entry.sourcePath,
    sourceKey: entry.sourceKey,
    occurrenceLocator: entry.occurrenceLocator ?? null,
    mapping: entry.mapping,
  };
}

function persistedEntryShape(row: PersistedEntry) {
  return {
    id: row.id,
    sequence: row.sequence,
    sourceKey: row.source_key,
    entryKind: row.entry_kind,
    sourcePath: row.source_path,
    sourceChecksum: row.source_checksum,
    occurrenceLocator: row.occurrence_locator,
    destinationKind: row.destination_kind,
    destinationId: row.destination_id,
    plannedFingerprint: row.planned_fingerprint,
    decision: row.decision,
    candidateDestinations: row.candidate_destinations ?? [],
    mapping: row.provenance?.mapping,
    provenance: row.provenance,
    reasonCode: row.reason_code,
    retryClass: row.retry_class,
  };
}

function snapshotMutableChecksum(snapshot: Record<string, unknown>) {
  return createHash("sha256")
    .update(
      stableJson(
        Object.fromEntries(
          Object.entries(snapshot).filter(
            ([key]) =>
              ![
                "id",
                "entryKind",
                "sourceKey",
                "requestId",
                "ownerKey",
                "mutableChecksum",
                "observedVersion",
                "present",
                "identity",
                "owner",
                "destination",
                "creationProof",
                "mutableFingerprint",
                "absenceReason",
                "outcome",
                "outcomeReason",
              ].includes(key),
          ),
        ),
      ),
      "utf8",
    )
    .digest("hex");
}

function assertReplaySnapshot(
  snapshot: Record<string, unknown> | null,
  row: Record<string, unknown> | null,
  entry: SyntheticImportEntry,
) {
  if (!snapshot || !row) throw new SyntheticImportLeaseError("batch-conflict");
  const expected = snapshot as Partial<WorkspaceSnapshot>;
  const requiredFields =
    entry.entryKind === "project"
      ? [
          "name",
          "description",
          "state",
          "archivedFromState",
          "lastDecision",
          "nextAction",
          "checkpointAt",
        ]
      : [
          "projectId",
          "title",
          "notes",
          "estimateMinutes",
          "status",
          "blockedReason",
          "sourceItemId",
        ];
  if (
    expected.id !== row.id ||
    expected.entryKind !== entry.entryKind ||
    expected.sourceKey !== entry.sourceKey ||
    expected.requestId !== row.request_id ||
    expected.ownerKey !== row.owner_key ||
    expected.mutableChecksum !== snapshotMutableChecksum(snapshot) ||
    expected.observedVersion !== Number(snapshot.observedVersion) ||
    requiredFields.some(
      (field) => !Object.prototype.hasOwnProperty.call(snapshot, field),
    )
  )
    throw new SyntheticImportLeaseError("batch-conflict");
  if (entry.entryKind === "quest" && expected.projectId !== row.project_id)
    throw new SyntheticImportLeaseError("batch-conflict");
}

function snapshotForWorkspaceRow(
  entry: SyntheticImportEntry,
  row: Record<string, unknown>,
): WorkspaceSnapshot {
  const snapshot: Record<string, unknown> = {
    id: String(row.id),
    entryKind: entry.entryKind,
    sourceKey: entry.sourceKey,
    requestId: String(row.request_id),
    ownerKey: String(row.owner_key),
    version: Number(row.version),
    observedVersion: Number(row.version),
  };
  if (entry.entryKind === "project") {
    Object.assign(snapshot, {
      name: row.name,
      description: row.description,
      state: row.state,
      archivedFromState: row.archived_from_state ?? null,
      lastDecision: row.last_decision,
      nextAction: row.next_action,
      checkpointAt: row.checkpoint_at
        ? new Date(String(row.checkpoint_at)).toISOString()
        : null,
    });
  } else {
    Object.assign(snapshot, {
      projectId: row.project_id ?? null,
      title: row.title,
      notes: row.notes,
      estimateMinutes:
        row.estimate_minutes === null || row.estimate_minutes === undefined
          ? null
          : Number(row.estimate_minutes),
      status: row.status,
      blockedReason: row.blocked_reason ?? null,
      sourceItemId: row.source_item_id ?? null,
    });
  }
  snapshot.mutableChecksum = snapshotMutableChecksum(snapshot);
  return snapshot as WorkspaceSnapshot;
}

async function assertReplayDestination(
  tx: TransactionSql,
  input: WorkspaceApplyInput,
  snapshot: Record<string, unknown> | null,
) {
  if (!input.entry.destinationId)
    throw new SyntheticImportLeaseError("batch-conflict");
  const rows =
    input.entry.entryKind === "project"
      ? await tx.unsafe<Record<string, unknown>[]>(
          "SELECT * FROM projects WHERE id=$1 FOR UPDATE",
          [input.entry.destinationId],
        )
      : await tx.unsafe<Record<string, unknown>[]>(
          "SELECT * FROM quests WHERE id=$1 FOR UPDATE",
          [input.entry.destinationId],
        );
  assertReplaySnapshot(snapshot, rows[0] ?? null, input.entry);
}

async function existingReceipt(
  tx: TransactionSql,
  batchId: string,
  entryId: string,
  sequence: number,
) {
  const result = await readSyntheticApplyReceiptWithProofInTransaction(tx, {
    batchId,
    entryId,
    sequence,
  });
  if (result && !result.proof)
    throw new SyntheticImportLeaseError("incomplete-apply-proof");
  return (result?.receipt as ReceiptLike | undefined) ?? null;
}

async function assertWorkspaceAuthority(
  tx: TransactionSql,
  input: WorkspaceApplyInput,
) {
  const batch = await assertSyntheticBatchLeaseInTransaction(tx, input);
  if (input.batchId !== input.plan.batch.id)
    throw new SyntheticImportLeaseError("batch-conflict");
  try {
    assertSyntheticImportPlanEntries(input.plan.entries);
    assertSyntheticImportPlanIntegrity(input.plan, batch.expectedCounts);
  } catch {
    throw new SyntheticImportLeaseError("batch-conflict");
  }
  if (
    input.plan.batch.schemaVersion !== batch.schemaVersion ||
    input.plan.batch.sourceKind !== batch.sourceKind ||
    input.plan.batch.fixtureRevision !== batch.fixtureRevision ||
    input.plan.batch.sourceFingerprint !== batch.sourceFingerprint ||
    input.plan.batch.manifestChecksum !== batch.manifestChecksum ||
    input.plan.batch.mappingFingerprint !== batch.mappingFingerprint ||
    input.plan.batch.permissionVersion !== M26_PERMISSION_VERSION ||
    permissionSnapshotChecksum(input.plan.batch.permissionSnapshot) !==
      batch.permissionSnapshotChecksum ||
    stableJson(input.plan.batch.permissionSnapshot) !==
      stableJson(batch.permissionSnapshot)
  )
    throw new SyntheticImportLeaseError("batch-conflict");
  const planned = input.plan.entries.find(
    (entry) =>
      entry.id === input.entry.id && entry.sequence === input.entry.sequence,
  );
  if (
    !planned ||
    stableJson(entryShape(input.plan, planned)) !==
      stableJson(entryShape(input.plan, input.entry))
  )
    throw new SyntheticImportLeaseError("batch-conflict");
  const rows = await tx.unsafe<PersistedEntry[]>(
    "SELECT id, sequence, source_key, entry_kind, source_path, source_checksum, occurrence_locator, destination_kind, destination_id, planned_fingerprint, decision, candidate_destinations, provenance, reason_code, retry_class FROM import_ledger_entries WHERE batch_id=$1 AND source_key=$2 FOR SHARE",
    [input.batchId, input.entry.sourceKey],
  );
  if (
    !rows[0] ||
    stableJson(entryShape(input.plan, input.entry)) !==
      stableJson(persistedEntryShape(rows[0]))
  )
    throw new SyntheticImportLeaseError("batch-conflict");
  return batch;
}

function mappingString(entry: SyntheticImportEntry, key: string) {
  const value = entry.mapping[key];
  if (typeof value !== "string" || !value.trim())
    throw new SyntheticImportLeaseError("batch-conflict");
  return value;
}

async function materializeProject(
  tx: TransactionSql,
  input: WorkspaceApplyInput,
  replay: boolean,
) {
  const entry = input.entry;
  if (
    entry.entryKind !== "project" ||
    entry.decision !== "create" ||
    entry.destinationKind !== "project" ||
    !entry.destinationId
  )
    throw new SyntheticImportLeaseError("batch-conflict");
  const name = mappingString(entry, "name");
  const existingById = await tx.unsafe<
    {
      id: string;
      owner_key: string;
      request_id: string;
      name: string;
      description: string;
      state: string;
      version: number;
    }[]
  >("SELECT * FROM projects WHERE id=$1 FOR UPDATE", [entry.destinationId]);
  if (existingById[0]) {
    if (
      existingById[0].owner_key !== "local" ||
      existingById[0].request_id !== entry.requestId
    )
      throw new SyntheticImportLeaseError("batch-conflict");
    return { created: false, row: existingById[0] };
  }
  if (replay) throw new SyntheticImportLeaseError("batch-conflict");
  const byRequest = await tx.unsafe<{ id: string; owner_key: string }[]>(
    "SELECT id, owner_key FROM projects WHERE request_id=$1 FOR UPDATE",
    [entry.requestId],
  );
  if (byRequest[0] && byRequest[0].id !== entry.destinationId)
    throw new SyntheticImportLeaseError("batch-conflict");
  const now = new Date().toISOString();
  const inserted = await tx.unsafe(
    "INSERT INTO projects (id, owner_key, request_id, name, description, created_at, updated_at, version) VALUES ($1,'local',$2,$3,'',$4,$4,1) ON CONFLICT (request_id) DO NOTHING RETURNING *",
    [entry.destinationId, entry.requestId, name, now],
  );
  if (!inserted[0]) throw new SyntheticImportLeaseError("batch-conflict");
  await recordProjectEvent(tx, entry.destinationId, "project_created", {
    name,
    importId: input.batchId,
    sourceKey: entry.sourceKey,
    sourcePath: entry.sourcePath,
    sourceChecksum: entry.sourceChecksum,
  });
  return { created: true, row: inserted[0] };
}

async function materializeQuest(
  tx: TransactionSql,
  input: WorkspaceApplyInput,
  replay: boolean,
) {
  const entry = input.entry;
  if (
    entry.entryKind !== "quest" ||
    entry.decision !== "create" ||
    entry.destinationKind !== "quest" ||
    !entry.destinationId
  )
    throw new SyntheticImportLeaseError("batch-conflict");
  const title = mappingString(entry, "title");
  const parentSourceKey = mappingString(entry, "parentSourceKey");
  const existingById = await tx.unsafe<
    {
      id: string;
      owner_key: string;
      request_id: string;
      project_id: string | null;
      title: string;
      notes: string;
      status: string;
      version: number;
    }[]
  >("SELECT * FROM quests WHERE id=$1 FOR UPDATE", [entry.destinationId]);
  if (existingById[0]) {
    if (
      existingById[0].owner_key !== "local" ||
      existingById[0].request_id !== entry.requestId
    )
      throw new SyntheticImportLeaseError("batch-conflict");
    return { created: false, row: existingById[0] };
  }
  if (replay) throw new SyntheticImportLeaseError("batch-conflict");
  const byRequest = await tx.unsafe<{ id: string }[]>(
    "SELECT id FROM quests WHERE request_id=$1 FOR UPDATE",
    [entry.requestId],
  );
  if (byRequest[0] && byRequest[0].id !== entry.destinationId)
    throw new SyntheticImportLeaseError("batch-conflict");
  const parentRows = await tx.unsafe<
    { destination_id: string | null; entry_kind: string }[]
  >(
    "SELECT destination_id, entry_kind FROM import_ledger_entries WHERE batch_id=$1 AND source_key=$2 FOR SHARE",
    [input.batchId, parentSourceKey],
  );
  const projectId = parentRows[0]?.destination_id;
  if (!projectId || parentRows[0]?.entry_kind !== "project")
    throw new SyntheticImportLeaseError("batch-conflict");
  const projectRows = await tx.unsafe<
    { id: string; owner_key: string; state: string }[]
  >("SELECT id, owner_key, state FROM projects WHERE id=$1 FOR UPDATE", [
    projectId,
  ]);
  if (
    !projectRows[0] ||
    projectRows[0].owner_key !== "local" ||
    projectRows[0].state === "archived"
  )
    throw new SyntheticImportLeaseError("batch-conflict");
  const now = new Date().toISOString();
  const inserted = await tx.unsafe(
    "INSERT INTO quests (id, owner_key, request_id, project_id, title, notes, status, created_at, updated_at, version, source_item_id) VALUES ($1,'local',$2,$3,$4,'','ready',$5,$5,1,NULL) ON CONFLICT (request_id) DO NOTHING RETURNING *",
    [entry.destinationId, entry.requestId, projectId, title, now],
  );
  if (!inserted[0]) throw new SyntheticImportLeaseError("batch-conflict");
  await recordProjectEvent(tx, projectId, "quest_created", {
    questId: entry.destinationId,
    title,
    importId: input.batchId,
    sourceKey: entry.sourceKey,
    sourcePath: entry.sourcePath,
    sourceChecksum: entry.sourceChecksum,
    occurrenceLocator: entry.occurrenceLocator,
    parentSourceKey,
  });
  return { created: true, row: inserted[0] };
}

async function updateEntry(
  tx: TransactionSql,
  input: {
    batchId: string;
    entry: SyntheticImportEntry;
    status: "committed" | "unchanged";
    beforeSnapshot: Record<string, unknown>;
    afterSnapshot: Record<string, unknown>;
    observedVersion: number;
    receiptChecksum: string;
    preserveAfterSnapshot: boolean;
  },
) {
  const rows = await tx.unsafe(
    "UPDATE import_ledger_entries SET status=$1, observed_version=CASE WHEN $6 THEN observed_version ELSE $2 END, before_snapshot=CASE WHEN $6 THEN before_snapshot ELSE $3::jsonb END, after_snapshot=CASE WHEN $6 THEN after_snapshot ELSE $4::jsonb END, operation_receipt_checksum=$5, updated_at=now() WHERE batch_id=$7 AND id=$8 AND sequence=$9 RETURNING id",
    [
      input.status,
      input.observedVersion,
      tx.json(input.beforeSnapshot as postgres.JSONValue),
      tx.json(input.afterSnapshot as postgres.JSONValue),
      input.receiptChecksum,
      input.preserveAfterSnapshot,
      input.batchId,
      input.entry.id,
      input.entry.sequence,
    ],
  );
  if (!rows[0]) throw new SyntheticImportLeaseError("batch-conflict");
}

async function updateActualCounts(tx: TransactionSql, batchId: string) {
  await refreshSyntheticActualCountsInTransaction(tx, batchId);
}

export async function applySyntheticWorkspaceEntryInTransaction(
  tx: TransactionSql,
  input: WorkspaceApplyInput,
): Promise<WorkspaceApplyResult> {
  if ((input.ownerKey ?? "local") !== "local")
    throw new SyntheticImportLeaseError("batch-conflict");
  await assertWorkspaceAuthority(tx, input);
  if (input.entry.entryKind !== "project" && input.entry.entryKind !== "quest")
    throw new SyntheticImportLeaseError("batch-conflict");
  const previous = await existingReceipt(
    tx,
    input.batchId,
    input.entry.id,
    input.entry.sequence,
  );
  const priorRows = previous
    ? await tx.unsafe<
        {
          status: string;
          observed_version: number | null;
          before_snapshot: Record<string, unknown> | null;
          after_snapshot: Record<string, unknown> | null;
        }[]
      >(
        "SELECT status, observed_version, before_snapshot, after_snapshot FROM import_ledger_entries WHERE batch_id=$1 AND id=$2 AND sequence=$3 FOR SHARE",
        [input.batchId, input.entry.id, input.entry.sequence],
      )
    : [];
  const prior = priorRows[0];
  if (previous) {
    if (
      !prior ||
      prior.observed_version === null ||
      !prior.after_snapshot ||
      !previous.afterFingerprint ||
      createHash("sha256")
        .update(stableJson(prior.after_snapshot), "utf8")
        .digest("hex") !== previous.afterFingerprint
    )
      throw new SyntheticImportLeaseError("batch-conflict");
    await assertReplayDestination(tx, input, prior.after_snapshot);
  }
  const materialized =
    input.entry.entryKind === "project"
      ? await materializeProject(tx, input, Boolean(previous))
      : await materializeQuest(tx, input, Boolean(previous));
  const result: WorkspaceApplyResult["result"] =
    previous?.result === "created"
      ? "created"
      : previous?.result === "reused"
        ? "reused"
        : materialized.created
          ? "created"
          : "reused";
  let afterSnapshot: Record<string, unknown> = snapshotForWorkspaceRow(
    input.entry,
    materialized.row as Record<string, unknown>,
  );
  let beforeSnapshot: Record<string, unknown> = materialized.created
    ? buildSyntheticAbsentApplySnapshot({ reason: "not-created" })
    : buildSyntheticPresentApplySnapshot(afterSnapshot, {
        identity: String((materialized.row as Record<string, unknown>).id),
        owner: String(
          (materialized.row as Record<string, unknown>).owner_key ?? "local",
        ),
        destination: String((materialized.row as Record<string, unknown>).id),
        creationProof: input.entry.requestId,
        version: Number(
          (materialized.row as Record<string, unknown>).version ?? 1,
        ),
        mutableFingerprint: String(
          (afterSnapshot as Record<string, unknown>).mutableChecksum,
        ),
      });
  afterSnapshot = buildSyntheticPresentApplySnapshot(afterSnapshot, {
    identity: String((materialized.row as Record<string, unknown>).id),
    owner: String(
      (materialized.row as Record<string, unknown>).owner_key ?? "local",
    ),
    destination: String((materialized.row as Record<string, unknown>).id),
    creationProof: input.entry.requestId,
    version: Number((materialized.row as Record<string, unknown>).version ?? 1),
    mutableFingerprint: String(
      (afterSnapshot as Record<string, unknown>).mutableChecksum,
    ),
  });
  if (previous) {
    if (!prior?.before_snapshot)
      throw new SyntheticImportLeaseError("batch-conflict");
    beforeSnapshot = prior.before_snapshot;
  }
  let observedVersion = Number(
    (materialized.row as Record<string, unknown>).version ?? 1,
  );
  let status: WorkspaceApplyResult["status"] =
    result === "created" ? "committed" : "unchanged";
  let receipt = previous;
  if (!receipt) {
    const afterFingerprint = createHash("sha256")
      .update(stableJson(afterSnapshot), "utf8")
      .digest("hex");
    receipt = await recordSyntheticOperationReceiptInTransaction(tx, {
      id: operationReceiptId(input.entry.id),
      batchId: input.batchId,
      sequence: input.entry.sequence,
      entryId: input.entry.id,
      operation: "apply",
      requestId: input.entry.requestId,
      result,
      beforeFingerprint: createHash("sha256")
        .update(stableJson(beforeSnapshot), "utf8")
        .digest("hex"),
      receiptChecksum: receiptChecksum({
        batchId: input.batchId,
        operation: "apply",
        sequence: input.entry.sequence,
        entryId: input.entry.id,
        result,
        beforeFingerprint: createHash("sha256")
          .update(stableJson(beforeSnapshot), "utf8")
          .digest("hex"),
        afterFingerprint,
        reasonCode: null,
      }),
      afterFingerprint,
      evidence: buildSyntheticApplyReceiptEvidence({
        batchId: input.batchId,
        sequence: input.entry.sequence,
        entryId: input.entry.id,
        requestId: input.entry.requestId,
        result,
        beforeFingerprint: createHash("sha256")
          .update(stableJson(beforeSnapshot), "utf8")
          .digest("hex"),
        afterFingerprint,
        reasonCode: null,
      }),
      leaseOwner: input.leaseOwner,
      leaseFence: input.leaseFence,
    });
  } else if (receipt.requestId !== input.entry.requestId) {
    throw new SyntheticImportLeaseError("batch-conflict");
  }
  if (previous) {
    if (!prior) throw new SyntheticImportLeaseError("batch-conflict");
    status = prior.status as WorkspaceApplyResult["status"];
    afterSnapshot = prior.after_snapshot!;
    observedVersion = prior.observed_version!;
  }
  await updateEntry(tx, {
    batchId: input.batchId,
    entry: input.entry,
    status,
    beforeSnapshot,
    afterSnapshot,
    observedVersion,
    receiptChecksum: receipt.receiptChecksum,
    preserveAfterSnapshot: Boolean(previous),
  });
  await updateActualCounts(tx, input.batchId);
  return {
    entryId: input.entry.id,
    sourceKey: input.entry.sourceKey,
    entryKind: input.entry.entryKind,
    destinationId: input.entry.destinationId!,
    result,
    status,
  };
}

export async function applySyntheticWorkspaceInTransaction(
  tx: TransactionSql,
  input: Omit<WorkspaceApplyInput, "entry"> & { plan: SyntheticImportPlan },
) {
  const entries = input.plan.entries
    .filter(
      (entry) => entry.entryKind === "project" || entry.entryKind === "quest",
    )
    .sort((left, right) => left.sequence - right.sequence);
  if (!entries.length) throw new SyntheticImportLeaseError("batch-conflict");
  const results: WorkspaceApplyResult[] = [];
  for (const entry of entries)
    results.push(
      await applySyntheticWorkspaceEntryInTransaction(tx, { ...input, entry }),
    );
  return results;
}

export async function applySyntheticProjectLibraryLinksInTransaction(
  tx: TransactionSql,
  input: Omit<WorkspaceApplyInput, "entry">,
): Promise<ProjectLibraryLinkResult[]> {
  const entries = input.plan.entries
    .filter(
      (entry) =>
        entry.entryKind === "link" &&
        entry.decision === "link" &&
        entry.destinationKind === "project-library-item",
    )
    .sort((left, right) => left.sequence - right.sequence);
  const results: ProjectLibraryLinkResult[] = [];
  for (const entry of entries)
    results.push(
      await applySyntheticProjectLibraryLinkInTransaction(tx, {
        ...input,
        entry,
      }),
    );
  return results;
}

async function applySyntheticProjectLibraryLinkInTransaction(
  tx: TransactionSql,
  input: WorkspaceApplyInput,
): Promise<ProjectLibraryLinkResult> {
  // The legacy join has no owner/version columns. Its immutable apply snapshot
  // therefore binds the local project/item pair to created_at; a remove/reinsert
  // with a new timestamp fails closed on replay instead of being treated as the
  // original batch-owned association.
  await assertWorkspaceAuthority(tx, input);
  const entry = input.entry;
  if (
    entry.entryKind !== "link" ||
    entry.decision !== "link" ||
    entry.destinationKind !== "project-library-item" ||
    !entry.destinationId
  )
    throw new SyntheticImportLeaseError("batch-conflict");
  const projectSourceKey = mappingString(entry, "projectSourceKey");
  const targetSourceKey = mappingString(entry, "targetSourceKey");
  const previous = await existingReceipt(
    tx,
    input.batchId,
    entry.id,
    entry.sequence,
  );
  const projectRows = await tx.unsafe<{ destination_id: string | null }[]>(
    "SELECT destination_id FROM import_ledger_entries WHERE batch_id=$1 AND source_key=$2 AND entry_kind='project' FOR SHARE",
    [input.batchId, projectSourceKey],
  );
  const targetRows = await tx.unsafe<{ destination_id: string | null }[]>(
    "SELECT destination_id FROM import_ledger_entries WHERE batch_id=$1 AND source_key=$2 AND entry_kind='note' FOR SHARE",
    [input.batchId, targetSourceKey],
  );
  const projectId = projectRows[0]?.destination_id;
  const itemId = targetRows[0]?.destination_id;
  if (!projectId || !itemId)
    throw new SyntheticImportLeaseError("batch-conflict");
  const projects = await tx.unsafe<
    { id: string; owner_key: string; state: string }[]
  >("SELECT id, owner_key, state FROM projects WHERE id=$1 FOR UPDATE", [
    projectId,
  ]);
  const items = await tx.unsafe<
    { id: string; owner_key: string; status: string }[]
  >("SELECT id, owner_key, status FROM content_items WHERE id=$1 FOR UPDATE", [
    itemId,
  ]);
  if (
    !projects[0] ||
    projects[0].owner_key !== "local" ||
    projects[0].state === "archived" ||
    !items[0] ||
    items[0].owner_key !== "local" ||
    items[0].status !== "active"
  )
    throw new SyntheticImportLeaseError("batch-conflict");
  const existing = await tx.unsafe<
    { project_id: string; item_id: string; created_at_text: string }[]
  >(
    "SELECT project_id, item_id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS created_at_text FROM project_library_items WHERE project_id=$1 AND item_id=$2 FOR UPDATE",
    [projectId, itemId],
  );
  const snapshotIdentity = {
    identity: entry.destinationId,
    owner: "local",
    destination: entry.destinationId,
    creationProof: entry.requestId,
    version: 1,
  };
  const linkSnapshot = (createdAt: string) =>
    buildSyntheticPresentApplySnapshot(
      { associationKind: "project-library-item", projectId, itemId, createdAt },
      snapshotIdentity,
    );
  let beforeSnapshot: Record<string, unknown>;
  let afterSnapshot: Record<string, unknown>;
  if (previous) {
    const priorRows = await tx.unsafe<
      {
        id: string;
        batch_id: string;
        sequence: number;
        destination_id: string | null;
        before_snapshot: Record<string, unknown> | null;
        after_snapshot: Record<string, unknown> | null;
        operation_receipt_checksum: string | null;
      }[]
    >(
      "SELECT id, batch_id, sequence, destination_id, before_snapshot, after_snapshot, operation_receipt_checksum FROM import_ledger_entries WHERE batch_id=$1 AND id=$2 AND sequence=$3 FOR SHARE",
      [input.batchId, entry.id, entry.sequence],
    );
    const prior = priorRows[0];
    const after = prior?.after_snapshot;
    const before = prior?.before_snapshot;
    const proof = await readSyntheticApplyReceiptWithProofInTransaction(tx, {
      batchId: input.batchId,
      entryId: entry.id,
      sequence: entry.sequence,
    });
    if (
      !prior ||
      prior.id !== entry.id ||
      prior.batch_id !== input.batchId ||
      prior.sequence !== entry.sequence ||
      prior.destination_id !== entry.destinationId ||
      !before ||
      !after ||
      !existing[0] ||
      stableJson(after) !==
        stableJson(linkSnapshot(existing[0].created_at_text)) ||
      !proof?.receipt ||
      !proof.proof ||
      proof.receipt.requestId !== entry.requestId ||
      proof.receipt.receiptChecksum !== prior.operation_receipt_checksum ||
      proof.receipt.beforeFingerprint !==
        createHash("sha256").update(stableJson(before), "utf8").digest("hex") ||
      proof.receipt.afterFingerprint !==
        createHash("sha256").update(stableJson(after), "utf8").digest("hex") ||
      proof.proof.requestId !== proof.receipt.requestId ||
      proof.proof.canonicalApplyHash !== proof.receipt.receiptChecksum ||
      proof.proof.leaseFence < 1 ||
      proof.proof.leaseFence > input.leaseFence ||
      stableJson(proof.proof.evidence) !==
        stableJson(
          buildSyntheticApplyReceiptEvidence({
            batchId: proof.receipt.batchId,
            sequence: proof.receipt.sequence,
            entryId: proof.receipt.entryId,
            requestId: proof.receipt.requestId,
            result: proof.receipt.result,
            beforeFingerprint: proof.receipt.beforeFingerprint,
            afterFingerprint: proof.receipt.afterFingerprint,
            reasonCode: proof.receipt.reasonCode,
          }),
        )
    )
      throw new SyntheticImportLeaseError("batch-conflict");
    beforeSnapshot = before;
    afterSnapshot = after;
  } else {
    if (existing[0]) throw new SyntheticImportLeaseError("batch-conflict");
    const inserted = await tx.unsafe<{ created_at_text: string }[]>(
      "INSERT INTO project_library_items(project_id,item_id,created_at) VALUES($1,$2,now()) ON CONFLICT (project_id,item_id) DO NOTHING RETURNING to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS created_at_text",
      [projectId, itemId],
    );
    if (!inserted[0]) throw new SyntheticImportLeaseError("batch-conflict");
    beforeSnapshot = buildSyntheticAbsentApplySnapshot({
      reason: "not-created",
    });
    afterSnapshot = linkSnapshot(inserted[0].created_at_text);
  }
  const beforeFingerprint = createHash("sha256")
    .update(stableJson(beforeSnapshot), "utf8")
    .digest("hex");
  const afterFingerprint = createHash("sha256")
    .update(stableJson(afterSnapshot), "utf8")
    .digest("hex");
  const receipt =
    previous ??
    (await recordSyntheticOperationReceiptInTransaction(tx, {
      id: operationReceiptId(entry.id),
      batchId: input.batchId,
      sequence: entry.sequence,
      entryId: entry.id,
      operation: "apply",
      requestId: entry.requestId,
      leaseOwner: input.leaseOwner,
      leaseFence: input.leaseFence,
      result: "linked",
      beforeFingerprint,
      afterFingerprint,
      receiptChecksum: receiptChecksum({
        batchId: input.batchId,
        operation: "apply",
        sequence: entry.sequence,
        entryId: entry.id,
        result: "linked",
        beforeFingerprint,
        afterFingerprint,
        reasonCode: null,
      }),
      evidence: buildSyntheticApplyReceiptEvidence({
        batchId: input.batchId,
        sequence: entry.sequence,
        entryId: entry.id,
        requestId: entry.requestId,
        result: "linked",
        beforeFingerprint,
        afterFingerprint,
        reasonCode: null,
      }),
    }));
  await updateEntry(tx, {
    batchId: input.batchId,
    entry,
    status: previous ? "unchanged" : "committed",
    beforeSnapshot,
    afterSnapshot,
    observedVersion: 1,
    receiptChecksum: receipt.receiptChecksum,
    preserveAfterSnapshot: Boolean(previous),
  });
  await updateActualCounts(tx, input.batchId);
  return {
    entryId: entry.id,
    sourceKey: entry.sourceKey,
    entryKind: "link",
    destinationId: entry.destinationId,
    result: "linked",
    status: previous ? "unchanged" : "committed",
  };
}
