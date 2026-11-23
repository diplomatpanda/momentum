import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { withDisposableDatabase } from "./disposable-database.mjs";

const heldMigration = fileURLToPath(
  new URL("../migrations/held/0028_recurrence.sql", import.meta.url),
);

/**
 * Apply the held recurrence schema only inside an explicitly disposable
 * database and record the marker consumed by the route 503 gate.
 */
export async function applyHeldRecurrenceFixture(
  sql,
  { runtimeMarker = true } = {},
) {
  const source = await fs.readFile(heldMigration, "utf8");
  await sql.begin(async (transaction) => {
    await transaction.unsafe(source);
    await transaction`
      INSERT INTO schema_migrations (id)
      VALUES ('0028_recurrence')
      ON CONFLICT (id) DO NOTHING
    `;
    if (runtimeMarker) {
      await transaction.unsafe(`
        CREATE TABLE IF NOT EXISTS momentum_held_runtime_markers (
          feature TEXT PRIMARY KEY,
          marked_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `);
      await transaction`
        INSERT INTO momentum_held_runtime_markers (feature)
        VALUES ('m13-recurrence-v1')
        ON CONFLICT (feature) DO NOTHING
      `;
    }
  });
}

export async function withRecurrenceDatabase(prefix, action, options = {}) {
  const { runtimeMarker, ...databaseOptions } = options;
  return withDisposableDatabase(
    prefix,
    async (database) => {
      await applyHeldRecurrenceFixture(database.sql, { runtimeMarker });
      return action(database);
    },
    databaseOptions,
  );
}
