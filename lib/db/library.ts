import { eq, or, and, desc, sql } from "drizzle-orm";
import { getDb } from "./client";
import { contentItems, type ContentItem } from "./schema";

export type ContentItemStatus = "active" | "archived";
export type ContentItemStatusFilter = ContentItemStatus | "all";

export type CreateContentInput = {
  text: string;
  context?: string;
  requestId: string;
};

export type CreateCanonicalNoteInput = {
  id: string;
  requestId: string;
  title: string;
  body: string;
  originalBody?: string;
  userComment?: string | null;
  originalUserComment?: string | null;
};

type TransactionSql = ReturnType<typeof getDb>["sql"];

function mapContentItemRow(row: Record<string, unknown>): ContentItem {
  const raw = (snake: string, camel: string) =>
    row[snake] !== undefined ? row[snake] : row[camel];
  return {
    ...row,
    ownerKey: raw("owner_key", "ownerKey"),
    requestId: raw("request_id", "requestId"),
    originalUrl: raw("original_url", "originalUrl"),
    userComment: raw("user_comment", "userComment"),
    originalBody: raw("original_body", "originalBody"),
    originalUserComment: raw("original_user_comment", "originalUserComment"),
    capturedAt: raw("captured_at", "capturedAt"),
    archivedAt: raw("archived_at", "archivedAt"),
    createdAt: raw("created_at", "createdAt"),
    updatedAt: raw("updated_at", "updatedAt"),
  } as ContentItem;
}

/**
 * Insert or replay a deterministic synthetic-import Note inside a caller's
 * transaction. This is intentionally Note-only; live capture keeps using
 * createContentItem and its random idempotency record.
 */
export async function createCanonicalNoteInTransaction(
  tx: TransactionSql,
  input: CreateCanonicalNoteInput,
) {
  if (!input.id || !input.requestId || !input.title.trim())
    throw new Error("Canonical Note identity and title are required.");
  if (!input.body) throw new Error("Canonical Note body is required.");
  const now = new Date().toISOString();
  const inserted = await tx`
    INSERT INTO content_items
      (id, owner_key, request_id, kind, title, body, original_body,
       original_url, user_comment, original_user_comment, status,
       captured_at, created_at, updated_at, version)
    VALUES
      (${input.id}, 'local', ${input.requestId}, 'Note', ${input.title},
       ${input.body}, ${input.originalBody ?? input.body}, NULL,
       ${input.userComment ?? null}, ${input.originalUserComment ?? input.userComment ?? null},
       'active', ${now}, ${now}, ${now}, 1)
    ON CONFLICT (request_id) DO NOTHING
    RETURNING *
  `;
  if (inserted[0])
    return { item: mapContentItemRow(inserted[0]), created: true };
  const existing = await tx`
    SELECT * FROM content_items
    WHERE owner_key='local' AND request_id=${input.requestId}
    FOR UPDATE
  `;
  const row = existing[0]
    ? mapContentItemRow(existing[0] as Record<string, unknown>)
    : undefined;
  if (
    !row ||
    row.id !== input.id ||
    row.kind !== "Note" ||
    row.title !== input.title ||
    row.body !== input.body ||
    (row.originalBody ?? row.body) !== (input.originalBody ?? input.body) ||
    row.userComment !== (input.userComment ?? null) ||
    row.status !== "active"
  )
    throw new Error("Canonical Note request already binds different content.");
  return { item: row, created: false };
}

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
  const row = {
    id: crypto.randomUUID(),
    requestId: input.requestId,
    kind: originalUrl ? "Link" : "Note",
    title: titleFor(text),
    body: text,
    originalUrl,
    userComment: input.context ?? null,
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
  if (inserted) return { item: inserted, created: true };
  const [previous] = await db
    .select()
    .from(contentItems)
    .where(eq(contentItems.requestId, input.requestId))
    .limit(1);
  if (
    !previous ||
    (previous.originalBody ?? previous.body) !== text ||
    (previous.originalBody === null
      ? previous.userComment
      : previous.originalUserComment) !== row.userComment ||
    previous.status !== "active"
  )
    return null;
  return { item: previous, created: false };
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

export async function listContentItems(
  query?: string,
  statusFilter: ContentItemStatusFilter = "active",
) {
  const { db } = getDb();
  const term = query?.trim();
  return db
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
}

/** Search with database-side ranking and a small look-ahead for the cap flag. */
export async function searchContentItems(options: {
  query?: string;
  statusFilter?: ContentItemStatusFilter;
  kind?: "Note" | "Link";
  tag?: string;
  limit?: number;
}) {
  const { db } = getDb();
  const query = options.query?.trim() ?? "";
  const pattern = literalPattern(query);
  const status =
    options.statusFilter === "all" || !options.statusFilter
      ? undefined
      : eq(contentItems.status, options.statusFilter);
  const rank = query
    ? sql<number>`CASE
        WHEN lower(${contentItems.title}) = lower(${query})
          OR coalesce(${contentItems.originalUrl}, '') = ${query} THEN 0
        WHEN ${contentItems.title} ILIKE ${pattern} ESCAPE '\\' THEN 1
        ELSE 2
      END`
    : sql<number>`0`;
  const order = query
    ? ([rank, desc(contentItems.updatedAt), contentItems.id] as const)
    : ([desc(contentItems.updatedAt), contentItems.id] as const);
  const rows = await db
    .select()
    .from(contentItems)
    .where(
      and(
        status,
        query ? matchesText(pattern) : undefined,
        options.kind ? eq(contentItems.kind, options.kind) : undefined,
        options.tag
          ? sql`${contentItems.tags} @> ARRAY[${options.tag}]::text[]`
          : undefined,
      ),
    )
    .orderBy(...order)
    .limit(options.limit ?? 11);
  return rows;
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
  return rows[0] ?? null;
}

export type UpdateContentItemInput = {
  version: number;
  title: string;
  body?: string;
  context: string | null;
  tags?: string[];
};

export type MutationResult = {
  item: ContentItem;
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
  if (rows[0]) return { item: rows[0], conflict: false };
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
  if (rows[0]) return { item: rows[0], conflict: false };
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
  return rows[0] ?? (await getContentItem(id, false));
}
