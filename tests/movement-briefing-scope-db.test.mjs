import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";
import { withDisposableDatabase } from "./disposable-database.mjs";

const enabled = Boolean(process.env.TEST_DATABASE_URL);

test(
  "briefing source picker compares against the latest accepted briefing scope",
  { skip: !enabled, timeout: 120_000 },
  async () => {
    await withDisposableDatabase(
      "movement_briefing_scope",
      async ({ sql, url }) => {
        const previousDatabaseUrl = process.env.DATABASE_URL;
        const previousLiveFlag = process.env.MOMENTUM_ENABLE_MOVEMENT_LIVE;
        process.env.DATABASE_URL = url;
        process.env.MOMENTUM_ENABLE_MOVEMENT_LIVE = "1";
        const jiti = createJiti(fileURLToPath(import.meta.url), {
          alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
        });
        const { OPENCODE_GO_HARNESS, OPENCODE_GO_MODEL } =
          await jiti.import("../lib/harness.ts");
        const { movementPost } = await jiti.import(
          "../lib/db/movement-live-http.ts",
        );
        const { commandLiveMovement } = await jiti.import(
          "../lib/db/movement-live.ts",
        );
        const { listMovementSources } = await jiti.import(
          "../lib/db/movement-sources.ts",
        );
        const firstSource = randomUUID();
        const secondSource = randomUUID();
        const now = new Date("2026-01-01T00:00:00Z");
        const post = (payload) =>
          new Request("http://momentum.test/api/movement", {
            method: "POST",
            headers: {
              host: "momentum.test",
              origin: "http://momentum.test",
              "content-type": "application/json",
            },
            body: JSON.stringify(payload),
          });
        try {
          await sql`
          INSERT INTO worker_heartbeat(id,checked_at,status,harnesses)
          VALUES (1,now(),'idle',${sql.json([
            {
              ...OPENCODE_GO_HARNESS,
              available: true,
              version: "fixture.1",
              model: OPENCODE_GO_MODEL,
            },
          ])})
        `;
          await sql`
          INSERT INTO content_items
            (id,owner_key,request_id,kind,title,body,status,captured_at,created_at,updated_at,version)
          VALUES
            (${firstSource},'local',${randomUUID()},'Note','First source','First body','active',${now},${now},${now},1),
            (${secondSource},'local',${randomUUID()},'Note','Second source','Second body','active',${now},${now},${now},1)
        `;
          const input = {
            requestId: randomUUID(),
            destination: "opencode",
            question: "Summarize the selected sample note.",
            sources: [{ kind: "library", id: firstSource }],
          };
          const preflightResponse = await movementPost(
            "briefing",
            "preflight",
          )(post(input));
          const preflight = await preflightResponse.json();
          assert.equal(
            preflightResponse.status,
            200,
            JSON.stringify(preflight),
          );
          const submitResponse = await movementPost(
            "briefing",
            "submit",
          )(
            post({
              ...input,
              preflightFingerprint: preflight.preflight.fingerprint,
            }),
          );
          const submitted = await submitResponse.json();
          assert.equal(submitResponse.status, 201, JSON.stringify(submitted));
          const artifact = "Fixture briefing [source 1].";
          await sql`
          INSERT INTO run_artifacts(id,run_id,body,checksum)
          VALUES (${randomUUID()},${submitted.run.id},${artifact},${createHash("sha256").update(artifact).digest("hex")})
        `;
          await sql`
          UPDATE agent_runs SET status='completed',review_state='pending'
          WHERE id=${submitted.run.id}
        `;
          await commandLiveMovement(submitted.run.id, {
            action: "accept",
            requestId: randomUUID(),
            version: 1,
          });
          await sql`UPDATE content_items SET version=2 WHERE id=${firstSource}`;
          const [picker] = await sql.begin(async (tx) => [
            await listMovementSources(tx, "briefing"),
          ]);
          assert.equal(picker.briefingScope.available, true);
          assert.deepEqual(picker.briefingScope.changedSourceKeys, [
            `library:${firstSource}`,
          ]);
          assert.equal(
            picker.briefingScope.changedSourceKeys.includes(
              `library:${secondSource}`,
            ),
            false,
          );
        } finally {
          const { getDb } = await jiti.import("../lib/db/client.ts");
          await getDb().sql.end({ timeout: 5 });
          if (previousDatabaseUrl === undefined)
            delete process.env.DATABASE_URL;
          else process.env.DATABASE_URL = previousDatabaseUrl;
          if (previousLiveFlag === undefined)
            delete process.env.MOMENTUM_ENABLE_MOVEMENT_LIVE;
          else process.env.MOMENTUM_ENABLE_MOVEMENT_LIVE = previousLiveFlag;
        }
      },
    );
  },
);
