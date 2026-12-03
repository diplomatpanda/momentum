import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createJiti } from "jiti";
import { withDisposableDatabase } from "./disposable-database.mjs";

const canUseDatabase = Boolean(process.env.TEST_DATABASE_URL);
const root = fileURLToPath(new URL("../", import.meta.url));

async function importRoute(databaseUrl) {
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = databaseUrl;
  const jiti = createJiti(fileURLToPath(import.meta.url), {
    interopDefault: true,
    moduleCache: false,
    alias: {
      "@": root,
      "server-only": "next/dist/compiled/server-only/empty.js",
    },
  });
  const route = await jiti.import(
    "../app/api/product-workflows/[kind]/route.ts",
  );
  return {
    route,
    restore() {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    },
  };
}

function postRequest(url, body) {
  return new Request(url, {
    method: "POST",
    headers: {
      origin: "http://momentum.test",
      host: "momentum.test",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

test(
  "retired workflow APIs expose history and reject writes without mutation",
  { skip: !canUseDatabase, timeout: 120_000 },
  async () => {
    await withDisposableDatabase(
      "momentum_product_workflows",
      async ({ sql, url }) => {
        const imported = await importRoute(url);
        const { route } = imported;
        const kinds = [
          "weekly-closeout",
          "work-session",
          "handoff",
          "source-impact",
          "getting-started",
          "outcomes",
          "review-digest",
          "presentation",
        ];
        const seeded = new Map();
        try {
          for (const kind of kinds) {
            const requestId = randomUUID();
            seeded.set(kind, requestId);
            await sql`
              INSERT INTO product_workflows
                (id, owner_key, workflow_kind, request_id, status, payload)
              VALUES
                (${randomUUID()}, 'local', ${kind}, ${requestId}, 'recorded',
                 ${sql.json({ kind, historical: true })})
            `;
          }
          for (const kind of kinds) {
            const response = await route.GET(
              new Request(`http://momentum.test/api/product-workflows/${kind}`),
              { params: Promise.resolve({ kind }) },
            );
            assert.equal(response.status, 200, `${kind} GET`);
            const body = await response.json();
            assert.equal(body.workflows.length, 1, `${kind} history count`);
            assert.equal(body.workflows[0].requestId, seeded.get(kind));
            assert.equal(body.workflows[0].payload.historical, true);

            const responsePost = await route.POST(
              postRequest(
                `http://momentum.test/api/product-workflows/${kind}`,
                {
                  requestId: randomUUID(),
                  payload: { shouldNotPersist: true },
                  status: "draft",
                },
              ),
              { params: Promise.resolve({ kind }) },
            );
            assert.equal(responsePost.status, 410, `${kind} POST`);
            assert.match((await responsePost.json()).error, /retired/i);
          }
          const [{ count }] = await sql`
            SELECT count(*)::int AS count FROM product_workflows
          `;
          assert.equal(Number(count), kinds.length);
        } finally {
          imported.restore();
        }
      },
    );
  },
);
