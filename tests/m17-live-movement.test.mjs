import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";
import { withDisposableDatabase } from "./disposable-database.mjs";

function imports() {
  return createJiti(fileURLToPath(import.meta.url), {
    alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
  });
}

const headers = { host: "momentum.test", origin: "http://momentum.test" };
const post = (payload, override = {}) =>
  new Request("http://momentum.test/api/movement", {
    method: "POST",
    headers: { ...headers, ...override },
    body: JSON.stringify(payload),
  });

test("Movement HTTP denies cross-origin, oversized, or manipulated sends before touching storage", async () => {
  const { movementPost } = await imports().import(
    "../lib/db/movement-live-http.ts",
  );
  const guide = movementPost("guide", "preflight");
  const input = {
    requestId: randomUUID(),
    destination: "opencode",
    question: "What is recorded?",
    sources: [],
  };
  assert.equal(
    (await guide(post(input, { origin: "https://untrusted.test" }))).status,
    403,
  );
  assert.equal(
    (await guide(post(input, { "content-length": "13000" }))).status,
    413,
  );
  assert.equal(
    (await guide(post({ ...input, tools: ["write_file"] }))).status,
    400,
  );
  assert.equal(
    (await guide(post({ ...input, destination: "codex" }))).status,
    400,
  );
  assert.equal(
    (
      await guide(
        post({
          ...input,
          sources: [
            { kind: "library", id: randomUUID(), body: "Injected content" },
          ],
        }),
      )
    ).status,
    400,
  );
  assert.equal(
    (await movementPost("coordinator", "preflight")(post(input))).status,
    400,
  );
});

test(
  "reviewed Movement admission uses one durable queue and retains source and revision history",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    await withDisposableDatabase("momentum_m17_live", async ({ sql, url }) => {
      const previousUrl = process.env.DATABASE_URL;
      const previousFlag = process.env.MOMENTUM_ENABLE_MOVEMENT_LIVE;
      process.env.DATABASE_URL = url;
      process.env.MOMENTUM_ENABLE_MOVEMENT_LIVE = "1";
      const jiti = imports();
      const { getDb } = await jiti.import("../lib/db/client.ts");
      const { GET: ready } = await jiti.import("../app/ready/route.ts");
      const { movementPost } = await jiti.import(
        "../lib/db/movement-live-http.ts",
      );
      const { readLiveMovementInput } = await jiti.import(
        "../lib/movement-live-input.ts",
      );
      const { getLiveMovementDetail, commandLiveMovement, submitLiveMovement } =
        await jiti.import("../lib/db/movement-live.ts");
      const { getWorkflowPrompt, updateWorkflowPrompt } = await jiti.import(
        "../lib/db/prompts.ts",
      );
      const { OPENCODE_GO_HARNESS, OPENCODE_GO_MODEL } =
        await jiti.import("../lib/harness.ts");
      const contextId = randomUUID();
      const privateId = randomUUID();
      const model = OPENCODE_GO_MODEL;
      const context = "Water the synthetic seedlings on Tuesday.";
      const contentMarker = "unselected synthetic note";
      try {
        assert.equal((await ready()).status, 200);
        await sql`ALTER TABLE run_events DISABLE TRIGGER m17_coordinator_acceptance_event_guard`;
        try {
          assert.equal((await ready()).status, 503);
        } finally {
          await sql`ALTER TABLE run_events ENABLE TRIGGER m17_coordinator_acceptance_event_guard`;
        }
        await sql`INSERT INTO worker_heartbeat(id,checked_at,status,harnesses)
        VALUES(1,now(),'idle',${sql.json([{ ...OPENCODE_GO_HARNESS, available: true, version: "fixture.1", model }])})`;
        await sql`INSERT INTO content_items(id,request_id,kind,title,body,captured_at,created_at,updated_at)
        VALUES(${contextId},${randomUUID()},'Note','Approved source',${context},now(),now(),now()),
        (${privateId},${randomUUID()},'Note','Other source',${contentMarker},now(),now(),now())`;
        const guidePrompt = await getWorkflowPrompt("movement-guide");
        const editedGuide = await updateWorkflowPrompt({
          key: "movement-guide",
          body: "Edited Guide answer for {{question}}.\n\n{{context}}",
          version: guidePrompt.version,
        });
        const briefingPrompt = await getWorkflowPrompt("movement-briefing");
        const editedBriefing = await updateWorkflowPrompt({
          key: "movement-briefing",
          body: "Edited briefing for {{question}}.\n\n{{context}}",
          version: briefingPrompt.version,
        });
        async function preview(mode, input) {
          const response = await movementPost(mode, "preflight")(post(input));
          const body = await response.json();
          assert.equal(response.status, 200, JSON.stringify(body));
          return body.preflight;
        }
        async function submit(mode, input, fingerprint, status) {
          const response = await movementPost(
            mode,
            "submit",
          )(post({ ...input, preflightFingerprint: fingerprint }));
          const body = await response.json();
          assert.equal(response.status, status, JSON.stringify(body));
          return body;
        }
        const make = (extra = {}) => ({
          requestId: randomUUID(),
          destination: "opencode",
          question: "Summarize my selected sample note.",
          sources: [{ kind: "library", id: contextId }],
          ...extra,
        });
        for (const mode of ["guide", "briefing", "coordinator"]) {
          const input = make(
            mode === "coordinator" ? { target: { kind: "standalone" } } : {},
          );
          const checked = await preview(mode, input);
          assert.equal(checked.destination.available, true);
          assert.equal(checked.destination.external, true);
          assert.equal(checked.sources[0].body, context);
          assert.equal(checked.sources.length, 1);
          assert.equal(JSON.stringify(checked).includes(contentMarker), false);
          const [runs] =
            await sql`SELECT count(*)::int AS count FROM agent_runs WHERE scope->>'goal'=${input.question}`;
          const created = await submit(mode, input, checked.fingerprint, 201);
          const [stored] =
            await sql`SELECT ar.destination,r.adapter_id,r.status,
          r.scope,r.model,r.run_kind
          FROM agent_runs r JOIN assistant_requests ar ON ar.id=r.assistant_request_id
          WHERE r.id=${created.run.id}`;
          assert.equal(stored.destination, "opencode");
          assert.equal(stored.adapter_id, "opencode-go");
          assert.equal(stored.status, "queued");
          assert.equal(stored.model, model);
          assert.deepEqual(stored.scope.items, []);
          assert.equal(
            stored.scope.workflowPrompt.key,
            mode === "guide"
              ? "movement-guide"
              : mode === "briefing"
                ? "movement-briefing"
                : "movement-coordinator",
          );
          if (mode === "guide") {
            assert.equal(stored.scope.workflowPrompt.body, editedGuide.body);
            assert.equal(
              stored.scope.workflowPrompt.version,
              editedGuide.version,
            );
          }
          if (mode === "briefing") {
            assert.equal(stored.scope.workflowPrompt.body, editedBriefing.body);
            assert.equal(
              stored.scope.workflowPrompt.version,
              editedBriefing.version,
            );
          }
          assert.deepEqual(
            stored.scope.guideSources.map(({ id }) => id),
            [contextId],
          );
          const kinds = {
            guide: "assistant_guide_live",
            briefing: "assistant_briefing",
            coordinator: "assistant_coordinator",
          };
          assert.equal(stored.run_kind, kinds[mode]);
          const replay = await submit(mode, input, checked.fingerprint, 200);
          assert.deepEqual(replay, { ...created, created: false });
          await submit(
            mode,
            { ...input, question: "A changed request." },
            checked.fingerprint,
            409,
          );
          const [current] =
            await sql`SELECT count(*)::int AS count FROM agent_runs WHERE scope->>'goal'=${input.question}`;
          assert.equal(current.count, runs.count + 1);
          if (mode !== "briefing") continue;

          const artifact = "Fixture briefing [source 1].";
          const checksum = createHash("sha256").update(artifact).digest("hex");
          await sql`INSERT INTO run_artifacts(id,run_id,body,checksum) VALUES
          (${randomUUID()},${created.run.id},${artifact},${checksum})`;
          await sql`UPDATE agent_runs SET status='completed',review_state='pending'
          WHERE id=${created.run.id}`;
          await commandLiveMovement(created.run.id, {
            action: "accept",
            requestId: randomUUID(),
            version: 1,
          });
          assert.equal(
            (await getLiveMovementDetail(created.run.id)).stale,
            false,
          );
          await sql`UPDATE content_items SET version=version+1 WHERE id=${contextId}`;
          const stale = await getLiveMovementDetail(created.run.id);
          assert.equal(stale.stale, true);
          assert.equal(stale.artifact.body, artifact);
          const revision = make({
            previousRunId: created.run.id,
            revisionNote: "Include only the latest date.",
          });
          const revisionPreview = await preview("briefing", revision);
          const revised = await submit(
            "briefing",
            revision,
            revisionPreview.fingerprint,
            201,
          );
          const revisedDetail = await getLiveMovementDetail(revised.run.id);
          assert.equal(revisedDetail.run.previousRunId, created.run.id);
          const [revisedScope] =
            await sql`SELECT scope FROM agent_runs WHERE id=${revised.run.id}`;
          assert.equal(
            revisedScope.scope.workflowPrompt.body,
            editedBriefing.body,
          );
        }
        const staleInput = make();
        const old = await preview("guide", staleInput);
        await sql`UPDATE content_items SET version=version+1 WHERE id=${contextId}`;
        await submit("guide", staleInput, old.fingerprint, 409);
        const disabled = make();
        process.env.MOMENTUM_ENABLE_MOVEMENT_LIVE = "0";
        const disabledPreview = await preview("guide", disabled);
        assert.equal(disabledPreview.destination.available, false);
        await submit("guide", disabled, disabledPreview.fingerprint, 409);
        process.env.MOMENTUM_ENABLE_MOVEMENT_LIVE = "1";
        const finalInput = make();
        const checked = await preview("guide", finalInput);
        const [first, second] = await Promise.all(
          [0, 1].map(() =>
            submitLiveMovement(
              "guide",
              readLiveMovementInput("guide", {
                ...finalInput,
                preflightFingerprint: checked.fingerprint,
              }),
            ),
          ),
        );
        assert.equal(first.run.id, second.run.id);
        assert.equal(Number(first.created) + Number(second.created), 1);
      } finally {
        await getDb().sql.end();
        if (previousUrl === undefined) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = previousUrl;
        if (previousFlag === undefined)
          delete process.env.MOMENTUM_ENABLE_MOVEMENT_LIVE;
        else process.env.MOMENTUM_ENABLE_MOVEMENT_LIVE = previousFlag;
      }
    });
  },
);
