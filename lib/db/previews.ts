import { getDb } from "./client";

export type LibraryPreview = {
  itemId: string;
  sourceUrl: string;
  finalUrl: string | null;
  title: string | null;
  excerpt: string | null;
  status: "pending" | "ready" | "failed";
  contentSha256: string | null;
  fetchedAt: Date | null;
  errorCode: string | null;
  updatedAt: Date;
};

function mapPreview(row: Record<string, unknown>): LibraryPreview {
  return {
    itemId: String(row.item_id),
    sourceUrl: String(row.source_url),
    finalUrl: row.final_url ? String(row.final_url) : null,
    title: row.title ? String(row.title) : null,
    excerpt: row.excerpt ? String(row.excerpt) : null,
    status: String(row.status) as LibraryPreview["status"],
    contentSha256: row.content_sha256 ? String(row.content_sha256) : null,
    fetchedAt: row.fetched_at ? new Date(String(row.fetched_at)) : null,
    errorCode: row.error_code ? String(row.error_code) : null,
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at
        : new Date(String(row.updated_at)),
  };
}

export async function getLibraryPreview(itemId: string) {
  const { sql } = getDb();
  const rows =
    await sql`SELECT item_id, source_url, final_url, title, excerpt, status,
    content_sha256, fetched_at, error_code, updated_at
    FROM library_item_previews WHERE item_id = ${itemId} LIMIT 1`;
  return rows[0] ? mapPreview(rows[0]) : null;
}

export async function beginLibraryPreview(
  itemId: string,
  sourceUrl: string,
  requestId: string,
) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const [item] = await tx`SELECT id FROM content_items
      WHERE id=${itemId} AND status='active' AND original_url=${sourceUrl} FOR UPDATE`;
    if (!item) return false;
    await tx`INSERT INTO library_item_previews(item_id, request_id, source_url, status)
      VALUES(${itemId},${requestId},${sourceUrl},'pending')
      ON CONFLICT (item_id) DO UPDATE SET request_id=EXCLUDED.request_id,
        status='pending',error_code=NULL,updated_at=now()`;
    return true;
  });
}

export async function saveLibraryPreview(
  itemId: string,
  sourceUrl: string,
  requestId: string,
  result:
    | {
        ok: true;
        finalUrl: string;
        title: string | null;
        excerpt: string | null;
        contentSha256: string;
      }
    | { ok: false; code: string },
) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const [item] = await tx`SELECT id FROM content_items
      WHERE id=${itemId} AND status='active' AND original_url=${sourceUrl} FOR UPDATE`;
    if (!item) return null;
    const [row] = result.ok
      ? await tx`UPDATE library_item_previews SET final_url=${result.finalUrl},
          title=${result.title},excerpt=${result.excerpt},status='ready',
          content_sha256=${result.contentSha256},fetched_at=now(),error_code=NULL,updated_at=now()
          WHERE item_id=${itemId} AND request_id=${requestId} RETURNING *`
      : await tx`UPDATE library_item_previews SET status='failed',
          error_code=${result.code},updated_at=now()
          WHERE item_id=${itemId} AND request_id=${requestId} RETURNING *`;
    return row ? mapPreview(row) : null;
  });
}

export async function removeLibraryPreview(itemId: string) {
  const { sql } = getDb();
  await sql`DELETE FROM library_item_previews WHERE item_id=${itemId}`;
}
