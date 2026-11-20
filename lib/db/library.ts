import { eq, or, and, desc, sql } from "drizzle-orm";
import { getDb } from "./client";
import { contentItems } from "./schema";

export type CreateContentInput = {
  text: string;
  context?: string;
  requestId: string;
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
    previous.body !== text ||
    previous.userComment !== row.userComment ||
    previous.status !== "active"
  )
    return null;
  return { item: previous, created: false };
}

export async function listContentItems(query?: string) {
  const { db } = getDb();
  const status = eq(contentItems.status, "active");
  const term = query?.trim();
  const escaped = term
    ?.replaceAll("\\", "\\\\")
    .replaceAll("%", "\\%")
    .replaceAll("_", "\\_");
  const pattern = escaped ? `%${escaped}%` : undefined;
  const search = pattern
    ? or(
        sql`${contentItems.title} ILIKE ${pattern} ESCAPE '\\'`,
        sql`${contentItems.body} ILIKE ${pattern} ESCAPE '\\'`,
        sql`${contentItems.userComment} ILIKE ${pattern} ESCAPE '\\'`,
        sql`${contentItems.originalUrl} ILIKE ${pattern} ESCAPE '\\'`,
      )
    : undefined;
  const where = and(status, search);
  return db
    .select()
    .from(contentItems)
    .where(where)
    .orderBy(desc(contentItems.updatedAt));
}

export async function getContentItem(id: string, activeOnly = true) {
  const { db } = getDb();
  const rows = await db
    .select()
    .from(contentItems)
    .where(
      and(
        eq(contentItems.id, id),
        activeOnly ? eq(contentItems.status, "active") : undefined,
      ),
    )
    .limit(1);
  return rows[0] ?? null;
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
