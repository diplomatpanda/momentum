import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";
import { withDisposableDatabase } from "./disposable-database.mjs";

const enabled = Boolean(process.env.TEST_DATABASE_URL);

test(
  "review digest collection is durable and idempotent per due time",
  { skip: !enabled, timeout: 90_000 },
  async () => {
    await withDisposableDatabase(
      "product_workflows_57h",
      async ({ sql, url }) => {
        const previous = process.env.DATABASE_URL;
        process.env.DATABASE_URL = url;
        const jiti = createJiti(fileURLToPath(import.meta.url), {
          interopDefault: true,
          moduleCache: false,
          alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
        });
        const workflows = await jiti.import("../lib/db/product-workflows.ts");
        try {
          const before = await workflows.digestData();
          assert.deepEqual([...before.decisions], []);
          const dueKey = "2026-11-30T08:00";
          const schedule = { enabled: true, time: "08:00" };
          const first = await workflows.collectDigest({
            requestId: randomUUID(),
            dueKey,
            schedule,
          });
          assert.equal(first.collected, true);
          assert.equal(first.workflow.status, "collected");
          assert.equal(first.workflow.payload.digestDueKey, dueKey);
          assert.deepEqual(
            first.workflow.payload.digestCollection.suggestions,
            [],
          );
          assert.deepEqual(
            first.workflow.payload.digestCollection.followUps,
            [],
          );
          assert.deepEqual(
            first.workflow.payload.digestCollection.decisions,
            [],
          );

          const second = await workflows.collectDigest({
            requestId: randomUUID(),
            dueKey,
            schedule,
          });
          assert.equal(second.collected, false);
          assert.equal(second.workflow.id, first.workflow.id);
          assert.equal(
            (
              await sql`SELECT count(*)::int AS count FROM product_workflows
            WHERE workflow_kind='review-digest'`
            )[0].count,
            1,
          );
        } finally {
          const client = await jiti.import("../lib/db/client.ts");
          await client.getDb().sql.end({ timeout: 5 });
          if (previous === undefined) delete process.env.DATABASE_URL;
          else process.env.DATABASE_URL = previous;
        }
      },
    );
  },
);
