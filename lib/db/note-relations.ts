import { createHash } from "node:crypto";
import { and, asc, eq, inArray, ne } from "drizzle-orm";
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
      and(
        inArray(contentItems.id, ids),
        eq(contentItems.ownerKey, "local"),
        ne(contentItems.kind, "Review"),
      ),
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

export async function listUnresolvedNoteRelations() {
  const { db } = getDb();
  const rows = await db
    .select({
      id: noteRelations.id,
      sourceTitle: contentItems.title,
      rawTarget: noteRelations.rawTarget,
      targetStatus: noteRelations.targetStatus,
    })
    .from(noteRelations)
    .innerJoin(
      contentItems,
      and(
        eq(contentItems.id, noteRelations.sourceItemId),
        eq(contentItems.ownerKey, noteRelations.ownerKey),
      ),
    )
    .where(
      and(
        eq(noteRelations.ownerKey, "local"),
        eq(noteRelations.relationStatus, "active"),
        inArray(noteRelations.targetStatus, ["ambiguous", "unresolved"]),
      ),
    )
    .orderBy(
      asc(contentItems.title),
      asc(noteRelations.occurrenceLocator),
      asc(noteRelations.id),
    )
    .limit(MAX_LIMIT + 1);
  return { links: rows.slice(0, MAX_LIMIT), limited: rows.length > MAX_LIMIT };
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
