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

function request(url, body) {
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

async function post(route, kind, body) {
  return route.POST(
    request(`http://momentum.test/api/product-workflows/${kind}`, body),
    {
      params: Promise.resolve({ kind }),
    },
  );
}

async function get(route, kind) {
  return route.GET(
    new Request(`http://momentum.test/api/product-workflows/${kind}`),
    {
      params: Promise.resolve({ kind }),
    },
  );
}

test(
  "57a-f routes read seeded data and retry without duplicate workflow events",
  { skip: !canUseDatabase, timeout: 120_000 },
  async () => {
    await withDisposableDatabase(
      "momentum_product_workflows",
      async ({ sql, url }) => {
        const imported = await importRoute(url);
        const { route } = imported;
        const sourceId = randomUUID();
        const sourceRequestId = randomUUID();
        const projectId = randomUUID();
        const projectRequestId = randomUUID();
        const captureRequestId = randomUUID();
        const workflowRequestId = randomUUID();
        const weekStart = new Date().toISOString().slice(0, 10);
        try {
          await sql`
          INSERT INTO content_items
            (id,request_id,kind,title,body,original_url,user_comment,status,captured_at,created_at,updated_at,version)
          VALUES
            (${sourceId},${sourceRequestId},'Link','Seeded source','Seeded source notes','https://example.test/source','Why this source matters','active',now(),now(),now(),1)
        `;
          await sql`
          INSERT INTO projects
            (id,request_id,name,description,state,last_decision,next_action,created_at,updated_at,version)
          VALUES
            (${projectId},${projectRequestId},'Seeded project','Seeded goal','active','','Use the source',now(),now(),1)
        `;
          await sql`
          INSERT INTO project_library_items (project_id,item_id,created_at)
          VALUES (${projectId},${sourceId},now())
        `;

          for (const kind of [
            "weekly-closeout",
            "work-session",
            "handoff",
            "source-impact",
            "getting-started",
            "outcomes",
          ]) {
            const response = await get(route, kind);
            assert.equal(response.status, 200, `${kind} GET`);
          }

          const payloads = [
            [
              "weekly-closeout",
              { weekStart, decisions: {} },
              "reviewed",
              randomUUID(),
            ],
            [
              "work-session",
              {
                minutes: 25,
                taskIds: [],
                startedAt: null,
                stoppedAt: new Date().toISOString(),
              },
              "stopped",
              randomUUID(),
            ],
            [
              "handoff",
              { projectId, pendingDecisions: "", sources: [], packet: "" },
              "reviewed",
              randomUUID(),
            ],
            [
              "source-impact",
              { sourceId, decisions: {} },
              "reviewed",
              randomUUID(),
            ],
            [
              "outcomes",
              { useForAuto: false, reason: "local test" },
              "reviewed",
              randomUUID(),
            ],
          ];
          for (const [kind, payload, status, requestId] of payloads) {
            const body = { requestId, payload, status };
            const response = await post(route, kind, body);
            assert.ok(
              response.status === 200 || response.status === 201,
              `${kind} POST`,
            );
            const before = await sql`
            SELECT count(*)::int AS count FROM product_activity_events
            WHERE event_kind=${kind + ".updated"}
          `;
            const retry = await post(route, kind, body);
            assert.equal(retry.status, 200, `${kind} retry`);
            const after = await sql`
            SELECT count(*)::int AS count FROM product_activity_events
            WHERE event_kind=${kind + ".updated"}
          `;
            assert.equal(
              Number(after[0].count),
              Number(before[0].count),
              `${kind} retry event count`,
            );
            const workflows = await sql`
            SELECT count(*)::int AS count FROM product_workflows WHERE request_id=${requestId}
          `;
            assert.equal(
              Number(workflows[0].count),
              1,
              `${kind} retry row count`,
            );
          }

          const step1 = await post(route, "getting-started", {
            requestId: workflowRequestId,
            payload: {
              thought: "Seeded guide thought",
              captureRequestId,
              step: 1,
            },
            status: "in_progress",
          });
          assert.equal(step1.status, 201);
          const step2 = await post(route, "getting-started", {
            requestId: workflowRequestId,
            payload: {
              thought: "Seeded guide thought",
              captureRequestId,
              step: 2,
            },
            status: "in_progress",
          });
          assert.equal(step2.status, 200);
          const step2Body = await step2.json();
          const sourceFromGuide = step2Body.workflow.payload.sourceId;
          assert.ok(sourceFromGuide);
          const step3 = await post(route, "getting-started", {
            requestId: workflowRequestId,
            payload: {
              thought: "Seeded guide thought",
              captureRequestId,
              step: 3,
              sourceId: sourceFromGuide,
            },
            status: "complete",
          });
          assert.equal(step3.status, 200);
          const step3Body = await step3.json();
          assert.ok(step3Body.workflow.payload.taskId);

          const activityBefore = await sql`
          SELECT count(*)::int AS count FROM product_activity_events
          WHERE event_kind='getting-started.updated'
        `;
          const retry = await post(route, "getting-started", {
            requestId: workflowRequestId,
            payload: step3Body.workflow.payload,
            status: "complete",
          });
          assert.equal(retry.status, 200);
          const activityAfter = await sql`
          SELECT count(*)::int AS count FROM product_activity_events
          WHERE event_kind='getting-started.updated'
        `;
          assert.equal(
            Number(activityAfter[0].count),
            Number(activityBefore[0].count),
          );
          const workflowRows = await sql`
          SELECT count(*)::int AS count, max(version)::int AS version
          FROM product_workflows WHERE request_id=${workflowRequestId}
        `;
          assert.equal(Number(workflowRows[0].count), 1);
          assert.equal(Number(workflowRows[0].version), 3);
          const weeklyRows = await sql`
          SELECT count(*)::int AS count FROM weekly_quest_memberships
          WHERE owner_key='local' AND quest_id=${step3Body.workflow.payload.taskId}
        `;
          assert.equal(Number(weeklyRows[0].count), 1);
        } finally {
          imported.restore();
        }
      },
    );
  },
);
