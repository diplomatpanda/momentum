import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";
import { withDisposableDatabase } from "./disposable-database.mjs";

const enabled = Boolean(process.env.TEST_DATABASE_URL);

test(
  "historical review digest rows remain readable without a collection writer",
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
        const route = await jiti.import(
          "../app/api/product-workflows/[kind]/route.ts",
        );
        const requestId = randomUUID();
        try {
          await sql`
            INSERT INTO product_workflows
              (id, owner_key, workflow_kind, request_id, status, payload)
            VALUES
              (${randomUUID()}, 'local', 'review-digest', ${requestId},
               'collected', ${sql.json({ digestDueKey: "historical" })})
          `;
          const history = await workflows.listWorkflows("review-digest");
          assert.equal(history.length, 1);
          assert.equal(history[0].requestId, requestId);
          assert.equal(history[0].payload.digestDueKey, "historical");

          const response = await route.POST(
            new Request(
              "http://momentum.test/api/product-workflows/review-digest",
              {
                method: "POST",
                headers: {
                  origin: "http://momentum.test",
                  host: "momentum.test",
                  "content-type": "application/json",
                },
                body: JSON.stringify({
                  requestId: randomUUID(),
                  payload: { digestDueKey: "new" },
                  status: "collected",
                }),
              },
            ),
            { params: Promise.resolve({ kind: "review-digest" }) },
          );
          assert.equal(response.status, 410);
          assert.match((await response.json()).error, /retired/i);
          const [{ count }] = await sql`
            SELECT count(*)::int AS count FROM product_workflows
            WHERE workflow_kind='review-digest'
          `;
          assert.equal(Number(count), 1);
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
