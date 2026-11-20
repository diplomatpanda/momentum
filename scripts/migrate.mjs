import fs from "node:fs/promises";
import path from "node:path";
import postgres from "postgres";

const url = process.env.DATABASE_URL?.trim();
if (!url) throw new Error("DATABASE_URL is required to run migrations");
const sql = postgres(url, {
  max: 1,
  connect_timeout: 5,
  prepare: false,
  onnotice: () => {},
});
try {
  await sql`SELECT pg_advisory_lock(hashtext('momentum:migrations'))`;
  await sql`CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
  const directory = path.resolve(process.cwd(), "migrations");
  const files = (await fs.readdir(directory))
    .filter((file) => file.endsWith(".sql"))
    .sort();
  for (const file of files) {
    const id = file.replace(/\.sql$/, "");
    const applied =
      await sql`SELECT id FROM schema_migrations WHERE id = ${id}`;
    if (applied.length) continue;
    const source = await fs.readFile(path.join(directory, file), "utf8");
    await sql.begin(async (transaction) => {
      await transaction.unsafe(source);
      await transaction`INSERT INTO schema_migrations (id) VALUES (${id})`;
    });
    console.log(`Applied ${file}`);
  }
} finally {
  await sql`SELECT pg_advisory_unlock(hashtext('momentum:migrations'))`.catch(
    () => undefined,
  );
  await sql.end({ timeout: 5 });
}
