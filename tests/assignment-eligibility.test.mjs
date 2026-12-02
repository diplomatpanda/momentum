import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";
import { withDisposableDatabase } from "./disposable-database.mjs";
import { canonicalJson } from "../scripts/m20-canonical-json.mjs";
import { HarnessRegistry } from "../worker-dist/worker/adapters/registry.js";
import { MockAdapter } from "../worker-dist/worker/adapters/mock.js";
import { createWorker } from "../worker-dist/worker/engine.js";

const canUseDatabase = Boolean(process.env.TEST_DATABASE_URL);

test(
  "Generalist admission binds the hosted runner and keeps legacy follow-ups linked",
  { skip: !canUseDatabase, timeout: 90_000 },
  () =>
    withDisposableDatabase("momentum_generalist", async ({ sql, url }) => {
      const loaded = await importDal(url);
      try {
        const { OPENCODE_GO_MODEL, OPENCODE_GO_HARNESS } = loaded.harness;
        const native = {
          id: "generalist",
          model: OPENCODE_GO_MODEL,
          version: "1.19.3",
          fingerprint: "a".repeat(64),
        };
        const report = async (generalist) => {
          const harnesses = [
            {
              ...OPENCODE_GO_HARNESS,
              available: true,
              model: native.model,
              version: native.version,
              generalist,
            },
          ];
          await sql`INSERT INTO worker_heartbeat(id,checked_at,harnesses)
            VALUES (1,now(),${sql.json(harnesses)})
            ON CONFLICT (id) DO UPDATE SET checked_at=now(), harnesses=EXCLUDED.harnesses`;
        };
        await report(native);
        const [source] =
          await sql`INSERT INTO content_items(id,request_id,kind,title,body,status,created_at,updated_at,captured_at)
          VALUES (${randomUUID()},${randomUUID()},'Note','Source',${"x".repeat(4_000) + "excluded suffix"},'active',now(),now(),now())
          RETURNING id,version`;
        const [task] =
          await sql`INSERT INTO quests(id,request_id,title,notes,status,source_item_id,created_at,updated_at)
          VALUES (${randomUUID()},${randomUUID()},'Prepare a draft','Reviewed notes','ready',${source.id},now(),now())
          RETURNING id,version`;
        const [scout] =
          await sql`SELECT id FROM agents WHERE template_id='scout'`;
        const [previous] =
          await sql`INSERT INTO agent_runs(id,quest_id,agent_id,request_id,scenario,scope,status)
          VALUES (${randomUUID()},${task.id},${scout.id},${randomUUID()},'draft','{}'::jsonb,'cancelled')
          RETURNING id,version`;
        const input = {
          selection: "generalist",
          requestId: randomUUID(),
          questVersion: task.version,
          goal: "Prepare a draft",
        };
        const {
          readGeneralistPreflightRequest,
          readRunCommand,
          readGeneralistAssignment,
        } = await loaded.runInput();
        assert.throws(
          () => readGeneralistAssignment({ ...input, harnessId: "mock" }),
          { status: 400 },
        );
        assert.throws(
          () =>
            readGeneralistAssignment({
              ...input,
              items: [],
            }),
          { status: 409 },
        );
        assert.throws(
          () => readGeneralistAssignment({ ...input, selection: "auto" }),
          { status: 409 },
        );
        const [legacyTask] =
          await sql`INSERT INTO quests(id,request_id,title,status,created_at,updated_at)
          VALUES (${randomUUID()},${randomUUID()},'Legacy request','ready',now(),now()) RETURNING id,version`;
        const manual = readGeneralistAssignment({
          ...input,
          requestId: randomUUID(),
          questVersion: legacyTask.version,
          includeQuestNotes: false,
          context: { quest: false, project: false },
          items: [],
          preflightFingerprint: "f".repeat(64),
        });
        await assert.rejects(
          loaded.runs.assignSimulation(legacyTask.id, manual),
          { status: 409, message: /Reload Momentum/ },
        );
        const archivedRequest = { ...manual };
        delete archivedRequest.legacyGeneralistContext;
        const requestFingerprint = createHash("sha256")
          .update("momentum:quest-run-request:v1\0")
          .update(
            canonicalJson({
              action: "assign",
              questId: legacyTask.id,
              assignment: archivedRequest,
            }),
          )
          .digest("hex");
        const admittedId = randomUUID();
        await sql`INSERT INTO agent_runs(id,quest_id,agent_id,request_id,scenario,scope,status,adapter_id)
          VALUES(${admittedId},${legacyTask.id},${manual.agentId},${manual.requestId},'draft','{}'::jsonb,'cancelled','opencode-go')`;
        await sql`INSERT INTO run_events(id,run_id,sequence,type,payload)
          VALUES(${randomUUID()},${admittedId},1,'queued',${sql.json({ requestFingerprint })})`;
        await report(undefined);
        assert.deepEqual(
          await loaded.runs.assignSimulation(legacyTask.id, manual),
          { run: { id: admittedId }, created: false },
        );
        await report(native);
        const retry = {
          action: "retry",
          runId: previous.id,
          version: previous.version,
        };
        const review = () =>
          loaded.runs.getRunPreflight(
            task.id,
            readGeneralistPreflightRequest({ ...input, ...retry }),
          );
        const first = await review();
        assert.deepEqual(first.scope.generalist, native);
        assert.equal(first.scope.questNotes, "Reviewed notes");
        assert.deepEqual(first.scope.capabilityIds, [
          "read_library",
          "write_draft",
        ]);
        assert.deepEqual(first.scope.items, [
          { ...source, title: "Source", body: "x".repeat(4_000) },
        ]);
        assert.equal(first.scope.workflowPrompt.source, "owner");
        assert.equal(first.scope.crewAssets, undefined);
        const confirm = (preflightFingerprint) =>
          loaded.runs.commandSimulation(
            previous.id,
            readRunCommand(
              {
                action: "retry",
                requestId: input.requestId,
                version: previous.version,
                assignment: { ...input, preflightFingerprint },
              },
              true,
            ),
          );
        const revised = { ...native, fingerprint: "b".repeat(64) };
        await report(revised);
        await assert.rejects(confirm(first.fingerprint), { status: 409 });
        await report(undefined);
        await assert.rejects(review(), { status: 409 });
        await report(revised);
        const current = await review();
        const run = await confirm(current.fingerprint);
        assert.deepEqual(await confirm(current.fingerprint), run);
        const [saved] =
          await sql`SELECT scope,previous_run_id,model FROM agent_runs WHERE id=${run.id}`;
        assert.equal(saved.previous_run_id, previous.id);
        assert.equal(saved.model, native.model);
        assert.deepEqual(saved.scope.generalist, revised);
        assert.equal(
          saved.scope.acceptedPreflight.fingerprint,
          current.fingerprint,
        );
      } finally {
        loaded.restore();
      }
    }),
);

test(
  "readiness requires the Generalist migration and accepts the fully migrated workspace",
  { skip: !canUseDatabase, timeout: 90_000 },
  () =>
    withDisposableDatabase("momentum_crew_ready", async ({ sql, url }) => {
      const loaded = await importDal(url);
      try {
        const { GET } = await loaded.readiness();
        assert.equal((await GET()).status, 200);
        await sql`DELETE FROM schema_migrations WHERE id='0074_generalist_run_identity'`;
        assert.equal((await GET()).status, 503);
      } finally {
        loaded.restore();
      }
    }),
);

test(
  "Generalist automatically orders linked Library context and caps it at five",
  { skip: !canUseDatabase, timeout: 90_000 },
  () =>
    withDisposableDatabase("generalist_context_order", async ({ sql, url }) => {
      const loaded = await importDal(url);
      const priorDraftSetting =
        process.env.MOMENTUM_ENABLE_PRIOR_DRAFT_REVISION;
      try {
        const { OPENCODE_GO_MODEL, OPENCODE_GO_HARNESS } = loaded.harness;
        const generalist = {
          id: "generalist",
          model: OPENCODE_GO_MODEL,
          version: "1.19.3",
          fingerprint: "a".repeat(64),
        };
        await sql`INSERT INTO worker_heartbeat(id,checked_at,harnesses)
          VALUES (1,now()+interval '30 seconds',${sql.json([
            {
              ...OPENCODE_GO_HARNESS,
              available: true,
              model: generalist.model,
              version: generalist.version,
              generalist,
            },
          ])})
          ON CONFLICT (id) DO UPDATE SET checked_at=EXCLUDED.checked_at,harnesses=EXCLUDED.harnesses`;
        const [project] = await sql`INSERT INTO projects
          (id,request_id,name,description,state,created_at,updated_at)
          VALUES (${randomUUID()},${randomUUID()},'Context project','Description','active',now(),now())
          RETURNING id`;
        const [group] = await sql`INSERT INTO quest_groups
          (id,request_id,project_id,title,notes,created_at,updated_at)
          VALUES (${randomUUID()},${randomUUID()},${project.id},'Context quest','Notes',now(),now())
          RETURNING id`;
        const items = [];
        for (const title of [
          "Direct source",
          "Task link",
          "Project A",
          "Project B",
          "Project C",
          "Project D",
          "Project E",
        ]) {
          const [item] = await sql`INSERT INTO content_items
            (id,request_id,kind,title,body,status,created_at,updated_at,captured_at)
            VALUES (${randomUUID()},${randomUUID()},'Note',${title},${title},'active',now(),now(),now())
            RETURNING id,version`;
          items.push(item);
        }
        const [task] = await sql`INSERT INTO quests
          (id,request_id,quest_group_id,title,notes,status,source_item_id,created_at,updated_at)
          VALUES (${randomUUID()},${randomUUID()},${group.id},'Context task','Task notes','ready',${items[0].id},now(),now())
          RETURNING id,version`;
        await sql`INSERT INTO quest_library_items(quest_id,item_id)
          VALUES (${task.id},${items[1].id}),(${task.id},${items[2].id})`;
        await sql`INSERT INTO project_library_items(project_id,item_id)
          VALUES (${project.id},${items[2].id}),(${project.id},${items[3].id}),(${project.id},${items[4].id}),(${project.id},${items[5].id}),(${project.id},${items[6].id})`;
        await sql`UPDATE quests SET notes=${"界".repeat(12_000)} WHERE id=${task.id}`;
        await sql`UPDATE quest_groups SET notes=${"界".repeat(12_000)} WHERE id=${group.id}`;
        await sql`UPDATE projects SET description=${"界".repeat(12_000)} WHERE id=${project.id}`;
        const { readGeneralistAssignment } = await loaded.runInput();
        const assignment = readGeneralistAssignment({
          selection: "generalist",
          requestId: randomUUID(),
          questVersion: task.version,
          goal: "Use the linked context",
        });
        const preflight = await loaded.runs.getRunPreflight(task.id, {
          assignment,
          action: { action: "assign" },
        });
        assert.deepEqual(
          preflight.scope.items.map(({ title }) => title),
          ["Direct source", "Project A", "Task link", "Project B", "Project C"],
        );
        assert.ok(
          preflight.contextNotices?.some((notice) => notice.includes("five")),
        );
        assert.ok(
          preflight.contextNotices?.filter((notice) =>
            notice.includes("shortened"),
          ).length >= 3,
        );
        assert.ok(preflight.limits.estimatedBytes <= preflight.limits.maxBytes);
        assert.deepEqual(
          preflight.scope.assignmentContext.project.id,
          project.id,
        );
        await sql`UPDATE content_items SET body='Changed source',version=version+1
          WHERE id=${items[0].id}`;
        await assert.rejects(
          loaded.runs.assignSimulation(task.id, {
            ...assignment,
            preflightFingerprint: preflight.fingerprint,
          }),
          (error) => error.status === 409,
        );

        const current = await loaded.runs.getRunPreflight(task.id, {
          assignment,
          action: { action: "assign" },
        });
        await sql`UPDATE quests SET status='review' WHERE id=${task.id}`;
        const priorId = randomUUID();
        await sql`INSERT INTO agent_runs(id,quest_id,agent_id,request_id,scenario,scope,status,review_state)
          VALUES(${priorId},${task.id},${assignment.agentId},${randomUUID()},'draft',
            ${sql.json(current.scope)},'completed','pending')`;
        process.env.MOMENTUM_ENABLE_PRIOR_DRAFT_REVISION = "1";
        const action = {
          action: "revise",
          runId: priorId,
          version: 1,
          note: "Clarify the outcome.",
        };
        const revision = () =>
          loaded.runs.getRunPreflight(task.id, { assignment, action });
        assert.match(
          (await revision()).contextNotices.join(" "),
          /previous draft is unavailable/i,
        );
        const previousBody = "Draft ending. ".repeat(400);
        const checksum = createHash("sha256")
          .update(previousBody)
          .digest("hex");
        await sql`INSERT INTO run_artifacts(id,run_id,body,checksum)
          VALUES(${randomUUID()},${priorId},${previousBody},${checksum})`;
        const reviewed = await revision();
        const prior = reviewed.scope.priorArtifact;
        assert.equal(prior.checksum, checksum);
        assert.ok(prior.end > 0 && prior.end <= 4_000);
        assert.equal(prior.body, previousBody.slice(0, prior.end));
        await sql`UPDATE content_items SET body='Revised again',version=version+1
          WHERE id=${items[0].id}`;
        const omittedDraft = await revision();
        assert.equal(omittedDraft.scope.priorArtifact, undefined);
        assert.match(omittedDraft.contextNotices.join(" "), /sources changed/);
        assert.notEqual(omittedDraft.fingerprint, reviewed.fingerprint);
      } finally {
        if (priorDraftSetting === undefined)
          delete process.env.MOMENTUM_ENABLE_PRIOR_DRAFT_REVISION;
        else
          process.env.MOMENTUM_ENABLE_PRIOR_DRAFT_REVISION = priorDraftSetting;
        loaded.restore();
      }
    }),
);

test(
  "assignment context follows the current parents and freezes at confirmation",
  { skip: !canUseDatabase, timeout: 90_000 },
  () =>
    withDisposableDatabase("momentum_crew_context", async ({ sql, url }) => {
      const loaded = await importDal(url);
      try {
        const [agent] =
          await sql`UPDATE agents SET enabled=true,default_harness_id='mock'
          WHERE template_id='scout' RETURNING id,version`;
        await sql`INSERT INTO agent_grants(agent_id,capability_id,enabled)
          VALUES (${agent.id},'write_draft',true)
          ON CONFLICT (agent_id,capability_id) DO UPDATE SET enabled=true`;
        await sql`INSERT INTO worker_heartbeat(id,checked_at,harnesses)
          VALUES (1,now()+interval '30 seconds','[]'::jsonb)`;
        const [project] =
          await sql`INSERT INTO projects(id,request_id,name,description,state,created_at,updated_at)
          VALUES (${randomUUID()},${randomUUID()},'Project context','Original project notes','active',now(),now())
          RETURNING id`;
        const [quest] =
          await sql`INSERT INTO quest_groups(id,request_id,project_id,title,notes,created_at,updated_at)
          VALUES (${randomUUID()},${randomUUID()},${project.id},'Quest context','Parent quest notes',now(),now())
          RETURNING id`;
        const [task] =
          await sql`INSERT INTO quests(id,request_id,quest_group_id,title,notes,status,created_at,updated_at)
          VALUES (${randomUUID()},${randomUUID()},${quest.id},'Task context','Task notes','ready',now(),now())
          RETURNING id,version`;
        const input = {
          requestId: randomUUID(),
          questVersion: task.version,
          agentId: agent.id,
          agentVersion: agent.version,
          harnessId: "mock",
          goal: "Review this task",
          includeQuestNotes: true,
          items: [],
          capabilityIds: ["write_draft"],
          scenario: "draft",
          context: { quest: true, project: true },
        };
        const preview = (assignment = input) =>
          loaded.runs.getRunPreflight(task.id, {
            assignment,
            action: { action: "assign" },
          });
        const first = await preview();
        assert.equal(first.scope.questNotes, "Task notes");
        assert.equal(
          first.scope.assignmentContext.quest.notes,
          "Parent quest notes",
        );
        assert.equal(first.scope.assignmentContext.project.id, project.id);
        assert.equal(
          first.scope.assignmentContext.project.description,
          "Original project notes",
        );
        const trimmed = await preview({
          ...input,
          includeQuestNotes: false,
          context: { quest: false, project: true },
        });
        assert.equal(trimmed.scope.questNotes, null);
        assert.equal(trimmed.scope.assignmentContext.quest, undefined);
        await sql`UPDATE projects SET description='Updated notes', version=version+1 WHERE id=${project.id}`;
        const confirm = (preflightFingerprint) =>
          loaded.runs.assignSimulation(task.id, {
            ...input,
            preflightFingerprint,
          });
        await assert.rejects(
          confirm(first.fingerprint),
          (error) => error.status === 409,
        );
        const current = await preview();
        const { run } = await confirm(current.fingerprint);
        await sql`UPDATE projects SET description='Edited after queuing', version=version+1 WHERE id=${project.id}`;
        const [queued] =
          await sql`SELECT scope FROM agent_runs WHERE id=${run.id}`;
        assert.deepEqual(
          queued.scope.assignmentContext,
          current.scope.assignmentContext,
        );
        assert.equal(
          queued.scope.assignmentContext.project.description,
          "Updated notes",
        );
      } finally {
        loaded.restore();
      }
    }),
);

test(
  "Auto ranks eligible specialists without adding match context to the run",
  { skip: !canUseDatabase, timeout: 90_000 },
  () =>
    withDisposableDatabase("momentum_auto_assignment", async ({ sql, url }) => {
      const loaded = await importDal(url);
      try {
        const { prepareRunPreflight, assignSimulation } = loaded.runs;
        const live = { ...loaded.harness.OPENCODE_HARNESS, available: true };
        await sql`UPDATE agents SET enabled=true, default_harness_id='mock'
          WHERE template_id IN ('scout', 'muse', 'patch')`;
        await sql`INSERT INTO agent_grants(agent_id, capability_id, enabled)
          SELECT id, 'write_draft', true FROM agents WHERE template_id IN ('scout', 'muse')
          ON CONFLICT (agent_id, capability_id) DO UPDATE SET enabled=true`;
        const crew =
          await sql`SELECT id,template_id FROM agents WHERE template_id IN ('scout', 'muse')`;
        const scout = crew.find(
          ({ template_id }) => template_id === "scout",
        ).id;
        const muse = crew.find(({ template_id }) => template_id === "muse").id;
        await sql`INSERT INTO worker_heartbeat(id, checked_at, harnesses)
          VALUES (1, now() + interval '30 seconds', '[]'::jsonb)`;
        const [quest] =
          await sql`INSERT INTO quests(id, request_id, title, status, created_at, updated_at)
          VALUES (${randomUUID()}, ${randomUUID()}, 'Next item', 'ready', now(), now())
          RETURNING id,version`;
        const input = {
          selection: "auto",
          requestId: randomUUID(),
          questVersion: quest.version,
          goal: "Next item",
          executionMode: "simulated",
        };
        const prepare = (changes) =>
          prepareRunPreflight(quest.id, { ...input, ...changes });
        // Ties follow the stable name and ID sort, and matching a missing grant has no effect.
        assert.equal((await prepare()).assignment.agentId, muse);
        assert.equal(
          (await prepare({ goal: "Implement a technical fix" })).assignment
            .agentId,
          muse,
        );
        assert.equal(
          (await prepare({ goal: "Compare sources" })).assignment.agentId,
          scout,
        );
        const itemId = randomUUID();
        await sql`INSERT INTO content_items(id, request_id, kind, title, body, tags, captured_at, created_at, updated_at)
          VALUES (${itemId}, ${randomUUID()}, 'Note', 'Reference', 'Fixture body', ARRAY['research'], now(), now(), now())`;
        await sql`UPDATE quests SET source_item_id=${itemId} WHERE id=${quest.id}`;
        assert.equal((await prepare()).assignment.agentId, scout);
        assert.equal(
          (await prepare({ goal: "Edit the draft" })).assignment.agentId,
          muse,
        );

        await sql`UPDATE agents SET default_harness_id=${live.id}, version=version+1 WHERE id=${muse}`;
        assert.equal(
          (await prepare({ goal: "Edit the draft" })).assignment.agentId,
          scout,
        );
        await sql`UPDATE worker_heartbeat SET harnesses=${sql.json([live])} WHERE id=1`;
        await assert.rejects(prepare(), /Available runners changed/);

        const { assignment, preflight } = await prepare({
          goal: "Compare sources",
          executionMode: "live",
        });
        assert.equal(assignment.agentId, muse);
        assert.equal(assignment.harnessId, live.id);
        assert.equal(assignment.includeQuestNotes, false);
        assert.deepEqual(assignment.capabilityIds, ["write_draft"]);
        assert.deepEqual(preflight.scope.items, []);
        assert.equal(preflight.scope.questNotes, null);
        await sql`UPDATE agent_grants SET enabled=false WHERE agent_id IN (${muse}, ${scout}) AND capability_id='write_draft'`;
        await assert.rejects(
          prepare({ executionMode: "live" }),
          /No available companion/,
        );
        const payload = {
          ...assignment,
          preflightFingerprint: preflight.fingerprint,
        };
        await assert.rejects(
          assignSimulation(quest.id, payload),
          (error) => error.status === 409,
        );
        await sql`UPDATE agent_grants SET enabled=true WHERE agent_id=${muse} AND capability_id='write_draft'`;
        const first = await assignSimulation(quest.id, payload);
        assert.equal(first.created, true);
        assert.deepEqual(await assignSimulation(quest.id, payload), {
          run: first.run,
          created: false,
        });
      } finally {
        loaded.restore();
      }
    }),
);

test(
  "optional product suggestions bind the selected workflow prompt through mock admission",
  { skip: !canUseDatabase, timeout: 90_000 },
  () =>
    withDisposableDatabase(
      "momentum_product_suggestion",
      async ({ sql, url }) => {
        const loaded = await importDal(url);
        try {
          const { prepareRunPreflight, assignSimulation } = loaded.runs;
          const [agent] = await sql`
            UPDATE agents
            SET enabled=true, default_harness_id='mock'
            WHERE template_id='scout'
            RETURNING id,version
          `;
          await sql`INSERT INTO agent_grants(agent_id, capability_id, enabled)
            VALUES (${agent.id}, 'write_draft', true)
            ON CONFLICT (agent_id, capability_id) DO UPDATE SET enabled=true`;
          await sql`INSERT INTO worker_heartbeat(id, checked_at, harnesses)
            VALUES (1, now() + interval '30 seconds', '[]'::jsonb)
            ON CONFLICT (id) DO UPDATE SET checked_at=EXCLUDED.checked_at,
              harnesses=EXCLUDED.harnesses`;
          const [quest] = await sql`
            INSERT INTO quests(id, request_id, title, notes, status, created_at, updated_at)
            VALUES (${randomUUID()}, ${randomUUID()}, 'Closeout fixture',
              'Owner-approved notes only.', 'ready', now(), now())
            RETURNING id,version
          `;
          const input = {
            selection: "auto",
            requestId: randomUUID(),
            questVersion: quest.version,
            goal: "Weekly closeout suggestion for Closeout fixture.",
            executionMode: "simulated",
            includeQuestNotes: true,
            workflowPromptKey: "weekly-closeout",
          };
          const { assignment, preflight } = await prepareRunPreflight(
            quest.id,
            input,
          );
          assert.equal(assignment.workflowPromptKey, "weekly-closeout");
          assert.equal(assignment.includeQuestNotes, true);
          assert.equal(preflight.scope.workflowPrompt.key, "weekly-closeout");
          assert.equal(preflight.scope.workflowPrompt.source, "owner");
          assert.equal(
            preflight.scope.questNotes,
            "Owner-approved notes only.",
          );
          const { run } = await assignSimulation(quest.id, {
            ...assignment,
            preflightFingerprint: preflight.fingerprint,
          });
          const worker = createWorker(
            url,
            new HarnessRegistry([new MockAdapter()]),
          );
          try {
            await worker.runOnce();
            await new Promise((resolve) => setTimeout(resolve, 2_100));
            const result = await worker.runOnce();
            assert.equal(result.status, "completed");
          } finally {
            await worker.sql.end({ timeout: 5 });
          }
          const [queued] = await sql`
            SELECT adapter_id, status, scope
            FROM agent_runs
            WHERE id=${run.id}
          `;
          assert.equal(queued.adapter_id, "mock");
          assert.equal(queued.status, "completed");
          assert.equal(queued.scope.workflowPrompt.key, "weekly-closeout");
          assert.equal(
            queued.scope.workflowPrompt.version,
            preflight.scope.workflowPrompt.version,
          );
        } finally {
          loaded.restore();
        }
      },
    ),
);

async function importDal(databaseUrl) {
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = databaseUrl;
  const jiti = createJiti(fileURLToPath(import.meta.url), {
    interopDefault: true,
    moduleCache: false,
    alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
  });
  try {
    return {
      crew: await jiti.import("../lib/db/crew.ts"),
      harness: await jiti.import("../lib/harness.ts"),
      prompts: await jiti.import("../lib/db/prompts.ts"),
      readiness: () => jiti.import("../app/ready/route.ts"),
      runInput: () => jiti.import("../lib/run-input.ts"),
      runs: await jiti.import("../lib/db/runs.ts"),
      workspace: await jiti.import("../lib/db/workspace.ts"),
      restore() {
        if (previous === undefined) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = previous;
      },
    };
  } catch (error) {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
    throw error;
  }
}

test(
  "quest and Crew assignment eligibility share terminal cleanup, prerequisite, and project rules",
  { skip: !canUseDatabase, timeout: 90_000 },
  async () => {
    await withDisposableDatabase(
      "momentum_assign_elig",
      async ({ sql, url }) => {
        const loaded = await importDal(url);
        const { getAssignmentQuests, getQuestRuns } = loaded.runs;
        const { archiveTask, restoreTask, getQuestView, getProjectOverview } =
          loaded.workspace;
        const now = new Date("2026-11-26T12:00:00Z");
        const projectId = randomUUID();
        const questId = randomUUID();
        const prerequisiteId = randomUUID();
        const agentId = randomUUID();
        const runId = randomUUID();

        try {
          await sql`
          INSERT INTO worker_heartbeat (id, checked_at, harnesses)
          VALUES (1, now(), '[]'::jsonb)
          ON CONFLICT (id) DO UPDATE SET checked_at=EXCLUDED.checked_at,
            harnesses=EXCLUDED.harnesses
        `;
          await sql`
          INSERT INTO agents
            (id, owner_key, template_id, name, role, purpose, enabled, version,
             instructions, specialties)
          VALUES
            (${agentId}, 'local', ${`eligibility-${agentId.slice(0, 8)}`}, 'Eligibility Scout', 'Scout',
             'Eligibility fixture', true, 1, 'Use fixture evidence.', '{}')
        `;
          await sql`
          INSERT INTO projects
            (id, request_id, owner_key, name, state, created_at, updated_at)
          VALUES
            (${projectId}, ${randomUUID()}, 'local', 'Eligibility project',
             'active', ${now}, ${now})
        `;
          await sql`
          INSERT INTO quests
            (id, request_id, owner_key, project_id, title, status, created_at, updated_at)
          VALUES
            (${questId}, ${randomUUID()}, 'local', ${projectId},
             'Eligibility quest', 'ready', ${now}, ${now})
        `;

          const readOptions = async () => (await getQuestRuns(questId)).options;
          const assignmentIds = async () =>
            (await getAssignmentQuests()).map(({ id }) => id);

          assert.equal((await readOptions()).disabledReason, undefined);
          assert.ok((await assignmentIds()).includes(questId));
          const assignmentProfile = async () =>
            (await readOptions()).agents.find((agent) => agent.id === agentId);
          assert.equal(
            (await assignmentProfile()).defaultHarnessId,
            "opencode-go",
          );
          const savedHarness = await loaded.crew.updateAgentSettings(agentId, {
            version: 1,
            defaultHarnessId: "mock",
          });
          assert.equal(savedHarness.conflict, false);
          assert.equal(savedHarness.agent.defaultHarnessId, "mock");
          assert.equal((await assignmentProfile()).defaultHarnessId, "mock");
          assert.equal((await assignmentProfile()).version, 2);

          await sql`
          INSERT INTO agent_runs
            (id, quest_id, agent_id, request_id, scenario, status, scope,
             native_session_id, cleanup_pending)
          VALUES
            (${runId}, ${questId}, ${agentId}, ${randomUUID()}, 'draft',
             'failed', '{}'::jsonb, 'native-eligibility', true)
        `;
          assert.equal(
            (await readOptions()).disabledReason,
            "Resolve the current run first.",
          );
          assert.equal((await assignmentIds()).includes(questId), false);

          await assert.rejects(
            archiveTask(questId, { version: 1, timeZone: "UTC" }),
            (error) => error.status === 409 && /active run/.test(error.message),
          );
          assert.equal((await getQuestView(questId)).quest.archivedAt, null);
          await sql`UPDATE agent_runs SET cleanup_pending=false WHERE id=${runId}`;
          assert.equal((await readOptions()).disabledReason, undefined);
          assert.ok((await assignmentIds()).includes(questId));

          await sql`
          INSERT INTO quests
            (id, request_id, owner_key, project_id, title, status, created_at, updated_at)
          VALUES
            (${prerequisiteId}, ${randomUUID()}, 'local', ${projectId},
             'Incomplete prerequisite', 'ready', ${now}, ${now})
        `;
          await sql`
          INSERT INTO quest_prerequisites
            (id, request_id, owner_key, project_id, quest_id,
             prerequisite_quest_id, created_at)
          VALUES
            (${randomUUID()}, ${randomUUID()}, 'local', ${projectId}, ${questId},
             ${prerequisiteId}, ${now})
        `;
          assert.equal(
            (await readOptions()).disabledReason,
            "Complete the quest’s prerequisites before assigning a simulation.",
          );
          assert.equal((await assignmentIds()).includes(questId), false);

          const archivedPrerequisite = await archiveTask(prerequisiteId, {
            version: 1,
            timeZone: "UTC",
          });
          assert.ok(archivedPrerequisite.task.archivedAt);
          const blocked = (await getQuestView(questId)).quest;
          assert.equal(blocked.prerequisiteBlocked, true);
          assert.equal(blocked.prerequisites[0].prerequisiteArchived, true);
          await restoreTask(prerequisiteId, {
            version: archivedPrerequisite.task.version,
          });
          await sql`UPDATE quests SET status='done' WHERE id=${prerequisiteId}`;
          assert.equal((await readOptions()).disabledReason, undefined);
          assert.ok((await assignmentIds()).includes(questId));

          await sql`UPDATE projects SET state='paused' WHERE id=${projectId}`;
          assert.equal(
            (await readOptions()).disabledReason,
            "Resume the project before assigning a simulation.",
          );
          assert.equal((await assignmentIds()).includes(questId), false);

          await sql`UPDATE projects SET state='active' WHERE id=${projectId}`;
          assert.equal((await readOptions()).disabledReason, undefined);
          assert.ok((await assignmentIds()).includes(questId));

          await sql`
          UPDATE worker_heartbeat
          SET checked_at=now()-interval '13 seconds'
          WHERE id=1
        `;
          assert.equal(
            (await readOptions()).disabledReason,
            "The simulation worker is unavailable.",
          );
          assert.equal((await assignmentIds()).includes(questId), false);

          await sql`UPDATE worker_heartbeat SET checked_at=now() WHERE id=1`;
          assert.equal((await readOptions()).disabledReason, undefined);
          assert.ok((await assignmentIds()).includes(questId));

          await sql`UPDATE projects SET resume_quest_id=${questId} WHERE id=${projectId}`;
          const beforeArchive = await getProjectOverview(projectId);
          assert.equal(beforeArchive.nextQuest.id, questId);
          assert.equal(beforeArchive.resumeQuest.reason, null);
          const archived = await archiveTask(questId, {
            version: 1,
            timeZone: "UTC",
          });
          assert.equal(archived.task.status, "ready");
          const afterArchive = await getProjectOverview(projectId);
          assert.equal(afterArchive.nextQuest, null);
          assert.equal(afterArchive.resumeQuest.reason, "Task archived");
          assert.equal(
            afterArchive.quests.some((task) => task.id === questId),
            false,
          );
          assert.equal(
            afterArchive.subtreeQuests.some((task) => task.id === questId),
            false,
          );
          assert.equal(
            (await readOptions()).disabledReason,
            "Restore the task before assigning a simulation.",
          );
          assert.equal((await assignmentIds()).includes(questId), false);
          await restoreTask(questId, { version: archived.task.version });
          assert.ok((await assignmentIds()).includes(questId));

          const foreignQuestId = randomUUID();
          await sql`
          INSERT INTO quests
            (id, request_id, owner_key, project_id, title, status, created_at, updated_at)
          VALUES
            (${foreignQuestId}, ${randomUUID()}, 'foreign', NULL,
             'Foreign quest', 'ready', ${now}, ${now})
        `;
          assert.equal((await assignmentIds()).includes(foreignQuestId), false);
        } finally {
          loaded.restore();
        }
      },
    );
  },
);

test(
  "live quest confirmations bind the prompt version and preserve the queued snapshot",
  { skip: !canUseDatabase, timeout: 90_000 },
  () =>
    withDisposableDatabase(
      "momentum_assignment_prompt",
      async ({ sql, url }) => {
        const loaded = await importDal(url);
        try {
          const {
            getQuestAssignmentPrompt,
            updateQuestAssignmentPrompt,
            resetQuestAssignmentPrompt,
          } = loaded.prompts;
          const { getRunPreflight, assignSimulation } = loaded.runs;
          const [agent] =
            await sql`UPDATE agents SET enabled=true WHERE template_id='scout' RETURNING id,version`;
          await sql`INSERT INTO agent_grants(agent_id, capability_id, enabled)
        VALUES (${agent.id}, 'write_draft', true)
        ON CONFLICT (agent_id, capability_id) DO UPDATE SET enabled=true`;
          const harness = {
            ...loaded.harness.OPENCODE_HARNESS,
            available: true,
          };
          await sql`INSERT INTO worker_heartbeat(id, checked_at, harnesses)
        VALUES (1, now() + interval '30 seconds', ${sql.json([harness])})`;
          const [quest] =
            await sql`INSERT INTO quests(id, request_id, title, status, created_at, updated_at)
        VALUES (${randomUUID()}, ${randomUUID()}, 'Prompt snapshot fixture', 'ready', now(), now())
        RETURNING id,version`;
          const assignment = {
            requestId: randomUUID(),
            questVersion: quest.version,
            agentId: agent.id,
            agentVersion: agent.version,
            harnessId: harness.id,
            goal: "Create a short fixture draft.",
            includeQuestNotes: false,
            items: [],
            capabilityIds: ["write_draft"],
            scenario: "draft",
          };
          const preview = (change) =>
            getRunPreflight(quest.id, {
              action: { action: "assign" },
              assignment: { ...assignment, ...change },
            });
          const first = await preview();
          const original = await getQuestAssignmentPrompt();
          assert.deepEqual(first.scope.assignmentPrompt, {
            body: original.body,
            version: original.version,
          });
          assert.deepEqual(first.scope.workflowPrompt, {
            key: "quest-assignment",
            body: original.body,
            version: original.version,
            updatedAt: null,
            source: "owner",
            companionId: null,
          });
          assert.equal(
            (await preview({ harnessId: "mock" })).scope.assignmentPrompt,
            undefined,
          );
          const latest = await updateQuestAssignmentPrompt({
            version: original.version,
            body: "Use a numbered list for {{quest_title}}.\n\n{{context}}",
          });
          await assert.rejects(
            assignSimulation(quest.id, {
              ...assignment,
              preflightFingerprint: first.fingerprint,
            }),
            (error) => error.status === 409,
          );
          const confirmed = await preview();
          assert.notEqual(confirmed.fingerprint, first.fingerprint);
          const { run } = await assignSimulation(quest.id, {
            ...assignment,
            preflightFingerprint: confirmed.fingerprint,
          });
          await resetQuestAssignmentPrompt({ version: latest.version });
          const [queued] =
            await sql`SELECT scope FROM agent_runs WHERE id=${run.id}`;
          assert.deepEqual(queued.scope.assignmentPrompt, {
            body: latest.body,
            version: latest.version,
          });
          assert.equal(queued.scope.workflowPrompt.body, latest.body);
          assert.equal(queued.scope.workflowPrompt.version, latest.version);
        } finally {
          loaded.restore();
        }
      },
    ),
);
