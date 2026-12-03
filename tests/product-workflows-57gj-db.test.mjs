import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createJiti } from "jiti";
import { withDisposableDatabase } from "./disposable-database.mjs";

const enabled = Boolean(process.env.TEST_DATABASE_URL);

test(
  "backup receipts and reviewed outcome history remain readable",
  { skip: !enabled, timeout: 90_000 },
  async () => {
    await withDisposableDatabase(
      "product_workflows_57gj",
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
          const requestId = randomUUID();
          await sql`
            INSERT INTO product_workflows
              (id, owner_key, workflow_kind, request_id, status, payload)
            VALUES
              (${randomUUID()}, 'local', 'outcomes', ${requestId}, 'recorded',
               ${sql.json({ useForAuto: true })})
          `;
          await sql`
            INSERT INTO verified_backup_receipts
              (id,request_id,backup_label,checksum_sha256,captured_at,included,
               verified,verifier,verified_at)
            VALUES
              (${randomUUID()},${randomUUID()},'Drill',${"a".repeat(64)},now(),
               ${sql.json({ content_item: 3, attachment: "private path" })},
               true,'momentum-bundle-verifier/1',now())
          `;
          assert.deepEqual((await workflows.verifiedBackups())[0].included, {
            content_item: 3,
          });
          const history = await workflows.listWorkflows("outcomes");
          assert.equal(history.length, 1);
          assert.equal(history[0].requestId, requestId);
          assert.equal(history[0].payload.useForAuto, true);
        } finally {
          const db = await jiti.import("../lib/db/client.ts");
          await db.getDb().sql.end({ timeout: 5 });
          if (previous === undefined) delete process.env.DATABASE_URL;
          else process.env.DATABASE_URL = previous;
        }
      },
    );
  },
);
