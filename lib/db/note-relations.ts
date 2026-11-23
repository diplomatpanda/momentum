import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb } from "./client";
import {
  contentItems,
  noteRelations,
  type ContentItem,
  type NoteRelation,
} from "./schema";
import { findNoteAnchor, type NoteContext } from "../note-context";

export type NoteRelationStatus = "resolved" | "ambiguous" | "unresolved";
export type NoteAnchorStatus = "none" | "resolved" | "ambiguous" | "missing";
export type NoteRelationType = "link" | "embed";

export type NoteNode = Pick<ContentItem, "id" | "title" | "status" | "version">;

export type NoteRelationView = {
  relation: NoteRelation;
  source: NoteNode;
  target: NoteNode | null;
  candidates: NoteNode[];
};

export type NoteRelationContext = NoteRelationView & {
  targetContext: NoteContext | null;
  sourceBody: string;
};

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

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

/** Persist a resolver-produced row without attempting resolution in Momentum. */
export async function createNoteRelation(input: CreateNoteRelationInput) {
  const { db } = getDb();
  const now = new Date();
  const [inserted] = await db
    .insert(noteRelations)
    .values({
      id: input.id ?? crypto.randomUUID(),
      requestId: input.requestId,
      callerId: input.callerId,
      importId: input.importId ?? null,
      ownerKey: input.ownerKey ?? "local",
      sourceItemId: input.sourceItemId,
      sourceVersion: input.sourceVersion,
      sourceChecksum: input.sourceChecksum,
      occurrenceLocator: input.occurrenceLocator,
      rawTarget: input.rawTarget,
      rawFragment: input.rawFragment ?? null,
      rawLabel: input.rawLabel ?? null,
      relationType: input.relationType,
      targetItemId: input.targetItemId ?? null,
      targetStatus: input.targetStatus,
      anchorStatus: input.anchorStatus,
      targetCandidateIds: input.targetCandidateIds ?? [],
      createdAt: now,
      updatedAt: now,
      version: 1,
    })
    .onConflictDoNothing({ target: noteRelations.requestId })
    .returning();
  return inserted ?? null;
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
  const { db } = getDb();
  const rows = await db
    .select()
    .from(noteRelations)
    .where(and(eq(noteRelations.id, id), eq(noteRelations.ownerKey, ownerKey)))
    .limit(1);
  return rows[0] ? toView(rows[0], ownerKey) : null;
}

async function listRelations(
  column: typeof noteRelations.sourceItemId | typeof noteRelations.targetItemId,
  itemId: string,
  ownerKey: string,
  limit?: number,
) {
  const { db } = getDb();
  const rows = await db
    .select()
    .from(noteRelations)
    .where(and(eq(column, itemId), eq(noteRelations.ownerKey, ownerKey)))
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
    sourceBody: sourceItem.body,
    targetContext:
      view.relation.targetStatus === "resolved" && targetItem
        ? findNoteAnchor(targetItem.body, view.relation.rawFragment)
        : null,
  };
}
