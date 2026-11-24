import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";

test(
  "older Movement reads retain unknown run metadata without surfacing its content",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 30_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const { createJiti } = await import("jiti");
    const previousUrl = process.env.DATABASE_URL;
    await withDisposableDatabase(
      "momentum_m17_forward_read",
      async (fixture) => {
        process.env.DATABASE_URL = fixture.url;
        const jiti = createJiti(fileURLToPath(import.meta.url), {
          interopDefault: false,
          alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
        });
        const { getDb } = await jiti.import("../lib/db/client.ts");
        try {
          const { getAssistantRequestHistory, getAssistantRunDetail } =
            await jiti.import("../lib/db/assistant.ts");
          const { getUnsupportedRunDetail } = await jiti.import(
            "../lib/db/unsupported-runs.ts",
          );
          const { GET } = await jiti.import("../app/api/runs/[id]/route.ts");
          const requestRun = (id) =>
            GET(new Request(`http://localhost/api/runs/${id}`), {
              params: Promise.resolve({ id }),
            });
          const { sql } = fixture;
          await sql`ALTER TABLE assistant_requests
            DROP CONSTRAINT assistant_requests_kind_check,
            DROP CONSTRAINT assistant_requests_destination_kind_check,
            DROP CONSTRAINT assistant_requests_movement_scope_check`;
          await sql`ALTER TABLE agent_runs DROP CONSTRAINT agent_runs_run_kind_check,
          DROP CONSTRAINT agent_runs_kind_target_check,
          DROP CONSTRAINT agent_runs_assistant_kind_fk,
          DROP CONSTRAINT agent_runs_assistant_adapter_check`;
          const [movement] =
            await sql`SELECT id FROM agents WHERE template_id='movement'`;
          const knownRequest = randomUUID();
          const futureRequest = randomUUID();
          const guideRun = randomUUID();
          const futureRun = randomUUID();
          const futureGuideLink = randomUUID();
          const mismatchedGuideRun = randomUUID();
          const privateFixture = "Future-only fixture body";
          const checksum = createHash("sha256")
            .update(privateFixture)
            .digest("hex");
          const futureScope = JSON.stringify({ goal: privateFixture });
          const fingerprint = "1".repeat(64);
          await sql`INSERT INTO assistant_requests (id,request_id,kind,question,fingerprint)
          VALUES (${knownRequest},${randomUUID()},'guide','Guide fixture',${fingerprint}),
            (${futureRequest},${randomUUID()},'future_fixture',${privateFixture},${fingerprint})`;
          await sql`INSERT INTO agent_runs
          (id,request_id,assistant_request_id,agent_id,run_kind,scenario,status,scope,error_message,created_at)
          VALUES
              (${guideRun},${randomUUID()},${knownRequest},${movement.id},'assistant_guide','draft','cancelled','{}',NULL,now()),
            (${futureRun},${randomUUID()},${futureRequest},${movement.id},'future_fixture','draft','cancelled',${futureScope}::text::jsonb,${privateFixture},now()),
            (${futureGuideLink},${randomUUID()},${knownRequest},${movement.id},'future_fixture','draft','cancelled',${futureScope}::text::jsonb,${privateFixture},now()+interval '1 second'),
            (${mismatchedGuideRun},${randomUUID()},${futureRequest},${movement.id},'assistant_guide','draft','cancelled',${futureScope}::text::jsonb,${privateFixture},now())`;
          await sql`INSERT INTO run_events (id,run_id,sequence,type,payload)
          VALUES (${randomUUID()},${futureRun},1,'future_fixture_event',${futureScope}::text::jsonb)`;
          await sql`INSERT INTO run_artifacts(id,run_id,body,checksum)
          VALUES (${randomUUID()},${futureRun},${privateFixture},${checksum})`;

          const history = await getAssistantRequestHistory();
          assert.deepEqual(
            history.map(({ id, runId }) => ({ id, runId })),
            [{ id: knownRequest, runId: guideRun }],
          );
          assert.equal(await getAssistantRunDetail(futureRun), null);
          assert.equal(await getAssistantRunDetail(mismatchedGuideRun), null);
          assert.equal(await getUnsupportedRunDetail(guideRun), null);
          assert.equal((await requestRun(mismatchedGuideRun)).status, 404);
          const response = await requestRun(futureRun);
          assert.equal(response.status, 200);
          assert.equal(response.headers.get("Cache-Control"), "no-store");
          const detail = await response.json();
          assert.equal(detail.run.id, futureRun);
          assert.equal(detail.unsupported, true);
          assert.equal(detail.workerAvailable, false);
          assert.deepEqual(detail.events, []);
          assert.equal(detail.artifact, null);
          assert.doesNotMatch(
            JSON.stringify(detail),
            new RegExp(privateFixture),
          );
          const [retained] =
            await sql`SELECT body,checksum FROM run_artifacts WHERE run_id=${futureRun}`;
          assert.deepEqual({ ...retained }, { body: privateFixture, checksum });
        } finally {
          await getDb().sql.end({ timeout: 5 });
          if (previousUrl === undefined) delete process.env.DATABASE_URL;
          else process.env.DATABASE_URL = previousUrl;
        }
      },
    );
  },
);
