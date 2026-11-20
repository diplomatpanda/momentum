import { sql } from "drizzle-orm";
import { getDb } from "../../lib/db/client";

export const runtime = "nodejs";

export async function GET() {
  try {
    const { db } = getDb();
    const migration = await db.execute(
      sql`SELECT 1 FROM schema_migrations WHERE id = '0001_content_items'`,
    );
    if (!migration.length)
      throw new Error("Required migrations are not applied");
    await db.execute(
      sql`SELECT id, owner_key, body, original_url, user_comment, status, version FROM content_items LIMIT 0`,
    );
    return Response.json({ status: "ok" });
  } catch {
    return Response.json(
      { status: "unavailable", error: "Database unavailable" },
      { status: 503 },
    );
  }
}
