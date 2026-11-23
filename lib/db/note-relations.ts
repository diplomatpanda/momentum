import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb } from "./client";
import {
  contentItems,
  noteRelations,
  type ContentItem,
  type NoteRelation,
} from "./schema";
import {
  findNoteAnchor,
  findNoteOccurrence,
  type NoteContext,
  type SourceOccurrence,
} from "../note-context";

export type NoteRelationStatus = "resolved" | "ambiguous" | "unresolved";
export type NoteAnchorStatus = "none" | "resolved" | "ambiguous" | "missing";
export type NoteRelationType = "link" | "embed";
export type NoteRelationLifecycle = "active" | "retired";
export type TransactionSql = ReturnType<typeof getDb>["sql"];

export type NoteNode = Pick<ContentItem, "id" | "title" | "status" | "version">;

export type NoteRelationView = {
  relation: NoteRelation;
  source: NoteNode;
  target: NoteNode | null;
  candidates: NoteNode[];
};

export type NoteRelationContext = NoteRelationView & {
  targetContext: NoteContext | null;
  sourceContext: SourceOccurrence;
  sourceStatus: "current" | "stale";
};

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const MAX_CANDIDATES = 20;

export class NoteRelationConflictError extends Error {
  readonly status = 409;

  constructor(message = "This note relation changed. Reload before retrying.") {
    super(message);
    this.name = "NoteRelationConflictError";
  }
}

export type CreateNoteRelationInput = {
  id?: string;
  requestId: string;
  callerId: string;
  importId?: string | null;
  ownerKey?: string;
  sourceItemId: string;
  sourceVersion: number;
  sourceChecksum: string;
  occurrenceLocator: string;
  rawTarget: string;
  rawFragment?: string | null;
  rawLabel?: string | null;
  relationType: NoteRelationType;
  targetItemId?: string | null;
  targetStatus: NoteRelationStatus;
  anchorStatus: NoteAnchorStatus;
  targetCandidateIds?: string[];
  expectedVersion?: number;
};

function limitValue(value?: number) {
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(value ?? DEFAULT_LIMIT)));
}

function node(item: ContentItem): NoteNode {
  return {
    id: item.id,
    title: item.title,
    status: item.status,
    version: item.version,
  };
}

function checksum(body: string) {
  return createHash("sha256").update(body, "utf8").digest("hex");
}

async function assertWritableRelation(input: CreateNoteRelationInput) {
  const ownerKey = input.ownerKey ?? "local";
  if (ownerKey !== "local")
    throw new Error("Note relations are limited to the local owner.");
  const candidates = input.targetCandidateIds ?? [];
  if (
    !Number.isSafeInteger(input.sourceVersion) ||
    input.sourceVersion < 1 ||
    !/^[0-9a-f]{64}$/i.test(input.sourceChecksum)
  )
    throw new Error(
      "A note relation requires a positive source version and SHA-256 checksum.",
    );
  if (
    candidates.length > MAX_CANDIDATES ||
    new Set(candidates).size !== candidates.length
  )
    throw new Error(
      `A note relation may contain at most ${MAX_CANDIDATES} unique candidates.`,
    );
  if (input.targetStatus === "resolved" && !input.targetItemId)
    throw new Error("A resolved note relation requires a canonical target.");
  if (input.targetStatus !== "resolved" && input.targetItemId)
    throw new Error(
      "Only resolved note relations may have a canonical target.",
    );
  if (
    input.anchorStatus === "none"
      ? input.rawFragment !== null && input.rawFragment !== undefined
      : !input.rawFragment
  )
    throw new Error("Anchor status and raw fragment must agree.");
  const ids = [
    ...new Set(
      [input.sourceItemId, input.targetItemId, ...candidates].filter(
        (id): id is string => Boolean(id),
      ),
    ),
  ];
  const { db } = getDb();
  const rows = await db
    .select({ id: contentItems.id })
    .from(contentItems)
    .where(
      and(inArray(contentItems.id, ids), eq(contentItems.ownerKey, "local")),
    );
  if (rows.length !== ids.length)
    throw new Error("Every note relation item must belong to the local owner.");
}

function samePayload(existing: NoteRelation, input: CreateNoteRelationInput) {
  return (
    existing.requestId === input.requestId &&
    existing.importId === (input.importId ?? null) &&
    existing.sourceItemId === input.sourceItemId &&
    existing.sourceVersion === input.sourceVersion &&
    existing.sourceChecksum.toLowerCase() ===
      input.sourceChecksum.toLowerCase() &&
    existing.occurrenceLocator === input.occurrenceLocator &&
    existing.rawTarget === input.rawTarget &&
    existing.rawFragment === (input.rawFragment ?? null) &&
    existing.rawLabel === (input.rawLabel ?? null) &&
    existing.relationType === input.relationType &&
    existing.targetItemId === (input.targetItemId ?? null) &&
    existing.targetStatus === input.targetStatus &&
    existing.anchorStatus === input.anchorStatus &&
    JSON.stringify(existing.targetCandidateIds ?? []) ===
      JSON.stringify(input.targetCandidateIds ?? [])
  );
}

/** Persist a resolver-produced row without attempting resolution in Momentum. */
export async function createNoteRelation(input: CreateNoteRelationInput) {
  await assertWritableRelation(input);
  const { db } = getDb();
  const now = new Date();
  const ownerKey = input.ownerKey ?? "local";
  const sourceChecksum = input.sourceChecksum.toLowerCase();
  const [current] = await db
    .select()
    .from(noteRelations)
    .where(
      and(
        eq(noteRelations.ownerKey, ownerKey),
        eq(noteRelations.callerId, input.callerId),
      ),
    )
    .limit(1);
  if (current) {
    if (samePayload(current, input)) {
      if (
        current.relationStatus !== "retired" ||
        input.expectedVersion !== current.version
      )
        return current;
      const [reactivated] = await db
        .update(noteRelations)
        .set({
          relationStatus: "active",
          retiredAt: null,
          updatedAt: now,
          version: current.version + 1,
        })
        .where(
          and(
            eq(noteRelations.id, current.id),
            eq(noteRelations.version, input.expectedVersion),
          ),
        )
        .returning();
      if (!reactivated) throw new NoteRelationConflictError();
      return reactivated;
    }
    if (
      input.expectedVersion === undefined ||
      input.expectedVersion !== current.version
    )
      throw new NoteRelationConflictError();
    const [updated] = await db
      .update(noteRelations)
      .set({
        requestId: input.requestId,
        importId: input.importId ?? null,
        sourceItemId: input.sourceItemId,
        sourceVersion: input.sourceVersion,
        sourceChecksum,
        occurrenceLocator: input.occurrenceLocator,
        rawTarget: input.rawTarget,
        rawFragment: input.rawFragment ?? null,
        rawLabel: input.rawLabel ?? null,
        relationType: input.relationType,
        targetItemId: input.targetItemId ?? null,
        targetStatus: input.targetStatus,
        anchorStatus: input.anchorStatus,
        targetCandidateIds: input.targetCandidateIds ?? [],
        relationStatus: "active",
        retiredAt: null,
        updatedAt: now,
        version: current.version + 1,
      })
      .where(
        and(
          eq(noteRelations.id, current.id),
          eq(noteRelations.version, input.expectedVersion),
        ),
      )
      .returning();
    if (!updated) throw new NoteRelationConflictError();
    return updated;
  }
  const [inserted] = await db
    .insert(noteRelations)
    .values({
      id: input.id ?? crypto.randomUUID(),
      requestId: input.requestId,
      callerId: input.callerId,
      importId: input.importId ?? null,
      ownerKey,
      sourceItemId: input.sourceItemId,
      sourceVersion: input.sourceVersion,
      sourceChecksum,
      occurrenceLocator: input.occurrenceLocator,
      rawTarget: input.rawTarget,
      rawFragment: input.rawFragment ?? null,
      rawLabel: input.rawLabel ?? null,
      relationType: input.relationType,
      targetItemId: input.targetItemId ?? null,
      targetStatus: input.targetStatus,
      anchorStatus: input.anchorStatus,
      targetCandidateIds: input.targetCandidateIds ?? [],
      relationStatus: "active",
      retiredAt: null,
      createdAt: now,
      updatedAt: now,
      version: 1,
    })
    .onConflictDoNothing()
    .returning();
  if (inserted) return inserted;
  const [replayed] = await db
    .select()
    .from(noteRelations)
    .where(
      and(
        eq(noteRelations.ownerKey, ownerKey),
        eq(noteRelations.callerId, input.callerId),
      ),
    )
    .limit(1);
  if (replayed && samePayload(replayed, input)) return replayed;
  throw new NoteRelationConflictError();
}

async function contentNode(id: string, ownerKey: string) {
  const { db } = getDb();
  const rows = await db
    .select()
    .from(contentItems)
    .where(and(eq(contentItems.id, id), eq(contentItems.ownerKey, ownerKey)))
    .limit(1);
  return rows[0] ?? null;
}

async function toView(
  relation: NoteRelation,
  ownerKey: string,
): Promise<NoteRelationView | null> {
  const source = await contentNode(relation.sourceItemId, ownerKey);
  if (!source) return null;
  const target = relation.targetItemId
    ? await contentNode(relation.targetItemId, ownerKey)
    : null;
  const ids = [...new Set((relation.targetCandidateIds ?? []).filter(Boolean))];
  const candidates = ids.length
    ? await (async () => {
        const { db } = getDb();
        const rows = await db
          .select()
          .from(contentItems)
          .where(
            and(
              inArray(contentItems.id, ids),
              eq(contentItems.ownerKey, ownerKey),
            ),
          );
        const byId = new Map(rows.map((row) => [row.id, row]));
        return ids.flatMap((id) => {
          const item = byId.get(id);
          return item ? [node(item)] : [];
        });
      })()
    : [];
  return {
    relation,
    source: node(source),
    target: target ? node(target) : null,
    candidates,
  };
}

export async function getNoteRelation(id: string, ownerKey = "local") {
  if (ownerKey !== "local") return null;
  const { db } = getDb();
  const rows = await db
    .select()
    .from(noteRelations)
    .where(
      and(
        eq(noteRelations.id, id),
        eq(noteRelations.ownerKey, ownerKey),
        eq(noteRelations.relationStatus, "active"),
      ),
    )
    .limit(1);
  return rows[0] ? toView(rows[0], ownerKey) : null;
}

async function listRelations(
  column: typeof noteRelations.sourceItemId | typeof noteRelations.targetItemId,
  itemId: string,
  ownerKey: string,
  limit?: number,
) {
  if (ownerKey !== "local") return [];
  const { db } = getDb();
  const rows = await db
    .select()
    .from(noteRelations)
    .where(
      and(
        eq(column, itemId),
        eq(noteRelations.ownerKey, ownerKey),
        eq(noteRelations.relationStatus, "active"),
      ),
    )
    .orderBy(asc(noteRelations.occurrenceLocator), asc(noteRelations.id))
    .limit(limitValue(limit));
  const views = await Promise.all(rows.map((row) => toView(row, ownerKey)));
  return views.filter((view): view is NoteRelationView => view !== null);
}

export function listForwardNoteRelations(
  itemId: string,
  options?: { ownerKey?: string; limit?: number },
) {
  return listRelations(
    noteRelations.sourceItemId,
    itemId,
    options?.ownerKey ?? "local",
    options?.limit,
  );
}

export function listBacklinkNoteRelations(
  itemId: string,
  options?: { ownerKey?: string; limit?: number },
) {
  return listRelations(
    noteRelations.targetItemId,
    itemId,
    options?.ownerKey ?? "local",
    options?.limit,
  );
}

export async function getNoteRelationContext(
  id: string,
  ownerKey = "local",
): Promise<NoteRelationContext | null> {
  const view = await getNoteRelation(id, ownerKey);
  if (!view) return null;
  const sourceItem = await contentNode(view.relation.sourceItemId, ownerKey);
  if (!sourceItem) return null;
  const targetItem = view.relation.targetItemId
    ? await contentNode(view.relation.targetItemId, ownerKey)
    : null;
  return {
    ...view,
    sourceContext: findNoteOccurrence(
      sourceItem.body,
      view.relation.occurrenceLocator,
    ),
    sourceStatus:
      sourceItem.version === view.relation.sourceVersion &&
      checksum(sourceItem.body) === view.relation.sourceChecksum.toLowerCase()
        ? "current"
        : "stale",
    targetContext:
      view.relation.targetStatus === "resolved" && targetItem
        ? findNoteAnchor(targetItem.body, view.relation.rawFragment)
        : null,
  };
}

export async function retireNoteRelation(
  id: string,
  expectedVersion: number,
  ownerKey = "local",
) {
  if (ownerKey !== "local")
    throw new Error("Note relations are limited to the local owner.");
  const { db } = getDb();
  const [updated] = await db
    .update(noteRelations)
    .set({
      relationStatus: "retired",
      retiredAt: new Date(),
      updatedAt: new Date(),
      version: expectedVersion + 1,
    })
    .where(
      and(
        eq(noteRelations.id, id),
        eq(noteRelations.ownerKey, ownerKey),
        eq(noteRelations.relationStatus, "active"),
        eq(noteRelations.version, expectedVersion),
      ),
    )
    .returning();
  if (!updated) throw new NoteRelationConflictError();
  return updated;
}

type RawTransactionRelation = {
  id: string;
  owner_key: string;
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
  relation_type: NoteRelationType;
  target_item_id: string | null;
  target_status: NoteRelationStatus;
  anchor_status: NoteAnchorStatus;
  target_candidate_ids: string[];
  relation_status: NoteRelationLifecycle;
  retired_at: Date | null;
  created_at: Date;
  updated_at: Date;
  version: number;
};

function mapTransactionRelationRow(row: RawTransactionRelation): NoteRelation {
  return {
    id: row.id,
    ownerKey: row.owner_key,
    requestId: row.request_id,
    callerId: row.caller_id,
    importId: row.import_id,
    sourceItemId: row.source_item_id,
    sourceVersion: row.source_version,
    sourceChecksum: row.source_checksum,
    occurrenceLocator: row.occurrence_locator,
    rawTarget: row.raw_target,
    rawFragment: row.raw_fragment,
    rawLabel: row.raw_label,
    relationType: row.relation_type,
    targetItemId: row.target_item_id,
    targetStatus: row.target_status,
    anchorStatus: row.anchor_status,
    targetCandidateIds: row.target_candidate_ids,
    relationStatus: row.relation_status,
    retiredAt: row.retired_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: row.version,
  };
}

function normalizedTransactionInput(input: CreateNoteRelationInput) {
  return {
    ...input,
    ownerKey: input.ownerKey ?? "local",
    importId: input.importId ?? null,
    sourceChecksum: input.sourceChecksum.toLowerCase(),
    rawFragment: input.rawFragment ?? null,
    rawLabel: input.rawLabel ?? null,
    targetItemId: input.targetItemId ?? null,
    targetCandidateIds: input.targetCandidateIds ?? [],
  };
}

async function assertTransactionRelationInput(
  tx: TransactionSql,
  rawInput: CreateNoteRelationInput,
) {
  const input = normalizedTransactionInput(rawInput);
  if (input.ownerKey !== "local")
    throw new Error("Note relations are limited to the local owner.");
  if (
    !Number.isSafeInteger(input.sourceVersion) ||
    input.sourceVersion < 1 ||
    !/^[0-9a-f]{64}$/.test(input.sourceChecksum) ||
    !input.requestId ||
    !input.callerId ||
    !input.sourceItemId ||
    !input.rawTarget ||
    !input.occurrenceLocator
  )
    throw new Error("A note relation contains an invalid bounded field.");
  if (
    input.targetCandidateIds.length > MAX_CANDIDATES ||
    new Set(input.targetCandidateIds).size !== input.targetCandidateIds.length
  )
    throw new Error("A note relation has too many candidates.");
  if (input.targetStatus === "resolved" && !input.targetItemId)
    throw new Error("A resolved note relation requires a target.");
  if (input.targetStatus !== "resolved" && input.targetItemId)
    throw new Error("Only resolved note relations may have a target.");
  if (
    input.anchorStatus === "none"
      ? input.rawFragment !== null
      : !input.rawFragment
  )
    throw new Error("Anchor status and raw fragment must agree.");
  const ids = [
    ...new Set(
      [
        input.sourceItemId,
        input.targetItemId,
        ...input.targetCandidateIds,
      ].filter((id): id is string => Boolean(id)),
    ),
  ];
  for (const id of ids) {
    const rows = await tx.unsafe<{ id: string }[]>(
      "SELECT id FROM content_items WHERE id=$1 AND owner_key='local' FOR SHARE",
      [id],
    );
    if (!rows[0])
      throw new Error(
        "Every note relation item must belong to the local owner.",
      );
  }
  return input;
}

function sameTransactionPayload(
  row: NoteRelation,
  input: ReturnType<typeof normalizedTransactionInput>,
) {
  return (
    row.requestId === input.requestId &&
    row.importId === input.importId &&
    row.sourceItemId === input.sourceItemId &&
    row.sourceVersion === input.sourceVersion &&
    row.sourceChecksum.toLowerCase() === input.sourceChecksum &&
    row.occurrenceLocator === input.occurrenceLocator &&
    row.rawTarget === input.rawTarget &&
    row.rawFragment === input.rawFragment &&
    row.rawLabel === input.rawLabel &&
    row.relationType === input.relationType &&
    row.targetItemId === input.targetItemId &&
    row.targetStatus === input.targetStatus &&
    row.anchorStatus === input.anchorStatus &&
    JSON.stringify(row.targetCandidateIds ?? []) ===
      JSON.stringify(input.targetCandidateIds)
  );
}

/** M26 extension: persist a relation while the import transaction is open. */
export async function createNoteRelationInTransaction(
  tx: TransactionSql,
  rawInput: CreateNoteRelationInput,
) {
  const input = await assertTransactionRelationInput(tx, rawInput);
  const currentRows = await tx.unsafe<RawTransactionRelation[]>(
    "SELECT * FROM note_relations WHERE owner_key=$1 AND caller_id=$2 FOR UPDATE",
    [input.ownerKey, input.callerId],
  );
  const current = currentRows[0]
    ? mapTransactionRelationRow(currentRows[0])
    : undefined;
  if (current) {
    if (sameTransactionPayload(current, input)) return current;
    if (
      input.expectedVersion === undefined ||
      input.expectedVersion !== current.version
    )
      throw new NoteRelationConflictError();
    const updated = await tx.unsafe<RawTransactionRelation[]>(
      "UPDATE note_relations SET request_id=$1, import_id=$2, source_item_id=$3, source_version=$4, source_checksum=$5, occurrence_locator=$6, raw_target=$7, raw_fragment=$8, raw_label=$9, relation_type=$10, target_item_id=$11, target_status=$12, anchor_status=$13, target_candidate_ids=$14::uuid[], relation_status='active', retired_at=NULL, updated_at=now(), version=version+1 WHERE id=$15 AND version=$16 RETURNING *",
      [
        input.requestId,
        input.importId,
        input.sourceItemId,
        input.sourceVersion,
        input.sourceChecksum,
        input.occurrenceLocator,
        input.rawTarget,
        input.rawFragment,
        input.rawLabel,
        input.relationType,
        input.targetItemId,
        input.targetStatus,
        input.anchorStatus,
        input.targetCandidateIds,
        current.id,
        input.expectedVersion,
      ],
    );
    if (!updated[0]) throw new NoteRelationConflictError();
    return mapTransactionRelationRow(updated[0]);
  }
  const inserted = await tx.unsafe<RawTransactionRelation[]>(
    "INSERT INTO note_relations (id, owner_key, request_id, caller_id, import_id, source_item_id, source_version, source_checksum, occurrence_locator, raw_target, raw_fragment, raw_label, relation_type, target_item_id, target_status, anchor_status, target_candidate_ids, relation_status, created_at, updated_at, version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::uuid[],'active',now(),now(),1) ON CONFLICT (owner_key, caller_id) DO NOTHING RETURNING *",
    [
      input.id ?? randomUUID(),
      input.ownerKey,
      input.requestId,
      input.callerId,
      input.importId,
      input.sourceItemId,
      input.sourceVersion,
      input.sourceChecksum,
      input.occurrenceLocator,
      input.rawTarget,
      input.rawFragment,
      input.rawLabel,
      input.relationType,
      input.targetItemId,
      input.targetStatus,
      input.anchorStatus,
      input.targetCandidateIds,
    ],
  );
  if (inserted[0]) return mapTransactionRelationRow(inserted[0]);
  const replay = await tx.unsafe<RawTransactionRelation[]>(
    "SELECT * FROM note_relations WHERE owner_key=$1 AND caller_id=$2 FOR UPDATE",
    [input.ownerKey, input.callerId],
  );
  if (replay[0]) {
    const row = mapTransactionRelationRow(replay[0]);
    if (sameTransactionPayload(row, input)) return row;
  }
  throw new NoteRelationConflictError();
}

export async function retireNoteRelationInTransaction(
  tx: TransactionSql,
  id: string,
  expectedVersion: number,
) {
  const rows = await tx.unsafe<RawTransactionRelation[]>(
    "UPDATE note_relations SET relation_status='retired', retired_at=now(), updated_at=now(), version=version+1 WHERE id=$1 AND owner_key='local' AND relation_status='active' AND version=$2 RETURNING *",
    [id, expectedVersion],
  );
  if (!rows[0]) throw new NoteRelationConflictError();
  return mapTransactionRelationRow(rows[0]);
}
