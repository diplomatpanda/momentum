import { sql } from "drizzle-orm";
import { getDb } from "../../lib/db/client";

export const runtime = "nodejs";

export async function GET() {
  try {
    const { db } = getDb();
    const migration = await db.execute(
      sql`SELECT 1 FROM schema_migrations WHERE id IN ('0001_content_items', '0002_content_item_originals', '0003_content_item_tags')`,
    );
    if (migration.length !== 3)
      throw new Error("Required migrations are not applied");
    await db.execute(
      sql`SELECT id, owner_key, body, original_url, user_comment, original_body, original_user_comment, tags, status, version FROM content_items LIMIT 0`,
    );
    return Response.json({ status: "ok" });
  } catch {
    return Response.json(
      { status: "unavailable", error: "Database unavailable" },
      { status: 503 },
    );
  }
}
