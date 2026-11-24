import { createHash } from "node:crypto";
import type postgres from "postgres";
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
  type SyntheticImportEntry,
  type SyntheticImportPlan,
} from "../m26-synthetic-import";

type CanonicalNoteInput = {
  id: string;
  requestId: string;
  title: string;
  body: string;
  originalBody?: string;
  userComment?: string | null;
  originalUserComment?: string | null;
};

async function createCanonicalNoteInTransaction(
  tx: TransactionSql,
  input: CanonicalNoteInput,
) {
  if (!input.id || !input.requestId || !input.title.trim() || !input.body)
    throw new Error("Canonical Note identity, title, and body are required.");
  const rows = await tx.unsafe<Record<string, unknown>[]>(
    `INSERT INTO content_items
      (id, owner_key, request_id, kind, title, body, original_body,
       original_url, user_comment, original_user_comment, status,
       captured_at, created_at, updated_at, version)
     VALUES ($1, 'local', $2, 'Note', $3, $4, $5, NULL, $6, $7,
       'active', now(), now(), now(), 1)
     ON CONFLICT (request_id) DO NOTHING RETURNING *`,
    [
      input.id,
      input.requestId,
      input.title,
      input.body,
      input.originalBody ?? input.body,
      input.userComment ?? null,
      input.originalUserComment ?? input.userComment ?? null,
    ],
  );
  if (rows[0]) return { item: rows[0], created: true };
  const existing = await tx.unsafe<Record<string, unknown>[]>(
    "SELECT * FROM content_items WHERE owner_key='local' AND request_id=$1 FOR UPDATE",
    [input.requestId],
  );
  const row = existing[0];
  if (
    !row ||
    row.id !== input.id ||
    row.kind !== "Note" ||
    row.title !== input.title ||
    row.body !== input.body ||
    (row.original_body ?? row.body) !== (input.originalBody ?? input.body) ||
    row.user_comment !== (input.userComment ?? null) ||
    row.status !== "active"
  )
    throw new Error("Canonical Note request already binds different content.");
  return { item: row, created: false };
}

type CanonicalRelationInput = {
  id?: string;
  ownerKey?: string;
  requestId: string;
  callerId: string;
  importId?: string | null;
  sourceItemId: string;
  sourceVersion: number;
  sourceChecksum: string;
  occurrenceLocator: string;
  rawTarget: string;
  rawFragment?: string | null;
  rawLabel?: string | null;
  relationType: string;
  targetItemId?: string | null;
  targetStatus: string;
  anchorStatus: string;
  targetCandidateIds?: readonly string[];
};

async function createNoteRelationInTransaction(
  tx: TransactionSql,
  input: CanonicalRelationInput,
) {
  const candidates = input.targetCandidateIds ?? [];
  const values: postgres.SerializableParameter[] = [
    input.id ?? crypto.randomUUID(),
    "local",
    input.requestId,
    input.callerId,
    input.importId ?? null,
    input.sourceItemId,
    input.sourceVersion,
    input.sourceChecksum,
    input.occurrenceLocator,
    input.rawTarget,
    input.rawFragment ?? null,
    input.rawLabel ?? null,
    input.relationType,
    input.targetItemId ?? null,
    input.targetStatus,
    input.anchorStatus,
    candidates,
  ];
  const rows = await tx.unsafe<Record<string, unknown>[]>(
    `INSERT INTO note_relations
      (id, owner_key, request_id, caller_id, import_id, source_item_id, source_version,
       source_checksum, occurrence_locator, raw_target, raw_fragment, raw_label,
       relation_type, target_item_id, target_status, anchor_status, target_candidate_ids,
       relation_status, created_at, updated_at, version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::uuid[],'active',now(),now(),1)
    ON CONFLICT (owner_key, caller_id) DO NOTHING RETURNING *`,
    values,
  );
  if (rows[0]) return mapRelationRow(rows[0]);
  const existing = await tx.unsafe<Record<string, unknown>[]>(
    "SELECT * FROM note_relations WHERE owner_key='local' AND caller_id=$1 FOR UPDATE",
    [input.callerId],
  );
  if (!existing[0]) throw new Error("Canonical note relation was not created.");
  return mapRelationRow(existing[0]);
}

function mapRelationRow(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    version: Number(row.version),
    requestId: String(row.request_id),
    callerId: String(row.caller_id),
    importId: row.import_id == null ? null : String(row.import_id),
    sourceItemId: String(row.source_item_id),
    sourceVersion: Number(row.source_version),
    sourceChecksum: String(row.source_checksum),
    occurrenceLocator: String(row.occurrence_locator),
    rawTarget: String(row.raw_target),
    rawFragment: row.raw_fragment == null ? null : String(row.raw_fragment),
    rawLabel: row.raw_label == null ? null : String(row.raw_label),
    relationType: String(row.relation_type),
    targetItemId:
      row.target_item_id == null ? null : String(row.target_item_id),
    targetStatus: String(row.target_status),
    anchorStatus: String(row.anchor_status),
    targetCandidateIds: Array.isArray(row.target_candidate_ids)
      ? row.target_candidate_ids.map(String)
      : [],
    relationStatus: String(row.relation_status),
  };
}

type CanonicalApplyInput = {
  plan: SyntheticImportPlan;
  batchId: string;
  leaseOwner: string;
  leaseFence: number;
  sourceBodies: Readonly<Record<string, string>>;
};

/**
 * Canonical materializers intentionally accept only the validated synthetic
 * plan shape. Reviewed real batches should adapt their exact plan to this
 * transaction-level sequence only after a separate authority gate; do not
 * broaden this writer by accepting source paths or arbitrary mappings here.
 */

type CanonicalApplyResult = {
  entryId: string;
  sourceKey: string;
  entryKind: "note" | "link";
  destinationId: string | null;
  result: "created" | "reused" | "linked" | "unresolved";
  status: "committed" | "unchanged" | "unresolved";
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

const SUPPORTED_KINDS = new Set(["note", "link"]);

function sha256(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, child]) => `${JSON.stringify(key)}:${stableJson(child)}`)
    .join(",")}}`;
}

function operationReceiptId(entryId: string) {
  const hex = createHash("sha256")
    .update(`m26:canonical-apply:${entryId}`, "utf8")
    .digest("hex")
    .slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function requireStringMapping(entry: SyntheticImportEntry, key: string) {
  const value = entry.mapping[key];
  if (typeof value !== "string" || !value.trim())
    throw new Error(`Synthetic ${entry.entryKind} mapping is missing ${key}.`);
  return value;
}

function sourceBody(
  entry: SyntheticImportEntry,
  sourceBodies: Readonly<Record<string, string>>,
) {
  const body = sourceBodies[entry.sourceKey];
  if (typeof body !== "string")
    throw new Error(
      `Synthetic fixture body is missing for ${entry.sourceKey}.`,
    );
  if (sha256(body) !== entry.sourceChecksum)
    throw new Error(
      `Synthetic fixture body checksum mismatches ${entry.sourceKey}.`,
    );
  return body;
}

function linkTargetFromSource(
  entry: SyntheticImportEntry,
  body: string,
  relationType: string,
) {
  const locator = entry.occurrenceLocator ?? "";
  const match = /^line:(\d+):(\d+)$/.exec(locator);
  if (!match) throw new Error("Synthetic note relation needs a line locator.");
  const line = body.split(/\r?\n/)[Number(match[1]) - 1];
  const offset = Number(match[2]);
  const authored = line?.slice(offset);
  const pattern =
    relationType === "embed" ? /^!\[\[([^\]]+)\]\]/ : /^\[\[([^\]]+)\]\]/;
  const target = authored?.match(pattern)?.[1]?.split("|")[0]?.trim();
  if (!target)
    throw new Error(
      `Synthetic relation occurrence is not a ${relationType} link.`,
    );
  return target;
}

function relationCallerId(batchId: string, sourceKey: string) {
  return `m26:${batchId}:${sourceKey}`;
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

function entryAuthorityShape(entry: SyntheticImportEntry) {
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
    reasonCode: entry.reasonCode ?? null,
    retryClass: entry.retryClass ?? null,
  };
}

function entryExecutionAuthorityShape(entry: SyntheticImportEntry) {
  return {
    ...entryAuthorityShape(entry),
    requestId: entry.requestId,
  };
}

function persistedEntryAuthorityShape(row: PersistedEntry) {
  const mapping = row.provenance?.mapping;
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
    mapping,
    reasonCode: row.reason_code,
    retryClass: row.retry_class,
  };
}

type CanonicalRelationRow = {
  id: string;
  version: number;
  request_id: string;
  caller_id: string;
  import_id: string | null;
  source_item_id: string;
  source_version: number;
  source_checksum: string;
  occurrence_locator: string;
  raw_target: string;
  raw_fragment: string | null;
  raw_label: string | null;
  relation_type: string;
  target_item_id: string | null;
  target_status: string;
  anchor_status: string;
  target_candidate_ids: string[];
  relation_status: string;
};

function canonicalRelationSnapshot(row: CanonicalRelationRow) {
  return {
    id: row.id,
    version: row.version,
    requestId: row.request_id,
    callerId: row.caller_id,
    importId: row.import_id,
    sourceItemId: row.source_item_id,
    sourceVersion: row.source_version,
    sourceChecksum: row.source_checksum.toLowerCase(),
    occurrenceLocator: row.occurrence_locator,
    rawTarget: row.raw_target,
    rawFragment: row.raw_fragment,
    rawLabel: row.raw_label,
    relationType: row.relation_type,
    targetItemId: row.target_item_id,
    targetStatus: row.target_status,
    anchorStatus: row.anchor_status,
    targetCandidateIds: row.target_candidate_ids ?? [],
    relationStatus: row.relation_status,
  };
}

type CanonicalRelationMappedRow = {
  id: string;
  version: number;
  requestId: string;
  callerId: string;
  importId: string | null;
  sourceItemId: string;
  sourceVersion: number;
  sourceChecksum: string;
  occurrenceLocator: string;
  rawTarget: string;
  rawFragment: string | null;
  rawLabel: string | null;
  relationType: string;
  targetItemId: string | null;
  targetStatus: string;
  anchorStatus: string;
  targetCandidateIds: string[];
  relationStatus: string;
};

function canonicalRelationSnapshotFromMapped(row: CanonicalRelationMappedRow) {
  return canonicalRelationSnapshot({
    id: row.id,
    version: row.version,
    request_id: row.requestId,
    caller_id: row.callerId,
    import_id: row.importId,
    source_item_id: row.sourceItemId,
    source_version: row.sourceVersion,
    source_checksum: row.sourceChecksum,
    occurrence_locator: row.occurrenceLocator,
    raw_target: row.rawTarget,
    raw_fragment: row.rawFragment,
    raw_label: row.rawLabel,
    relation_type: row.relationType,
    target_item_id: row.targetItemId,
    target_status: row.targetStatus,
    anchor_status: row.anchorStatus,
    target_candidate_ids: row.targetCandidateIds,
    relation_status: row.relationStatus,
  });
}

function canonicalDomainSnapshot(snapshot: Record<string, unknown>) {
  const envelopeKeys = new Set([
    "present",
    "identity",
    "owner",
    "destination",
    "creationProof",
    "mutableFingerprint",
    "absenceReason",
    "outcome",
    "outcomeReason",
  ]);
  return Object.fromEntries(
    Object.entries(snapshot).filter(([key]) => !envelopeKeys.has(key)),
  );
}

/** Recheck factory pins and the locked ledger surface before any canonical write. */
async function assertCanonicalPlanAuthority(
  tx: TransactionSql,
  input: CanonicalApplyInput,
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
  const rows = await tx.unsafe<PersistedEntry[]>(
    "SELECT id, sequence, source_key, entry_kind, source_path, source_checksum, occurrence_locator, destination_kind, destination_id, planned_fingerprint, decision, candidate_destinations, provenance, reason_code, retry_class FROM import_ledger_entries WHERE batch_id=$1 ORDER BY sequence, id FOR SHARE",
    [input.batchId],
  );
  if (rows.length !== input.plan.entries.length)
    throw new SyntheticImportLeaseError("batch-conflict");
  const bySourceKey = new Map(rows.map((row) => [row.source_key, row]));
  for (const entry of input.plan.entries) {
    const row = bySourceKey.get(entry.sourceKey);
    if (
      !row ||
      stableJson(entryAuthorityShape(entry)) !==
        stableJson(persistedEntryAuthorityShape(row))
    )
      throw new SyntheticImportLeaseError("batch-conflict");
  }
  return batch;
}

async function updateEntry(
  tx: TransactionSql,
  input: {
    batchId: string;
    entry: SyntheticImportEntry;
    status: "committed" | "unchanged" | "unresolved";
    canonicalRelationId: string | null;
    beforeSnapshot: Record<string, unknown>;
    afterSnapshot: Record<string, unknown>;
    receiptChecksum: string;
    preserveAfterSnapshot: boolean;
  },
) {
  const rows = await tx.unsafe(
    "UPDATE import_ledger_entries SET status=$1, canonical_relation_id=CASE WHEN $9 THEN canonical_relation_id WHEN $2::uuid IS NULL THEN canonical_relation_id ELSE $2::uuid END, before_snapshot=CASE WHEN $9 THEN before_snapshot ELSE $3::jsonb END, after_snapshot=CASE WHEN $9 THEN after_snapshot ELSE $4::jsonb END, operation_receipt_checksum=$5, updated_at=now() WHERE batch_id=$6 AND id=$7 AND sequence=$8 RETURNING id",
    [
      input.status,
      input.canonicalRelationId,
      tx.json(input.beforeSnapshot as postgres.JSONValue),
      tx.json(input.afterSnapshot as postgres.JSONValue),
      input.receiptChecksum,
      input.batchId,
      input.entry.id,
      input.entry.sequence,
      input.preserveAfterSnapshot,
    ],
  );
  if (!rows[0]) throw new SyntheticImportLeaseError("batch-conflict");
}

async function updateActualCounts(tx: TransactionSql, batchId: string) {
  await refreshSyntheticActualCountsInTransaction(tx, batchId);
}

/** Apply one note or note-link entry under the current import fence. */
export async function applySyntheticCanonicalEntryInTransaction(
  tx: TransactionSql,
  input: CanonicalApplyInput & { entry: SyntheticImportEntry },
): Promise<CanonicalApplyResult> {
  await assertCanonicalPlanAuthority(tx, input);
  if (input.entry.entryKind !== "note" && input.entry.entryKind !== "link")
    throw new Error(
      "This M26 slice applies only canonical notes and note links.",
    );
  const plannedEntry = input.plan.entries.find(
    (entry) =>
      entry.id === input.entry.id && entry.sequence === input.entry.sequence,
  );
  if (
    !plannedEntry ||
    stableJson(entryExecutionAuthorityShape(plannedEntry)) !==
      stableJson(entryExecutionAuthorityShape(input.entry))
  )
    throw new SyntheticImportLeaseError("batch-conflict");
  const previous = await existingReceipt(
    tx,
    input.batchId,
    input.entry.id,
    input.entry.sequence,
  );
  const entry = input.entry;
  const priorLedgerRows = previous
    ? await tx.unsafe<
        {
          before_snapshot: Record<string, unknown> | null;
          after_snapshot: Record<string, unknown> | null;
        }[]
      >(
        "SELECT before_snapshot, after_snapshot FROM import_ledger_entries WHERE batch_id=$1 AND id=$2 AND sequence=$3 FOR SHARE",
        [input.batchId, input.entry.id, input.entry.sequence],
      )
    : [];
  const priorLedger = priorLedgerRows[0];
  let result: CanonicalApplyResult["result"];
  let status: CanonicalApplyResult["status"];
  let destinationId: string | null = entry.destinationId;
  let beforeSnapshot: Record<string, unknown>;
  let afterSnapshot: Record<string, unknown>;
  let afterFingerprint = previous?.afterFingerprint ?? null;
  let reasonCode = previous?.reasonCode ?? null;
  let receipt: ReceiptLike | null = previous;
  let preserveAfterSnapshot = false;

  if (entry.entryKind === "note") {
    if (!entry.destinationId || entry.decision !== "create")
      throw new Error(
        "Synthetic canonical note must be a create decision with an ID.",
      );
    const body = sourceBody(entry, input.sourceBodies);
    const title = requireStringMapping(entry, "title");
    const note = await createCanonicalNoteInTransaction(tx, {
      id: entry.destinationId,
      requestId: entry.requestId,
      title,
      body,
    });
    result = previous
      ? (previous.result as CanonicalApplyResult["result"])
      : note.created
        ? "created"
        : "reused";
    status = result === "created" ? "committed" : "unchanged";
    afterSnapshot = previous?.afterFingerprint
      ? {
          id: entry.destinationId,
          kind: "Note",
          title,
          bodyChecksum: entry.sourceChecksum,
        }
      : {
          id: note.item.id,
          kind: note.item.kind,
          version: note.item.version,
          title: note.item.title,
          bodyChecksum: entry.sourceChecksum,
        };
    if (previous) {
      if (!priorLedger?.before_snapshot || !priorLedger.after_snapshot)
        throw new SyntheticImportLeaseError("batch-conflict");
      beforeSnapshot = priorLedger.before_snapshot;
    } else if (note.created) {
      beforeSnapshot = buildSyntheticAbsentApplySnapshot({
        reason: "not-created",
      });
    } else {
      beforeSnapshot = afterSnapshot;
    }
    if (!previous) {
      afterSnapshot = buildSyntheticPresentApplySnapshot(afterSnapshot, {
        identity: String(note.item.id),
        owner: "local",
        destination: String(note.item.id),
        creationProof: entry.requestId,
        version: Number(note.item.version),
      });
      if (!note.created) beforeSnapshot = afterSnapshot;
    }
  } else {
    if (entry.decision === "unresolved") {
      result = "unresolved";
      status = "unresolved";
      destinationId = null;
      beforeSnapshot = buildSyntheticAbsentApplySnapshot({
        reason: "not-created",
      });
      afterSnapshot = buildSyntheticAbsentApplySnapshot({
        reason: "unresolved",
        outcome: "unresolved",
        outcomeReason: entry.reasonCode ?? "ambiguous-link",
        details: {
          targetStatus: "unresolved",
          candidates: entry.candidateDestinations ?? [],
        },
      });
      reasonCode = entry.reasonCode ?? "ambiguous-link";
    } else {
      if (!entry.destinationId || entry.decision !== "link")
        throw new Error(
          "Synthetic canonical note link must be a link decision with an ID.",
        );
      const targetSourceKey = requireStringMapping(entry, "targetSourceKey");
      const relationType = requireStringMapping(entry, "relationType");
      if (relationType !== "link" && relationType !== "embed")
        throw new Error("Synthetic relation type is unsupported.");
      const sourceRows = await tx.unsafe<
        { destination_id: string | null; source_version: number | null }[]
      >(
        "SELECT e.destination_id, c.version AS source_version FROM import_ledger_entries e JOIN content_items c ON c.id=e.destination_id AND c.owner_key='local' WHERE e.batch_id=$1 AND e.source_key=$2 AND e.entry_kind='note' FOR SHARE",
        [input.batchId, entry.sourceKey.replace(/#.*$/, "")],
      );
      const targetRows = await tx.unsafe<{ destination_id: string | null }[]>(
        "SELECT destination_id FROM import_ledger_entries WHERE batch_id=$1 AND source_key=$2 AND entry_kind='note' FOR SHARE",
        [input.batchId, targetSourceKey],
      );
      const sourceItemId = sourceRows[0]?.destination_id;
      const targetItemId = targetRows[0]?.destination_id;
      const sourceVersion = sourceRows[0]?.source_version;
      if (!sourceItemId || !targetItemId || !sourceVersion)
        throw new SyntheticImportLeaseError("batch-conflict");
      const body = sourceBody(
        { ...entry, sourceKey: entry.sourceKey.replace(/#.*$/, "") },
        input.sourceBodies,
      );
      const rawTarget = linkTargetFromSource(entry, body, relationType);
      let relationAfterSnapshot: Record<string, unknown>;
      if (previous) {
        const existingRelation = await tx.unsafe<CanonicalRelationRow[]>(
          "SELECT id, version, request_id, caller_id, import_id, source_item_id, source_version, source_checksum, occurrence_locator, raw_target, raw_fragment, raw_label, relation_type, target_item_id, target_status, anchor_status, target_candidate_ids, relation_status FROM note_relations WHERE owner_key='local' AND id=$1 FOR SHARE",
          [entry.destinationId],
        );
        const relation = existingRelation[0];
        if (!relation) throw new SyntheticImportLeaseError("batch-conflict");
        const priorRows = await tx.unsafe<
          { after_snapshot: Record<string, unknown> | null }[]
        >(
          "SELECT after_snapshot FROM import_ledger_entries WHERE batch_id=$1 AND id=$2 AND sequence=$3 FOR SHARE",
          [input.batchId, entry.id, entry.sequence],
        );
        const immutableSnapshot = priorRows[0]?.after_snapshot;
        if (
          !immutableSnapshot ||
          stableJson(canonicalRelationSnapshot(relation)) !==
            stableJson(canonicalDomainSnapshot(immutableSnapshot))
        )
          throw new SyntheticImportLeaseError("batch-conflict");
        relationAfterSnapshot = canonicalRelationSnapshot(relation);
      } else {
        const relation = await createNoteRelationInTransaction(tx, {
          id: entry.destinationId,
          requestId: entry.requestId,
          callerId: relationCallerId(input.batchId, entry.sourceKey),
          importId: input.batchId,
          ownerKey: "local",
          sourceItemId,
          sourceVersion,
          sourceChecksum: entry.sourceChecksum.toLowerCase(),
          occurrenceLocator: entry.occurrenceLocator ?? "",
          rawTarget,
          rawFragment: null,
          rawLabel: null,
          relationType,
          targetItemId,
          targetStatus: "resolved",
          anchorStatus: "none",
          targetCandidateIds: [],
        });
        relationAfterSnapshot = canonicalRelationSnapshotFromMapped(
          relation as unknown as CanonicalRelationMappedRow,
        );
      }
      beforeSnapshot = buildSyntheticAbsentApplySnapshot({
        reason: "not-created",
      });
      afterSnapshot = buildSyntheticPresentApplySnapshot(
        relationAfterSnapshot,
        {
          identity: entry.destinationId,
          owner: "local",
          destination: entry.destinationId,
          creationProof: entry.requestId,
          version: Number(relationAfterSnapshot.version),
        },
      );
      result = "linked";
      status = previous ? "unchanged" : "committed";
    }
  }

  if (previous) {
    if (!priorLedger?.before_snapshot || !priorLedger.after_snapshot)
      throw new SyntheticImportLeaseError("batch-conflict");
    beforeSnapshot = priorLedger.before_snapshot;
    afterSnapshot = priorLedger.after_snapshot;
  }
  const beforeFingerprint =
    previous?.beforeFingerprint ?? sha256(stableJson(beforeSnapshot));

  if (!receipt) {
    afterFingerprint = sha256(stableJson(afterSnapshot));
    const calculatedChecksum = receiptChecksum({
      batchId: input.batchId,
      operation: "apply",
      sequence: entry.sequence,
      entryId: entry.id,
      result,
      beforeFingerprint,
      afterFingerprint,
      reasonCode,
    });
    receipt = await recordSyntheticOperationReceiptInTransaction(tx, {
      id: operationReceiptId(entry.id),
      batchId: input.batchId,
      sequence: entry.sequence,
      entryId: entry.id,
      operation: "apply",
      requestId: entry.requestId,
      result,
      receiptChecksum: calculatedChecksum,
      beforeFingerprint,
      afterFingerprint,
      reasonCode,
      evidence: buildSyntheticApplyReceiptEvidence({
        batchId: input.batchId,
        sequence: entry.sequence,
        entryId: entry.id,
        requestId: entry.requestId,
        result,
        beforeFingerprint,
        afterFingerprint,
        reasonCode,
      }),
      leaseOwner: input.leaseOwner,
      leaseFence: input.leaseFence,
    });
  } else if (receipt.requestId !== entry.requestId)
    throw new SyntheticImportLeaseError("batch-conflict");

  if (previous) {
    const priorRows = await tx.unsafe<
      {
        status: string;
        destination_id: string | null;
        canonical_relation_id: string | null;
        after_snapshot: Record<string, unknown> | null;
      }[]
    >(
      "SELECT status, destination_id, canonical_relation_id, after_snapshot FROM import_ledger_entries WHERE batch_id=$1 AND id=$2 AND sequence=$3 FOR SHARE",
      [input.batchId, entry.id, entry.sequence],
    );
    const prior = priorRows[0];
    if (!prior) throw new SyntheticImportLeaseError("batch-conflict");
    if (prior.after_snapshot) afterSnapshot = prior.after_snapshot;
    destinationId = prior.destination_id;
    status = prior.status as CanonicalApplyResult["status"];
    preserveAfterSnapshot = true;
  }

  await updateEntry(tx, {
    batchId: input.batchId,
    entry,
    status,
    canonicalRelationId:
      entry.entryKind === "link" && result === "linked"
        ? entry.destinationId
        : null,
    beforeSnapshot,
    afterSnapshot,
    receiptChecksum: receipt.receiptChecksum,
    preserveAfterSnapshot,
  });
  await updateActualCounts(tx, input.batchId);
  return {
    entryId: entry.id,
    sourceKey: entry.sourceKey,
    entryKind: entry.entryKind as "note" | "link",
    destinationId,
    result,
    status,
  };
}

/** Apply all canonical note and note-link entries in deterministic sequence order. */
export async function applySyntheticCanonicalNotesInTransaction(
  tx: TransactionSql,
  input: CanonicalApplyInput,
) {
  await assertCanonicalPlanAuthority(tx, input);
  const entries = input.plan.entries
    .filter(
      (entry) =>
        SUPPORTED_KINDS.has(entry.entryKind) &&
        (entry.entryKind !== "link" ||
          entry.destinationKind === "note-relation"),
    )
    .sort((left, right) => left.sequence - right.sequence);
  if (!entries.length)
    throw new Error("Synthetic canonical apply has no note entries.");
  const results: CanonicalApplyResult[] = [];
  for (const entry of entries)
    results.push(
      await applySyntheticCanonicalEntryInTransaction(tx, { ...input, entry }),
    );
  return results;
}
