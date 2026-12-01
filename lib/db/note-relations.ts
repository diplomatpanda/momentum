import { createHash } from "node:crypto";
import {
  and,
  asc,
  count,
  eq,
  ilike,
  inArray,
  or,
  sql as expr,
  notInArray,
  desc,
} from "drizzle-orm";
import { getDb } from "./client";
import {
  contentItems,
  noteRelations,
  noteRelationResolutions,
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

export class NoteRelationInputError extends Error {
  readonly status = 400;

  constructor(message: string) {
    super(message);
    this.name = "NoteRelationInputError";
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
      await db
        .delete(noteRelationResolutions)
        .where(
          and(
            eq(noteRelationResolutions.ownerKey, ownerKey),
            eq(noteRelationResolutions.relationId, current.id),
          ),
        );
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
    await db
      .delete(noteRelationResolutions)
      .where(
        and(
          eq(noteRelationResolutions.ownerKey, ownerKey),
          eq(noteRelationResolutions.relationId, current.id),
        ),
      );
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

function sourcePathExpression() {
  return expr<string>`COALESCE((SELECT min(n.source_path) FROM native_source_provenance n WHERE n.owner_key=${contentItems.ownerKey} AND n.content_item_id=${contentItems.id} AND n.evidence_kind='source'),
    (SELECT min(i.source_path) FROM import_ledger_entries i WHERE i.destination_id=${contentItems.id}), '')`;
}
export async function listUnresolvedNoteRelations(
  options: {
    query?: string;
    status?: "ambiguous" | "unresolved";
    folder?: string;
    candidateFilter?: "with" | "without";
    literal?: string;
    order?: "unambiguous" | "recent";
    deferred?: string[];
    page?: number;
    limit?: number;
  } = {},
) {
  const { db } = getDb();
  const limit = limitValue(options.limit);
  const page = Math.max(1, Math.floor(options.page ?? 1));
  const query = options.query?.trim() ?? "";
  const conditions = [
    eq(noteRelations.ownerKey, "local"),
    eq(noteRelations.relationStatus, "active"),
    inArray(noteRelations.targetStatus, ["ambiguous", "unresolved"]),
    options.status ? eq(noteRelations.targetStatus, options.status) : undefined,
    options.deferred?.length
      ? notInArray(noteRelations.id, options.deferred)
      : undefined,
    options.folder
      ? expr`strpos(lower(regexp_replace(${sourcePathExpression()}, '[^/]*$', '')), lower(${options.folder})) > 0`
      : undefined,
    options.literal
      ? expr`strpos(lower(${noteRelations.rawTarget}),lower(${options.literal}))>0`
      : undefined,
    options.candidateFilter
      ? expr`(COALESCE(cardinality(${noteRelations.targetCandidateIds}),0)>0)=${options.candidateFilter === "with"}`
      : undefined,
    query
      ? or(
          ilike(contentItems.title, "%" + query + "%"),
          ilike(noteRelations.rawTarget, "%" + query + "%"),
        )
      : undefined,
  ];
  const offset = (page - 1) * limit;
  const rows = await db
    .select({
      id: noteRelations.id,
      sourceTitle: contentItems.title,
      sourceId: contentItems.id,
      sourceCount: expr<number>`(SELECT COUNT(DISTINCT other.source_item_id)::int FROM note_relations other WHERE other.owner_key=${noteRelations.ownerKey} AND other.relation_status='active' AND other.target_status IN ('ambiguous','unresolved') AND other.raw_target=${noteRelations.rawTarget})`,
      sourceBody: contentItems.body,
      occurrenceLocator: noteRelations.occurrenceLocator,
      rawTarget: noteRelations.rawTarget,
      rawLabel: noteRelations.rawLabel,
      targetCandidateIds: noteRelations.targetCandidateIds,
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
    .where(and(...conditions))
    .orderBy(
      ...(options.order === "unambiguous"
        ? [
            expr`CASE WHEN cardinality(${noteRelations.targetCandidateIds})=1 THEN 0 WHEN cardinality(${noteRelations.targetCandidateIds})>1 THEN 1 ELSE 2 END`,
          ]
        : []),
      ...(options.order === "recent" ? [desc(noteRelations.updatedAt)] : []),
      asc(contentItems.title),
      asc(noteRelations.occurrenceLocator),
      asc(noteRelations.id),
    )
    .limit(limit)
    .offset(offset);
  const [total] = await db
    .select({ count: count() })
    .from(noteRelations)
    .innerJoin(
      contentItems,
      and(
        eq(contentItems.id, noteRelations.sourceItemId),
        eq(contentItems.ownerKey, noteRelations.ownerKey),
      ),
    )
    .where(and(...conditions));
  const totalCount = Number(total?.count ?? 0);
  const candidateIds = [
    ...new Set(rows.flatMap((row) => row.targetCandidateIds ?? [])),
  ];
  const candidateRows = candidateIds.length
    ? await db
        .select({
          id: contentItems.id,
          title: contentItems.title,
          body: contentItems.body,
          status: contentItems.status,
        })
        .from(contentItems)
        .where(
          and(
            inArray(contentItems.id, candidateIds),
            eq(contentItems.ownerKey, "local"),
          ),
        )
    : [];
  const candidateById = new Map(candidateRows.map((row) => [row.id, row]));
  const normalizeTarget = (value: string) =>
    value
      .trim()
      .replace(/\\/g, "/")
      .split("#", 1)[0]
      .split("/")
      .pop()
      ?.replace(/\.(?:md|markdown)$/i, "")
      .toLocaleLowerCase() ?? "";
  const links = rows.map((row) => {
    const candidates = (row.targetCandidateIds ?? []).flatMap((id) => {
      const candidate = candidateById.get(id);
      if (!candidate) return [];
      return [
        {
          id: candidate.id,
          title: candidate.title,
          status: candidate.status,
          excerpt: candidate.body.slice(0, 280),
        },
      ];
    });
    const likelyMatch =
      candidates.length === 1 &&
      candidates[0].status === "active" &&
      normalizeTarget(candidates[0].title) === normalizeTarget(row.rawTarget);
    return {
      id: row.id,
      sourceId: row.sourceId,
      sourceCount: Number(row.sourceCount),
      sourceTitle: row.sourceTitle,
      rawTarget: row.rawTarget,
      rawLabel: row.rawLabel,
      targetStatus: row.targetStatus,
      sourceExcerpt: findNoteOccurrence(
        row.sourceBody,
        row.occurrenceLocator,
      ).context.join("\n"),
      candidates,
      likelyMatch,
    };
  });
  return {
    links,
    limited: offset + rows.length < totalCount,
    total: totalCount,
    page,
    pageSize: limit,
  };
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

export async function relationRepairContext(relation: NoteRelation) {
  const { db, sql } = getDb();
  const [records, following] = await Promise.all([
    relation.targetCandidateIds?.length
      ? db
          .select({
            id: contentItems.id,
            body: contentItems.body,
            path: sourcePathExpression(),
          })
          .from(contentItems)
          .where(
            and(
              eq(contentItems.ownerKey, relation.ownerKey),
              inArray(contentItems.id, relation.targetCandidateIds),
            ),
          )
      : [],
    sql`SELECT id FROM note_relations WHERE owner_key=${relation.ownerKey} AND source_item_id=${relation.sourceItemId} AND id<>${relation.id} AND relation_status='active' AND target_status IN ('ambiguous','unresolved') ORDER BY occurrence_locator,id LIMIT 1`,
  ]);
  return {
    nextId: following[0]?.id as string | undefined,
    candidates: records.map((row) => {
      const anchor = findNoteAnchor(row.body, relation.rawFragment);
      return {
        id: row.id,
        folder:
          row.path.split("/").slice(0, -1).join("/") ||
          (row.path ? "Root folder" : "Library"),
        heading: anchor.line ?? row.body.match(/^#{1,6}\s+(.+)$/m)?.[1] ?? "",
        excerpt: anchor.context.join("\n") || row.body.slice(0, 280),
      };
    }),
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
  return db.transaction(async (tx) => {
    const [updated] = await tx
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
    await tx
      .delete(noteRelationResolutions)
      .where(
        and(
          eq(noteRelationResolutions.relationId, id),
          eq(noteRelationResolutions.ownerKey, ownerKey),
        ),
      );
    return updated;
  });
}

type ResolveNoteRelationInput = {
  relationId: string;
  expectedVersion: number;
  targetItemId?: string;
  action: "resolve" | "restore";
  ownerKey?: string;
};

/**
 * Resolve a canonical target from the existing candidate set, or restore the
 * previous unresolved state. The relation row remains the source of truth and
 * the compare-and-swap version prevents an old detail page from overwriting a
 * newer import.
 */
export async function updateNoteRelationTarget(
  input: ResolveNoteRelationInput,
) {
  const ownerKey = input.ownerKey ?? "local";
  if (ownerKey !== "local")
    throw new NoteRelationInputError("Note relations are local only.");
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1)
    throw new NoteRelationInputError("Provide a valid relation version.");
  if (input.action === "resolve" && !input.targetItemId)
    throw new NoteRelationInputError("Choose a canonical target.");
  const { db } = getDb();
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(noteRelations)
      .where(
        and(
          eq(noteRelations.id, input.relationId),
          eq(noteRelations.ownerKey, ownerKey),
          eq(noteRelations.relationStatus, "active"),
        ),
      )
      .for("update")
      .limit(1);
    if (!current) throw new NoteRelationInputError("Note relation not found.");
    if (current.version !== input.expectedVersion)
      throw new NoteRelationConflictError();

    const [source] = await tx
      .select({
        id: contentItems.id,
        version: contentItems.version,
        body: contentItems.body,
      })
      .from(contentItems)
      .where(
        and(
          eq(contentItems.id, current.sourceItemId),
          eq(contentItems.ownerKey, ownerKey),
        ),
      )
      .for("update")
      .limit(1);
    if (
      !source ||
      source.version !== current.sourceVersion ||
      checksum(source.body) !== current.sourceChecksum.toLowerCase()
    )
      throw new NoteRelationInputError(
        "The source note changed. Reload before resolving.",
      );

    if (input.action === "restore") {
      const [receipt] = await tx
        .select()
        .from(noteRelationResolutions)
        .where(
          and(
            eq(noteRelationResolutions.ownerKey, ownerKey),
            eq(noteRelationResolutions.relationId, current.id),
            eq(noteRelationResolutions.resolvedVersion, current.version),
            eq(noteRelationResolutions.sourceItemId, current.sourceItemId),
            eq(noteRelationResolutions.sourceVersion, current.sourceVersion),
            eq(
              noteRelationResolutions.occurrenceLocator,
              current.occurrenceLocator,
            ),
            eq(noteRelationResolutions.rawTarget, current.rawTarget),
            eq(noteRelationResolutions.sourceChecksum, current.sourceChecksum),
          ),
        )
        .for("update")
        .limit(1);
      if (!receipt)
        throw new NoteRelationConflictError("Undo is no longer available.");
      const [updated] = await tx
        .update(noteRelations)
        .set({
          targetItemId: receipt.priorTargetItemId,
          targetStatus: receipt.priorTargetStatus as NoteRelationStatus,
          anchorStatus: receipt.priorAnchorStatus as NoteAnchorStatus,
          targetCandidateIds: receipt.priorTargetCandidateIds,
          updatedAt: new Date(),
          version: current.version + 1,
        })
        .where(
          and(
            eq(noteRelations.id, current.id),
            eq(noteRelations.ownerKey, ownerKey),
            eq(noteRelations.version, input.expectedVersion),
            eq(noteRelations.relationStatus, "active"),
          ),
        )
        .returning();
      if (!updated) throw new NoteRelationConflictError();
      await tx
        .delete(noteRelationResolutions)
        .where(
          and(
            eq(noteRelationResolutions.ownerKey, ownerKey),
            eq(noteRelationResolutions.relationId, current.id),
          ),
        );
      return updated;
    }

    const [target] = await tx
      .select()
      .from(contentItems)
      .where(
        and(
          eq(contentItems.id, input.targetItemId!),
          eq(contentItems.ownerKey, ownerKey),
          eq(contentItems.status, "active"),
        ),
      )
      .for("share")
      .limit(1);
    if (!target)
      throw new NoteRelationInputError(
        "Canonical target not found or is inactive.",
      );
    if (target.id === current.sourceItemId)
      throw new NoteRelationInputError("A note cannot target itself.");
    const candidates = current.targetCandidateIds ?? [];
    if (candidates.length && !candidates.includes(target.id))
      throw new NoteRelationInputError(
        "Choose one of the listed canonical candidates.",
      );
    const resolvedVersion = current.version + 1;
    await tx
      .delete(noteRelationResolutions)
      .where(
        and(
          eq(noteRelationResolutions.ownerKey, ownerKey),
          eq(noteRelationResolutions.relationId, current.id),
        ),
      );
    await tx.insert(noteRelationResolutions).values({
      ownerKey,
      relationId: current.id,
      resolvedVersion,
      sourceItemId: current.sourceItemId,
      sourceVersion: current.sourceVersion,
      sourceChecksum: current.sourceChecksum.toLowerCase(),
      occurrenceLocator: current.occurrenceLocator,
      rawTarget: current.rawTarget,
      priorTargetItemId: current.targetItemId,
      priorTargetStatus: current.targetStatus,
      priorAnchorStatus: current.anchorStatus,
      priorTargetCandidateIds: candidates,
    });
    const [updated] = await tx
      .update(noteRelations)
      .set({
        targetItemId: target.id,
        targetStatus: "resolved",
        anchorStatus: findNoteAnchor(target.body, current.rawFragment).status,
        targetCandidateIds: [],
        updatedAt: new Date(),
        version: resolvedVersion,
      })
      .where(
        and(
          eq(noteRelations.id, current.id),
          eq(noteRelations.ownerKey, ownerKey),
          eq(noteRelations.version, input.expectedVersion),
          eq(noteRelations.relationStatus, "active"),
        ),
      )
      .returning();
    if (!updated) throw new NoteRelationConflictError();
    return updated;
  });
}
