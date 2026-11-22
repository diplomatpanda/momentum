import assert from "node:assert/strict";
import { test } from "node:test";
import postgres from "postgres";
import { withDisposableDatabase } from "./disposable-database.mjs";

test(
  "disposable database is dropped when the test action fails",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const admin = postgres(process.env.TEST_DATABASE_URL, {
      max: 1,
      onnotice: () => {},
    });
    let name;
    try {
      await assert.rejects(
        withDisposableDatabase("momentum_cleanup_failure", async (database) => {
          name = database.name;
          await database.sql`SELECT 1`;
          throw new Error("intentional fixture failure");
        }),
        /intentional fixture failure/,
      );
      const rows = await admin`
        SELECT datname FROM pg_database WHERE datname = ${name}
      `;
      assert.equal(rows.length, 0);
    } finally {
      await admin.end({ timeout: 5 });
    }
  },
);
