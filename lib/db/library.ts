import { eq, or, and, desc, sql } from "drizzle-orm";
import { getDb, newEntityId } from "./client";
import { contentItems, type ContentItem } from "./schema";
import { scratchTag, type LibraryContentKind } from "../library-kinds";
import {
  LIBRARY_NOTE_SUBTYPES,
  libraryNoteSubtype,
  libraryNoteSubtypes,
  tagsWithLibraryNoteSubtype,
  type LibraryNoteSubtype,
  type LibraryNoteSubtypes,
} from "../library-note";

export type ContentItemStatus = "active" | "archived";
export type ContentItemStatusFilter = ContentItemStatus | "all";

export type LibraryNoteItem = ContentItem & {
  /** Canonical Note projection; legacy `kind` remains unchanged. */
  noteSubtype: ReturnType<typeof libraryNoteSubtype>;
  noteSubtypes: ReturnType<typeof libraryNoteSubtypes>;
};

function projectLibraryNote(row: ContentItem): LibraryNoteItem {
  return {
    ...row,
    noteSubtype: libraryNoteSubtype(row.kind, row.tags),
    noteSubtypes: libraryNoteSubtypes(row.kind, row.tags),
  };
}

export type CreateContentInput = {
  text: string;
  context?: string;
  requestId: string;
  tags?: string[];
  noteSubtype?: LibraryNoteSubtype;
  noteSubtypes?: LibraryNoteSubtypes;
};

function titleFor(text: string) {
  const firstLine = text.split(/\r?\n/, 1)[0]?.trim() || "Saved capture";
  return firstLine.length > 120 ? `${firstLine.slice(0, 117)}…` : firstLine;
}

function urlFor(text: string) {
  const value = text.trim();
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) ? value : null;
  } catch {
    return null;
  }
}

export async function createContentItem(input: CreateContentInput) {
  const text = input.text;
  if (!text.trim()) throw new Error("Capture text is required");
  const { db } = getDb();
  const now = new Date();
  const originalUrl = urlFor(text);
  const tags =
    input.noteSubtypes || input.noteSubtype
      ? tagsWithLibraryNoteSubtype(
          input.tags ?? [],
          input.noteSubtypes ?? input.noteSubtype!,
        )
      : (input.tags ?? []);
  const row = {
    id: newEntityId("library", input.requestId),
    requestId: input.requestId,
    kind: originalUrl ? "Link" : "Note",
    title: titleFor(text),
    body: text,
    originalUrl,
    userComment: input.context ?? null,
    tags,
    status: "active",
    capturedAt: now,
    createdAt: now,
    updatedAt: now,
    version: 1,
  } as const;
  const [inserted] = await db
    .insert(contentItems)
    .values(row)
    .onConflictDoNothing({ target: contentItems.requestId })
    .returning();
  if (inserted) return { item: projectLibraryNote(inserted), created: true };
  const [previous] = await db
    .select()
    .from(contentItems)
    .where(eq(contentItems.requestId, input.requestId))
    .limit(1);
  if (
    !previous ||
    previous.kind !== row.kind ||
    (previous.originalBody ?? previous.body) !== text ||
    (previous.originalBody === null
      ? previous.userComment
      : previous.originalUserComment) !== row.userComment ||
    previous.status !== "active"
  )
    return null;
  return { item: projectLibraryNote(previous), created: false };
}

function literalPattern(term: string) {
  return "%" + term.replace(/[\\%_]/g, (character) => "\\" + character) + "%";
}

function matchesText(pattern: string) {
  return or(
    sql`${contentItems.title} ILIKE ${pattern} ESCAPE '\\'`,
    sql`${contentItems.body} ILIKE ${pattern} ESCAPE '\\'`,
    sql`${contentItems.userComment} ILIKE ${pattern} ESCAPE '\\'`,
    sql`${contentItems.originalUrl} ILIKE ${pattern} ESCAPE '\\'`,
    // A literal without the separator cannot match across two tags.
    pattern.includes("\u001f")
      ? sql`EXISTS (SELECT 1 FROM unnest(${contentItems.tags}) AS search_tag WHERE search_tag ILIKE ${pattern} ESCAPE '\\')`
      : sql`momentum_library_search_tags(${contentItems.tags}) ILIKE ${pattern} ESCAPE '\\'`,
  );
}

export type LibraryMatch = {
  query?: string;
  sort?: "relevance" | "recent";
  statusFilter?: ContentItemStatusFilter;
  kind?: LibraryContentKind;
  tag?: string;
  tags?: string[];
  tagMode?: "all" | "any";
  unresolved?: boolean;
  archiveMonth?: string;
  outstanding?: boolean;
  unfiled?: boolean;
  /** Match only items with no user-visible tags. */
  untagged?: boolean;
  /** Exclude the internal Scratch capture tag from this view. */
  excludeScratch?: boolean;
  subtype?: LibraryNoteSubtype | LibraryNoteSubtype[];
};

function matchesSubtype(subtype: LibraryNoteSubtype) {
  const tagged = sql`(${contentItems.tags} @> ARRAY[${"subtype:" + subtype}]::text[]
    OR ${contentItems.tags} @> ARRAY[${"type:" + subtype}]::text[]
    OR ${contentItems.tags} @> ARRAY[${subtype}]::text[])`;
  return subtype === "link"
    ? sql`(${contentItems.kind} = 'Link' OR ${tagged})`
    : tagged;
}

function matchesUserTag(tag: string) {
  return sql`EXISTS (
    SELECT 1 FROM unnest(${contentItems.tags}) AS normalized_tag(tag)
    WHERE lower(trim(normalized_tag.tag)) = ${tag}
  )`;
}

function libraryMatch(options: LibraryMatch) {
  const query = options.query?.trim() ?? "";
  const pattern = literalPattern(query);
  return {
    conditions: [
      eq(contentItems.ownerKey, "local"),
      options.excludeScratch
        ? sql`NOT EXISTS (
            SELECT 1 FROM unnest(${contentItems.tags}) AS scratch_tag(tag)
            WHERE lower(trim(scratch_tag.tag)) = ${scratchTag}
          )`
        : undefined,
      options.statusFilter && options.statusFilter !== "all"
        ? eq(contentItems.status, options.statusFilter)
        : undefined,
      query ? matchesText(pattern) : undefined,
      options.kind === "Note"
        ? sql`${contentItems.kind} IN ('Note', 'Link')`
        : options.kind
          ? eq(contentItems.kind, options.kind)
          : undefined,
      options.tags?.length
        ? options.tagMode === "any"
          ? sql`(${sql.join(options.tags.map(matchesUserTag), sql` OR `)})`
          : sql`(${sql.join(options.tags.map(matchesUserTag), sql` AND `)})`
        : options.tag
          ? matchesUserTag(options.tag)
          : undefined,
      options.unresolved
        ? sql`EXISTS (
            SELECT 1 FROM note_relations nr
            WHERE nr.owner_key='local' AND nr.source_item_id=${contentItems.id}
              AND nr.relation_status='active'
              AND nr.target_status IN ('unresolved','ambiguous')
          )`
        : undefined,
      options.archiveMonth
        ? sql`to_char(${contentItems.archivedAt}, 'YYYY-MM') = ${options.archiveMonth}`
        : undefined,
      options.outstanding
        ? sql`EXISTS (
            SELECT 1 FROM review_collection_members rcm
            WHERE rcm.owner_key='local' AND rcm.item_id=${contentItems.id}
              AND rcm.member_status='active' AND rcm.decision='pending'
          )`
        : undefined,
      options.unfiled
        ? sql`coalesce(array_length(${contentItems.tags}, 1), 0) = 0
            AND NOT EXISTS (
              SELECT 1 FROM project_library_items pli
              JOIN projects p ON p.id = pli.project_id
              WHERE pli.item_id=${contentItems.id} AND p.owner_key='local'
            )
            AND NOT EXISTS (
              SELECT 1 FROM review_collection_members rcm
              WHERE rcm.owner_key='local' AND rcm.item_id=${contentItems.id}
                AND rcm.member_status='active'
            )`
        : undefined,
      options.untagged
        ? sql`NOT EXISTS (
            SELECT 1 FROM unnest(${contentItems.tags}) AS visible_tag(tag)
            WHERE lower(trim(visible_tag.tag)) <> 'scratch'
              AND lower(trim(visible_tag.tag)) NOT LIKE 'subtype:%'
              AND lower(trim(visible_tag.tag)) NOT LIKE 'type:%'
          )`
        : undefined,
      ...(options.subtype
        ? (Array.isArray(options.subtype)
            ? options.subtype
            : [options.subtype]
          ).map(matchesSubtype)
        : []),
    ],
    rank: query
      ? sql<number>`CASE
          WHEN lower(${contentItems.title}) = lower(${query})
            OR coalesce(${contentItems.originalUrl}, '') = ${query} THEN 0
          WHEN ${contentItems.title} ILIKE ${pattern} ESCAPE '\\' THEN 1
          ELSE 2
        END`
      : sql<number>`0::integer`,
  };
}

export type LibraryCardPosition = { rank: number; updated: string; id: string };

export async function countLibraryCards(options: LibraryMatch) {
  const { db } = getDb();
  return db.$count(contentItems, and(...libraryMatch(options).conditions));
}

export async function countLibraryNoteSubtypes(options: LibraryMatch) {
  const { db } = getDb();
  const columns = Object.fromEntries(
    LIBRARY_NOTE_SUBTYPES.map((subtype) => [
      subtype,
      sql<number>`count(*) FILTER (WHERE ${matchesSubtype(subtype)})::int`.mapWith(
        Number,
      ),
    ]),
  );
  const [counts] = await db
    .select(columns)
    .from(contentItems)
    .where(and(...libraryMatch({ ...options, subtype: undefined }).conditions));
  return counts;
}

/**
 * Return user-facing tag facets for the current Library scope.
 *
 * The selected tag and untagged state are intentionally removed while building
 * the facet base so each count answers "what would I get if I selected this
 * tag?" while preserving every other active filter.
 */
export async function countLibraryTags(options: LibraryMatch) {
  const { db } = getDb();
  const facetOptions = {
    ...options,
    tag: undefined,
    tags: undefined,
    untagged: undefined,
  } satisfies LibraryMatch;
  const base = and(...libraryMatch(facetOptions).conditions);
  const [tagRows, untagged] = await Promise.all([
    db.execute<{ tag: string; count: number }>(sql`
      SELECT lower(trim(user_tag.tag)) AS tag,
             count(DISTINCT content_items.id)::int AS count
      FROM content_items
      CROSS JOIN LATERAL unnest(content_items.tags) AS user_tag(tag)
      WHERE ${base}
        AND lower(trim(user_tag.tag)) <> 'scratch'
        AND lower(trim(user_tag.tag)) NOT LIKE 'subtype:%'
        AND lower(trim(user_tag.tag)) NOT LIKE 'type:%'
      GROUP BY lower(trim(user_tag.tag))
      ORDER BY count(DISTINCT content_items.id) DESC,
               lower(trim(user_tag.tag)) ASC
    `),
    db.$count(
      contentItems,
      and(
        ...libraryMatch(facetOptions).conditions,
        sql`NOT EXISTS (
          SELECT 1 FROM unnest(${contentItems.tags}) AS visible_tag(tag)
          WHERE lower(trim(visible_tag.tag)) <> 'scratch'
            AND lower(trim(visible_tag.tag)) NOT LIKE 'subtype:%'
            AND lower(trim(visible_tag.tag)) NOT LIKE 'type:%'
        )`,
      ),
    ),
  ]);
  return {
    tagCounts: tagRows.map((row) => ({
      tag: String(row.tag),
      count: Number(row.count),
    })),
    untaggedCount: Number(untagged),
  };
}

export async function listLibraryCardRows(
  options: LibraryMatch,
  after?: LibraryCardPosition,
) {
  const { db } = getDb();
  const { conditions, rank } = libraryMatch(options);
  const ranked = Boolean(options.query && options.sort !== "recent");
  const cursorDate =
    options.statusFilter === "archived"
      ? sql`coalesce(${contentItems.archivedAt}, ${contentItems.updatedAt})`
      : contentItems.updatedAt;
  const older = after
    ? sql`(${cursorDate} < ${after.updated}::timestamptz OR
      (${cursorDate} = ${after.updated}::timestamptz AND ${contentItems.id} > ${after.id}::uuid))`
    : undefined;
  return db
    .select({
      id: contentItems.id,
      title: contentItems.title,
      kind: contentItems.kind,
      status: contentItems.status,
      tags: contentItems.tags,
      updatedAt: contentItems.updatedAt,
      archivedAt: contentItems.archivedAt,
      version: contentItems.version,
      updated: sql<string>`to_char(${cursorDate} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      rank,
      body: sql<string>`coalesce(${contentItems.userComment}, ${contentItems.body})`,
      searchBody: options.query ? contentItems.body : sql<string>`''`,
      source: sql<string | null>`left(${contentItems.originalUrl}, 512)`,
      reviewDecision: sql<string | null>`(
        SELECT m.decision FROM review_collection_members m
        WHERE m.owner_key='local' AND m.item_id=${contentItems.id}
          AND m.member_status='active'
        ORDER BY m.updated_at DESC, m.id DESC LIMIT 1
      )`,
      noteSubtype: sql<string>`CASE
        WHEN ${contentItems.kind} = 'Link' THEN 'link'
        WHEN ${contentItems.tags} @> ARRAY['subtype:resource']::text[] OR ${contentItems.tags} @> ARRAY['type:resource']::text[] OR ${contentItems.tags} @> ARRAY['resource']::text[] THEN 'resource'
        WHEN ${contentItems.tags} @> ARRAY['subtype:gallery']::text[] OR ${contentItems.tags} @> ARRAY['type:gallery']::text[] OR ${contentItems.tags} @> ARRAY['gallery']::text[] THEN 'gallery'
        WHEN ${contentItems.tags} @> ARRAY['subtype:tool']::text[] OR ${contentItems.tags} @> ARRAY['type:tool']::text[] OR ${contentItems.tags} @> ARRAY['tool']::text[] THEN 'tool'
        WHEN ${contentItems.tags} @> ARRAY['subtype:journal']::text[] OR ${contentItems.tags} @> ARRAY['type:journal']::text[] OR ${contentItems.tags} @> ARRAY['journal']::text[] THEN 'journal'
        WHEN ${contentItems.tags} @> ARRAY['subtype:memory']::text[] OR ${contentItems.tags} @> ARRAY['type:memory']::text[] OR ${contentItems.tags} @> ARRAY['memory']::text[] THEN 'memory'
        WHEN ${contentItems.tags} @> ARRAY['subtype:person']::text[] OR ${contentItems.tags} @> ARRAY['type:person']::text[] OR ${contentItems.tags} @> ARRAY['person']::text[] THEN 'person'
        WHEN ${contentItems.tags} @> ARRAY['subtype:runbook']::text[] OR ${contentItems.tags} @> ARRAY['type:runbook']::text[] OR ${contentItems.tags} @> ARRAY['runbook']::text[] THEN 'runbook'
        WHEN ${contentItems.tags} @> ARRAY['subtype:reference']::text[] OR ${contentItems.tags} @> ARRAY['type:reference']::text[] OR ${contentItems.tags} @> ARRAY['reference']::text[] THEN 'reference'
        WHEN ${contentItems.tags} @> ARRAY['subtype:link']::text[] OR ${contentItems.tags} @> ARRAY['type:link']::text[] OR ${contentItems.tags} @> ARRAY['link']::text[] THEN 'link'
        ELSE 'note'
      END`,
    })
    .from(contentItems)
    .where(
      and(
        eq(contentItems.ownerKey, "local"),
        ...conditions,
        after && ranked
          ? sql`(${rank} > ${after.rank} OR (${rank} = ${after.rank} AND ${older}))`
          : older,
      ),
    )
    .orderBy(...(ranked ? [rank] : []), desc(cursorDate), contentItems.id)
    .limit(26);
}

export async function listContentItems(
  query?: string,
  statusFilter: ContentItemStatusFilter = "active",
) {
  const { db } = getDb();
  const term = query?.trim();
  const rows = await db
    .select()
    .from(contentItems)
    .where(
      and(
        statusFilter === "all"
          ? undefined
          : eq(contentItems.status, statusFilter),
        term ? matchesText(literalPattern(term)) : undefined,
      ),
    )
    .orderBy(desc(contentItems.updatedAt));
  return rows.map(projectLibraryNote);
}

export function listScratchItems(
  options: { query?: string; offset?: number; limit?: number } = {},
) {
  const { db } = getDb();
  const { conditions } = libraryMatch({
    statusFilter: "active",
    tag: scratchTag,
    query: options.query,
    excludeScratch: false,
  });
  const limit = Math.min(Math.max(options.limit ?? 25, 1), 100);
  const offset = Math.max(options.offset ?? 0, 0);
  return db
    .select({
      id: contentItems.id,
      title: contentItems.title,
      context: contentItems.userComment,
      version: contentItems.version,
    })
    .from(contentItems)
    .where(and(eq(contentItems.ownerKey, "local"), ...conditions))
    .orderBy(desc(contentItems.capturedAt), contentItems.id)
    .limit(limit)
    .offset(offset);
}

export async function listScratchPage(
  options: {
    query?: string;
    limit?: number;
    sort?: "newest" | "oldest";
    after?: { capturedAt: string; id: string };
  } = {},
) {
  const { db } = getDb();
  const limit = Math.min(Math.max(options.limit ?? 25, 1), 100);
  const { conditions } = libraryMatch({
    statusFilter: "active",
    tag: scratchTag,
    query: options.query,
    excludeScratch: false,
  });
  const cursor = options.after
    ? options.sort === "oldest"
      ? sql`(${contentItems.capturedAt} > ${options.after.capturedAt}::timestamptz OR (${contentItems.capturedAt} = ${options.after.capturedAt}::timestamptz AND ${contentItems.id} > ${options.after.id}::uuid))`
      : sql`(${contentItems.capturedAt} < ${options.after.capturedAt}::timestamptz OR (${contentItems.capturedAt} = ${options.after.capturedAt}::timestamptz AND ${contentItems.id} < ${options.after.id}::uuid))`
    : undefined;
  const pageConditions = [...conditions, cursor];
  const rows = await db
    .select({
      id: contentItems.id,
      title: contentItems.title,
      context: contentItems.userComment,
      version: contentItems.version,
      capturedAt: contentItems.capturedAt,
    })
    .from(contentItems)
    .where(and(eq(contentItems.ownerKey, "local"), ...pageConditions))
    .orderBy(
      options.sort === "oldest"
        ? contentItems.capturedAt
        : desc(contentItems.capturedAt),
      options.sort === "oldest"
        ? contentItems.id
        : sql`${contentItems.id} DESC`,
    )
    .limit(limit + 1);
  const total = await db.$count(contentItems, and(...conditions));
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page,
    total,
    hasMore: rows.length > limit,
    nextCursor:
      rows.length > limit && last
        ? `${new Date(last.capturedAt).toISOString()}|${last.id}`
        : null,
  };
}

/** Search with database-side ranking and a small look-ahead for the cap flag. */
export async function searchContentItems(
  options: LibraryMatch & { limit?: number },
) {
  const { db } = getDb();
  const { conditions, rank } = libraryMatch(options);
  const order = options.query?.trim()
    ? ([rank, desc(contentItems.updatedAt), contentItems.id] as const)
    : ([desc(contentItems.updatedAt), contentItems.id] as const);
  const rows = await db
    .select()
    .from(contentItems)
    .where(and(...conditions))
    .orderBy(...order)
    .limit(options.limit ?? 11);
  return rows.map(projectLibraryNote);
}

export async function getContentItem(
  id: string,
  activeOnly: boolean | ContentItemStatusFilter = true,
) {
  const { db } = getDb();
  const statusFilter: ContentItemStatusFilter | undefined =
    activeOnly === true ? "active" : activeOnly === false ? "all" : activeOnly;
  const rows = await db
    .select()
    .from(contentItems)
    .where(
      and(
        eq(contentItems.id, id),
        statusFilter === "all" || !statusFilter
          ? undefined
          : eq(contentItems.status, statusFilter),
      ),
    )
    .limit(1);
  return rows[0] ? projectLibraryNote(rows[0]) : null;
}

export type UpdateContentItemInput = {
  version: number;
  title: string;
  body?: string;
  context: string | null;
  tags?: string[];
  reviewStage?: string | null;
  reviewPriority?: number | null;
  noteSubtype?: LibraryNoteSubtype;
  noteSubtypes?: LibraryNoteSubtypes;
};

export type MutationResult = {
  item: LibraryNoteItem;
  conflict: boolean;
  reason?: string;
};

export async function updateContentItem(
  id: string,
  input: UpdateContentItemInput,
): Promise<MutationResult | null> {
  const { db } = getDb();
  const current = await getContentItem(id, "all");
  if (!current) return null;
  if (current.status !== "active")
    return {
      item: current,
      conflict: true,
      reason: "Restore this item before editing it.",
    };
  if (current.version !== input.version)
    return {
      item: current,
      conflict: true,
      reason: "This library item changed. Review the current version.",
    };

  const now = new Date();
  const nextBody =
    current.kind === "Link" ? current.body : (input.body ?? current.body);
  const rows = await db
    .update(contentItems)
    .set({
      title: input.title,
      body: nextBody,
      userComment: input.context,
      ...(input.tags === undefined ? {} : { tags: input.tags }),
      ...(input.noteSubtypes || input.noteSubtype
        ? {
            tags: tagsWithLibraryNoteSubtype(
              input.tags ?? current.tags,
              input.noteSubtypes ?? input.noteSubtype!,
            ),
          }
        : {}),
      reviewStage: input.reviewStage,
      reviewPriority: input.reviewPriority,
      originalBody: sql`CASE WHEN ${contentItems.originalBody} IS NULL THEN ${contentItems.body} ELSE ${contentItems.originalBody} END`,
      originalUserComment: sql`CASE WHEN ${contentItems.originalBody} IS NULL THEN ${contentItems.userComment} ELSE ${contentItems.originalUserComment} END`,
      updatedAt: now,
      version: sql`${contentItems.version} + 1`,
    })
    .where(
      and(
        eq(contentItems.id, id),
        eq(contentItems.status, "active"),
        eq(contentItems.version, input.version),
      ),
    )
    .returning();
  if (rows[0]) return { item: projectLibraryNote(rows[0]), conflict: false };
  const latest = await getContentItem(id, "all");
  return latest
    ? {
        item: latest,
        conflict: true,
        reason: "This library item changed. Review the current version.",
      }
    : null;
}

export async function setContentItemStatus(
  id: string,
  version: number,
  status: ContentItemStatus,
): Promise<MutationResult | null> {
  const { db } = getDb();
  const current = await getContentItem(id, "all");
  if (!current) return null;
  if (current.kind === "Review") {
    const { setMovementReviewLibraryStatus } =
      await import("./movement-review");
    const result = await setMovementReviewLibraryStatus(id, version, status);
    return result
      ? { ...result, item: projectLibraryNote(result.item as ContentItem) }
      : null;
  }
  if (current.status === status && current.version === version)
    return { item: current, conflict: false };
  if (current.version !== version)
    return {
      item: current,
      conflict: true,
      reason: "This library item changed. Review the current version.",
    };

  const now = new Date();
  const rows = await db
    .update(contentItems)
    .set({
      status,
      archivedAt: status === "archived" ? now : null,
      updatedAt: now,
      version: sql`${contentItems.version} + 1`,
    })
    .where(
      and(
        eq(contentItems.id, id),
        eq(contentItems.status, current.status),
        eq(contentItems.version, version),
      ),
    )
    .returning();
  if (rows[0]) return { item: projectLibraryNote(rows[0]), conflict: false };
  const latest = await getContentItem(id, "all");
  return latest
    ? {
        item: latest,
        conflict: true,
        reason: "This library item changed. Review the current version.",
      }
    : null;
}

export async function archiveContentItem(id: string) {
  const { db } = getDb();
  const current = await getContentItem(id, "all");
  if (current?.kind === "Review") {
    const result = await setContentItemStatus(id, current.version, "archived");
    return result && !result.conflict ? result.item : null;
  }
  const now = new Date();
  const rows = await db
    .update(contentItems)
    .set({
      status: "archived",
      archivedAt: now,
      updatedAt: now,
      version: sql`${contentItems.version} + 1`,
    })
    .where(and(eq(contentItems.id, id), eq(contentItems.status, "active")))
    .returning();
  return rows[0]
    ? projectLibraryNote(rows[0])
    : await getContentItem(id, false);
}
