import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createDisposableDatabase } from "./disposable-database.mjs";
import { HarnessRegistry } from "../worker-dist/worker/adapters/registry.js";
import { createWorker } from "../worker-dist/worker/engine.js";
import { MockAdapter } from "../worker-dist/worker/adapters/mock.js";
import { HarnessFailure } from "../worker-dist/worker/adapters/contract.js";

function adapter(id, body) {
  const state = {
    starts: 0,
    executes: 0,
    cancels: 0,
    recoveries: 0,
    releases: 0,
  };
  const descriptor = {
    id,
    name: `Fixture ${id}`,
    simulated: false,
    capabilities: ["write_draft"],
    features: {
      continuation: false,
      toolApprovals: false,
      simulatedApproval: false,
    },
  };
  return {
    descriptor,
    state,
    check: async () => ({
      available: true,
      model: `fixture/${id}`,
      version: "fixture-1",
    }),
    start: async () => {
      state.starts += 1;
      return { nativeId: `ses-${id}-${state.starts}` };
    },
    execute: async (_session, _input, control) => {
      state.executes += 1;
      await control.authorize();
      await control.emit({ type: "harness_started", phase: "step_started" });
      await control.emit({
        type: "harness_finished",
        phase: "completed",
        finish: "stop",
      });
      return { body };
    },
    cancel: async () => {
      state.cancels += 1;
    },
    release: async () => {
      state.releases += 1;
    },
  };
}

function scope(agentName = "Scout") {
  return {
    goal: "Draft a short research note",
    questTitle: "Harness integration fixture",
    questNotes: null,
    items: [],
    capabilityIds: ["write_draft"],
    companion: {
      name: agentName,
      role: "Research companion",
      instructions: "Use only the supplied context.",
      specialties: ["Research"],
    },
  };
}

async function seed(
  sql,
  agentId,
  adapterId,
  suffix,
  status = "queued",
  options = {},
) {
  const projectId = randomUUID();
  const questId = randomUUID();
  const runId = randomUUID();
  await sql`INSERT INTO projects(id,request_id,name,state,created_at,updated_at)
    VALUES(${projectId},${randomUUID()},${`Harness test ${suffix}`},'active',now(),now())`;
  await sql`INSERT INTO quests(id,request_id,project_id,title,status,created_at,updated_at)
    VALUES(${questId},${randomUUID()},${projectId},${`Harness quest ${suffix}`},'in_progress',now(),now())`;
  await sql`INSERT INTO agent_runs(id,quest_id,agent_id,request_id,scenario,status,scope,adapter_id,model,harness_version,native_session_id,execution_key,cleanup_pending)
    VALUES(${runId},${questId},${agentId},${randomUUID()},'draft',${status},${JSON.stringify(scope())}::text::jsonb,
      ${adapterId},${`fixture/${adapterId}`},'fixture-1',${options.nativeSessionId ?? null},${options.executionKey ?? null},${options.cleanupPending ?? false})`;
  return { projectId, questId, runId };
}

async function waitFor(sql, runId, predicate) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const [row] = await sql`SELECT * FROM agent_runs WHERE id=${runId}`;
    if (predicate(row)) return row;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const [last] =
    await sql`SELECT status,error_message FROM agent_runs WHERE id=${runId}`;
  assert.fail(`run did not settle: ${JSON.stringify(last)}`);
}

async function openHarnessDatabase(prefix) {
  const database = await createDisposableDatabase(prefix);
  const { sql, url } = database;
  const [{ id: agentId }] =
    await sql`SELECT id FROM agents WHERE template_id='scout'`;
  await sql`INSERT INTO agent_grants(agent_id,capability_id,enabled) VALUES(${agentId},'write_draft',true)`;
  return { ...database, database: new URL(url), agentId };
}

async function closeHarnessDatabase({ close, worker }) {
  await close({ resources: worker ? [worker] : [] });
}

test(
  "concurrent Mock workers settle one attempt and write one artifact",
  { timeout: 45_000 },
  async () => {
    const database = await openHarnessDatabase("momentum_mock_concurrent");
    const { sql, url, agentId } = database;
    const first = createWorker(url, new HarnessRegistry([new MockAdapter()]));
    const second = createWorker(url, new HarnessRegistry([new MockAdapter()]));
    try {
      const run = await seed(sql, agentId, "mock", "concurrent");
      await sql`UPDATE agent_runs SET next_step=1,next_step_at=now() WHERE id=${run.runId}`;
      const results = await Promise.all([first.runOnce(), second.runOnce()]);
      assert.equal(
        results.filter(({ status }) => status === "completed").length,
        1,
      );
      const settled = await waitFor(
        sql,
        run.runId,
        ({ status }) => status === "completed",
      );
      assert.equal(settled.review_state, "pending");
      assert.equal(
        (
          await sql`SELECT count(*) FROM run_artifacts WHERE run_id=${run.runId}`
        )[0].count,
        "1",
      );
      assert.equal(
        (
          await sql`SELECT count(*) FROM run_events WHERE run_id=${run.runId} AND type='simulation_completed'`
        )[0].count,
        "1",
      );
    } finally {
      await first.sql.end({ timeout: 5 });
      await second.sql.end({ timeout: 5 });
      await database.close();
    }
  },
);

test(
  "a simulated quest adapter failure settles once without an artifact or block",
  { timeout: 45_000 },
  async () => {
    const database = await openHarnessDatabase("momentum_mock_failure");
    const { sql, url, agentId } = database;
    const mock = new MockAdapter();
    let executions = 0;
    mock.execute = async () => {
      executions += 1;
      throw new Error("fixture adapter failure");
    };
    const worker = createWorker(url, new HarnessRegistry([mock]));
    try {
      const run = await seed(sql, agentId, "mock", "failure");
      await sql`UPDATE agent_runs SET next_step=1,next_step_at=now() WHERE id=${run.runId}`;
      const result = await worker.runOnce();
      assert.equal(result.status, "failed");
      const failed = await waitFor(
        sql,
        run.runId,
        ({ status }) => status === "failed",
      );
      assert.equal(failed.cleanup_pending, false);
      assert.match(failed.error_message, /simulated runner/i);
      assert.equal(
        (await sql`SELECT status FROM quests WHERE id=${run.questId}`)[0]
          .status,
        "ready",
      );
      assert.equal(
        (
          await sql`SELECT count(*) FROM run_artifacts WHERE run_id=${run.runId}`
        )[0].count,
        "0",
      );
      assert.equal(
        (
          await sql`SELECT count(*) FROM run_events WHERE run_id=${run.runId} AND type='simulation_failed'`
        )[0].count,
        "1",
      );
      await worker.runOnce();
      assert.equal(executions, 1);
      assert.equal(
        (
          await sql`SELECT count(*) FROM run_events WHERE run_id=${run.runId} AND type='simulation_failed'`
        )[0].count,
        "1",
      );
    } finally {
      await closeHarnessDatabase({ ...database, worker });
    }
  },
);

test(
  "a simulated assistant adapter failure settles once without an artifact or block",
  { timeout: 45_000 },
  async () => {
    const database = await openHarnessDatabase("momentum_mock_asst_fail");
    const { sql, url } = database;
    const [{ id: movementId }] =
      await sql`SELECT id FROM agents WHERE template_id='movement'`;
    const scope = {
      kind: "assistant_guide",
      goal: "Answer the workspace question",
      questTitle: "",
      questNotes: null,
      items: [],
      guideSources: [],
      capabilityIds: ["write_draft"],
      companion: {
        name: "Movement",
        role: "Workspace guide",
        instructions: "Use only the supplied context.",
        specialties: ["Workspace guidance"],
      },
    };
    const requestId = randomUUID();
    const runId = randomUUID();
    await sql`INSERT INTO assistant_requests(id,request_id,kind,question,scope,fingerprint,destination)
      VALUES(${requestId},${randomUUID()},'guide','What should I do next?',${sql.json(scope)},${"0".repeat(64)},'mock')`;
    await sql`INSERT INTO agent_runs(id,agent_id,request_id,scenario,status,scope,adapter_id,model,harness_version,run_kind,assistant_request_id,next_step)
      VALUES(${runId},${movementId},${randomUUID()},'draft','queued',${sql.json(scope)},'mock','mock','fixture-1','assistant_guide',${requestId},1)`;
    const mock = new MockAdapter();
    let executions = 0;
    mock.execute = async () => {
      executions += 1;
      throw new Error("fixture assistant adapter failure");
    };
    const worker = createWorker(url, new HarnessRegistry([mock]));
    try {
      const result = await worker.runOnce();
      assert.equal(result.status, "failed");
      const failed = await waitFor(
        sql,
        runId,
        ({ status }) => status === "failed",
      );
      assert.equal(failed.cleanup_pending, false);
      assert.match(failed.error_message, /simulated runner/i);
      assert.equal(
        (await sql`SELECT count(*) FROM run_artifacts WHERE run_id=${runId}`)[0]
          .count,
        "0",
      );
      assert.equal(
        (
          await sql`SELECT count(*) FROM run_events WHERE run_id=${runId} AND type='assistant_failed'`
        )[0].count,
        "1",
      );
      await worker.runOnce();
      assert.equal(executions, 1);
      assert.equal(
        (
          await sql`SELECT count(*) FROM run_events WHERE run_id=${runId} AND type='assistant_failed'`
        )[0].count,
        "1",
      );
    } finally {
      await closeHarnessDatabase({ ...database, worker });
    }
  },
);

test(
  "Library enrichment stores a reviewable result and denies a revoked draft grant",
  { timeout: 45_000 },
  async () => {
    const database = await openHarnessDatabase("momentum_enrichment");
    const { sql, agentId } = database;
    const itemId = randomUUID();
    const projectId = randomUUID();
    const raw = "  A synthetic Library source.  ";
    const note = "  Optional exact note.  ";
    const draft = {
      summary: "A reviewable fixture result.",
      tags: [
        {
          label: "Research",
          reason: "The source discusses reference material.",
        },
      ],
      projects: [{ projectId, reason: "This is the confirmed project." }],
    };
    const harness = adapter("opencode-go", JSON.stringify(draft));
    harness.descriptor.capabilities = ["read_library", "write_draft"];
    const worker = createWorker(
      database.database.href,
      new HarnessRegistry([harness]),
    );
    const seedEnrichment = async () => {
      const runId = randomUUID();
      const context = {
        ...scope(),
        kind: "library_enrichment",
        contentItemId: itemId,
        questNotes: note,
        items: [{ id: itemId, title: "Fixture source", body: raw, version: 1 }],
        capabilityIds: ["read_library", "write_draft"],
        projectCandidates: [
          { id: projectId, name: "Fixture project", state: "active" },
        ],
      };
      await sql`INSERT INTO agent_runs(id,agent_id,request_id,scenario,status,scope,adapter_id,model,harness_version,run_kind,content_item_id)
        VALUES(${runId},${agentId},${randomUUID()},'draft','queued',${sql.json(context)},'opencode-go','fixture/opencode-go','fixture-1','library_enrichment',${itemId})`;
      await sql`INSERT INTO library_suggestions(id,content_item_id,run_id,item_version,project_candidates)
        VALUES(${randomUUID()},${itemId},${runId},1,${sql.json(context.projectCandidates)})`;
      return runId;
    };
    try {
      await sql`INSERT INTO agent_grants(agent_id,capability_id,enabled) VALUES(${agentId},'read_library',true)`;
      await sql`INSERT INTO content_items(id,request_id,kind,title,body,user_comment,tags,captured_at,created_at,updated_at)
        VALUES(${itemId},${randomUUID()},'Note','Fixture source',${raw},${note},ARRAY['user-tag'],now(),now(),now())`;
      await sql`INSERT INTO projects(id,request_id,name,state,created_at,updated_at)
        VALUES(${projectId},${randomUUID()},'Fixture project','active',now(),now())`;
      const runId = await seedEnrichment();
      await worker.runOnce();
      const result = await waitFor(
        sql,
        runId,
        (row) => row.status === "completed",
      );
      assert.equal(result.quest_id, null);
      assert.equal(result.review_state, "pending");
      const [saved] =
        await sql`SELECT status,suggestion_json FROM library_suggestions WHERE run_id=${runId}`;
      assert.equal(saved.status, "pending");
      assert.equal(saved.suggestion_json.tags[0].label, "research");
      assert.equal(saved.suggestion_json.projects[0].projectId, projectId);
      const [item] =
        await sql`SELECT tags FROM content_items WHERE id=${itemId}`;
      assert.deepEqual(item.tags, ["user-tag"]);
      assert.equal(
        (
          await sql`SELECT project_id FROM project_library_items WHERE item_id=${itemId}`
        ).length,
        0,
      );
      assert.equal(
        (await sql`SELECT id FROM run_artifacts WHERE run_id=${runId}`).length,
        1,
      );

      await sql`UPDATE agent_runs SET review_state='discarded' WHERE id=${runId}`;
      await sql`UPDATE library_suggestions SET status='dismissed' WHERE run_id=${runId}`;
      const deniedId = await seedEnrichment();
      await sql`UPDATE agent_grants SET enabled=false WHERE agent_id=${agentId} AND capability_id='write_draft'`;
      await worker.runOnce();
      const denied = await waitFor(
        sql,
        deniedId,
        (row) => row.status === "blocked",
      );
      assert.match(denied.error_message, /permission|capability|gear/i);
      assert.equal(harness.state.executes, 1);
      assert.equal(
        (await sql`SELECT id FROM run_artifacts WHERE run_id=${deniedId}`)
          .length,
        0,
      );
    } finally {
      await closeHarnessDatabase({ ...database, worker });
    }
  },
);

test(
  "harness worker completes one real adapter run and switches adapters without changing companion",
  { timeout: 45_000 },
  async () => {
    const database = await createDisposableDatabase("momentum_harness");
    const { sql, url } = database;
    let worker;
    try {
      const [{ id: agentId }] =
        await sql`SELECT id FROM agents WHERE template_id='scout'`;
      await sql`INSERT INTO agent_grants(agent_id,capability_id,enabled) VALUES(${agentId},'write_draft',true)`;
      const first = adapter("fixture-one", "first adapter result");
      const second = adapter("codex", "Codex compatibility fixture result");
      const registry = new HarnessRegistry([first, second]);
      worker = createWorker(url, registry);
      const one = await seed(sql, agentId, first.descriptor.id, "one");
      await worker.runOnce();
      const complete = await waitFor(
        sql,
        one.runId,
        (row) => row.status === "completed",
      );
      assert.equal(complete.review_state, "pending");
      assert.equal(
        (
          await sql`SELECT count(*) FROM run_artifacts WHERE run_id=${one.runId}`
        )[0].count,
        "1",
      );
      assert.equal(
        (await sql`SELECT status FROM quests WHERE id=${one.questId}`)[0]
          .status,
        "review",
      );
      assert.equal(first.state.starts, 1);
      assert.equal(first.state.executes, 1);
      await assert.rejects(
        sql`UPDATE agent_runs SET next_step=1 WHERE id=${one.runId}`,
        { code: "23514", constraint_name: "agent_runs_live_checkpoint_check" },
      );

      const two = await seed(sql, agentId, second.descriptor.id, "two");
      await worker.runOnce();
      await waitFor(sql, two.runId, (row) => row.status === "completed");
      assert.equal(second.state.starts, 1);
      const [agent] =
        await sql`SELECT agent_id FROM agent_runs WHERE id=${two.runId}`;
      assert.equal(agent.agent_id, agentId);
      assert.equal(
        (
          await sql`SELECT count(*) FROM run_artifacts WHERE run_id=${two.runId}`
        )[0].count,
        "1",
      );
    } finally {
      await database.close({ resources: [worker] });
    }
  },
);

test(
  "revoking equipment during a run interrupts the adapter before another result can be saved",
  { timeout: 45_000 },
  async () => {
    const database = await createDisposableDatabase("momentum_revocation", {
      sqlOptions: { max: 1 },
    });
    const { sql, url } = database;
    let worker;
    try {
      const [{ id: agentId }] =
        await sql`SELECT id FROM agents WHERE template_id='scout'`;
      await sql`INSERT INTO agent_grants(agent_id,capability_id,enabled) VALUES(${agentId},'write_draft',true)`;
      const fixture = adapter("fixture-revocation", "must not produce a draft");
      const ready = Promise.withResolvers();
      fixture.execute = async (_session, _input, control) => {
        await control.authorize();
        ready.resolve();
        await new Promise((_, reject) => {
          if (control.signal.aborted) reject(control.signal.reason);
          else
            control.signal.addEventListener(
              "abort",
              () => reject(control.signal.reason),
              { once: true },
            );
        });
      };
      worker = createWorker(url, new HarnessRegistry([fixture]));
      const run = await seed(sql, agentId, fixture.descriptor.id, "revocation");
      const pending = worker.runOnce();
      await Promise.race([
        ready.promise,
        pending.then(() =>
          assert.fail("The fixture did not reach the execution boundary."),
        ),
      ]);
      await sql`UPDATE agent_grants SET enabled=false WHERE agent_id=${agentId} AND capability_id='write_draft'`;
      await pending;
      const blocked = await waitFor(
        sql,
        run.runId,
        ({ status }) => status === "blocked",
      );
      assert.equal(blocked.cleanup_pending, false);
      assert.equal(fixture.state.cancels, 1);
      assert.equal(
        (
          await sql`SELECT count(*) FROM run_artifacts WHERE run_id=${run.runId}`
        )[0].count,
        "0",
      );
    } finally {
      await database.close({ resources: worker ? [worker] : [] });
    }
  },
);

test(
  "recovery of a leased run cleans the native session without redispatch",
  { timeout: 45_000 },
  async () => {
    const database = await createDisposableDatabase("momentum_recovery");
    const { sql, url } = database;
    let worker;
    try {
      const [{ id: agentId }] =
        await sql`SELECT id FROM agents WHERE template_id='scout'`;
      await sql`INSERT INTO agent_grants(agent_id,capability_id,enabled) VALUES(${agentId},'write_draft',true)`;
      const fixture = adapter("fixture-recovery", "must not dispatch");
      worker = createWorker(url, new HarnessRegistry([fixture]));
      const executionKey = randomUUID();
      const seeded = await seed(
        sql,
        agentId,
        fixture.descriptor.id,
        "recovery",
        "running",
        {
          nativeSessionId: "ses-stale",
          executionKey,
          cleanupPending: true,
        },
      );
      await worker.runOnce();
      const failed = await waitFor(
        sql,
        seeded.runId,
        (row) => row.status === "failed",
      );
      assert.match(failed.error_message, /worker stopped|interrupted/i);
      assert.equal(fixture.state.starts, 0);
      assert.equal(fixture.state.executes, 0);
      assert.equal(fixture.state.cancels, 1);
      assert.equal(
        (
          await sql`SELECT count(*) FROM run_artifacts WHERE run_id=${seeded.runId}`
        )[0].count,
        "0",
      );
      assert.equal(
        (
          await sql`SELECT count(*) FROM run_events WHERE run_id=${seeded.runId} AND type='run_failed'`
        )[0].count,
        "1",
      );
      assert.equal(failed.cleanup_pending, false);
    } finally {
      await database.close({ resources: [worker] });
    }
  },
);

test(
  "declared mock harness failures settle at both adapter boundaries and the next job runs",
  { timeout: 45_000 },
  async () => {
    const db = await openHarnessDatabase("momentum_mock_statuses");
    const state = { phase: "healthy", status: "failed" };
    const fixture = {
      descriptor: {
        id: "mock",
        name: "Mock status fixture",
        simulated: true,
        capabilities: ["write_draft"],
        features: {
          continuation: false,
          toolApprovals: false,
          simulatedApproval: false,
        },
      },
      check: async () => ({ available: true }),
      start: async () => {
        if (state.phase === "start")
          throw new HarnessFailure(state.status, `start ${state.status}`);
        return { nativeId: null };
      },
      execute: async () => {
        if (state.phase === "execute")
          throw new HarnessFailure(state.status, `execute ${state.status}`);
        return { body: "healthy mock draft" };
      },
      cancel: async () => {},
    };
    const worker = createWorker(
      db.database.href,
      new HarnessRegistry([fixture]),
    );
    try {
      const seedStatusRun = async (suffix) => {
        const run = await seed(db.sql, db.agentId, "mock", suffix, "queued");
        await worker.runOnce();
        await db.sql`UPDATE agent_runs SET next_step_at=now() WHERE id=${run.runId}`;
        await db.sql`INSERT INTO run_approvals(id,run_id,action,target,status)
          VALUES(${randomUUID()},${run.runId},'Fixture approval','Local draft','pending')`;
        return run;
      };
      for (const phase of ["start", "execute"]) {
        for (const status of ["failed", "blocked", "cancelled"]) {
          state.phase = phase;
          state.status = status;
          const run = await seedStatusRun(`${phase}-${status}`);
          const result = await worker.runOnce();
          assert.equal(result.status, status);
          const [row] =
            await db.sql`SELECT status,error_message FROM agent_runs WHERE id=${run.runId}`;
          assert.deepEqual(row, {
            status,
            error_message: `${phase} ${status}`,
          });
          assert.equal(
            (await db.sql`SELECT status FROM quests WHERE id=${run.questId}`)[0]
              .status,
            "ready",
          );
          assert.equal(
            (
              await db.sql`SELECT status FROM run_approvals WHERE run_id=${run.runId}`
            )[0].status,
            "cancelled",
          );
          assert.equal(
            (
              await db.sql`SELECT count(*) FROM run_events WHERE run_id=${run.runId} AND type=${`simulation_${status}`}`
            )[0].count,
            "1",
          );
          assert.equal(
            (
              await db.sql`SELECT count(*) FROM run_artifacts WHERE run_id=${run.runId}`
            )[0].count,
            "0",
          );
        }
      }
      state.phase = "healthy";
      const healthy = await seedStatusRun("healthy");
      const completed = await worker.runOnce();
      assert.equal(completed.status, "completed");
      assert.equal(
        (
          await db.sql`SELECT status FROM agent_runs WHERE id=${healthy.runId}`
        )[0].status,
        "completed",
      );
    } finally {
      await closeHarnessDatabase({ ...db, worker });
    }
  },
);

test(
  "recovery read failures remain fenced and exhaust after three reads across retries",
  { timeout: 45_000 },
  async () => {
    const db = await openHarnessDatabase("momentum_recovery_reads");
    const fixture = adapter("fixture-recovery-reads", "unused");
    fixture.recoverDraft = async () => {
      fixture.state.recoveries += 1;
      throw new Error("provider detail must not be persisted");
    };
    const workers = [];
    try {
      const run = await seed(
        db.sql,
        db.agentId,
        fixture.descriptor.id,
        "recovery-reads",
        "running",
        {
          nativeSessionId: "ses-recovery-reads",
          executionKey: randomUUID(),
          cleanupPending: true,
        },
      );
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const worker = createWorker(
          db.database.href,
          new HarnessRegistry([fixture]),
        );
        workers.push(worker);
        const result = await worker.runOnce();
        if (attempt < 3) {
          assert.equal(result.status, "running");
          assert.equal(fixture.state.releases, 0);
          await db.sql`UPDATE agent_runs SET next_step_at=now() WHERE id=${run.runId}`;
          await worker.sql.end({ timeout: 5 });
          workers.pop();
        } else {
          assert.equal(result.status, "failed");
          assert.equal(fixture.state.releases, 1);
        }
      }
      const failed = await waitFor(
        db.sql,
        run.runId,
        (row) => row.status === "failed",
      );
      assert.match(failed.error_message, /could not be read after three/i);
      assert.equal(fixture.state.recoveries, 3);
      assert.equal(
        (
          await db.sql`SELECT count(*) FROM run_events WHERE run_id=${run.runId} AND type='harness_recovery_read'`
        )[0].count,
        "3",
      );
      const failures =
        await db.sql`SELECT payload FROM run_events WHERE run_id=${run.runId} AND type='harness_recovery_read_failed'`;
      assert.equal(failures.length, 3);
      assert.equal(JSON.stringify(failures).includes("provider detail"), false);
      assert.equal(fixture.state.starts, 0);
      assert.equal(fixture.state.executes, 0);
      const next = await seed(
        db.sql,
        db.agentId,
        fixture.descriptor.id,
        "recovery-next-job",
        "queued",
      );
      const nextWorker = createWorker(
        db.database.href,
        new HarnessRegistry([fixture]),
      );
      workers.push(nextWorker);
      await nextWorker.runOnce();
      await db.sql`UPDATE agent_runs SET next_step_at=now() WHERE id=${next.runId}`;
      await nextWorker.runOnce();
      const nextCompleted = await waitFor(
        db.sql,
        next.runId,
        (row) => row.status === "completed",
      );
      assert.equal(nextCompleted.review_state, "pending");
      assert.equal(fixture.state.starts, 1);
      assert.equal(fixture.state.executes, 1);
    } finally {
      for (const worker of workers) await worker.sql.end({ timeout: 5 });
      await closeHarnessDatabase({ ...db });
    }
  },
);

test(
  "a recovery read can resume on a new worker without redispatch",
  { timeout: 45_000 },
  async () => {
    const db = await openHarnessDatabase("momentum_recovery_resume");
    const fixture = adapter("fixture-recovery-resume", "Recovered draft body");
    fixture.recoverDraft = async () => {
      fixture.state.recoveries += 1;
      if (fixture.state.recoveries === 1)
        throw new Error("temporary provider read failure");
      return { body: "Recovered draft body" };
    };
    const workers = [];
    try {
      const run = await seed(
        db.sql,
        db.agentId,
        fixture.descriptor.id,
        "recovery-resume",
        "running",
        { nativeSessionId: "ses-recovery-resume", cleanupPending: true },
      );
      const firstWorker = createWorker(
        db.database.href,
        new HarnessRegistry([fixture]),
      );
      workers.push(firstWorker);
      const first = await firstWorker.runOnce();
      assert.equal(first.status, "running");
      assert.equal(fixture.state.starts, 0);
      assert.equal(fixture.state.executes, 0);
      assert.equal(fixture.state.releases, 0);
      await db.sql`UPDATE agent_runs SET next_step_at=now() WHERE id=${run.runId}`;
      await firstWorker.sql.end({ timeout: 5 });
      workers.pop();

      const secondWorker = createWorker(
        db.database.href,
        new HarnessRegistry([fixture]),
      );
      workers.push(secondWorker);
      const second = await secondWorker.runOnce();
      assert.equal(second.status, "completed");
      const completed = await waitFor(
        db.sql,
        run.runId,
        (row) => row.status === "completed",
      );
      assert.equal(completed.review_state, "pending");
      assert.equal(fixture.state.recoveries, 2);
      assert.equal(fixture.state.starts, 0);
      assert.equal(fixture.state.executes, 0);
      assert.equal(fixture.state.releases, 1);
      const [artifact] =
        await db.sql`SELECT body FROM run_artifacts WHERE run_id=${run.runId}`;
      assert.equal(artifact.body, "Recovered draft body");
      const events = await db.sql`
        SELECT type,payload FROM run_events WHERE run_id=${run.runId}
        ORDER BY sequence
      `;
      for (const event of events) {
        const serialized = JSON.stringify(event.payload);
        assert.equal(serialized.includes("Recovered draft body"), false);
        assert.equal(serialized.includes("ses-recovery-resume"), false);
      }
    } finally {
      for (const worker of workers) await worker.sql.end({ timeout: 5 });
      await closeHarnessDatabase({ ...db });
    }
  },
);

test(
  "a confirmed interruption with no recoverable draft fails once",
  { timeout: 45_000 },
  async () => {
    const db = await openHarnessDatabase("momentum_recovery_null");
    const fixture = adapter("fixture-recovery-null", "unused");
    fixture.recoverDraft = async () => {
      fixture.state.recoveries += 1;
      return null;
    };
    const worker = createWorker(
      db.database.href,
      new HarnessRegistry([fixture]),
    );
    try {
      const run = await seed(
        db.sql,
        db.agentId,
        fixture.descriptor.id,
        "recovery-null",
        "running",
        { nativeSessionId: "ses-recovery-null", cleanupPending: true },
      );
      const result = await worker.runOnce();
      assert.equal(result.status, "failed");
      const failed = await waitFor(
        db.sql,
        run.runId,
        (row) => row.status === "failed",
      );
      assert.match(failed.error_message, /worker stopped during execution/i);
      assert.equal(fixture.state.recoveries, 1);
      assert.equal(fixture.state.starts, 0);
      assert.equal(fixture.state.executes, 0);
      assert.equal(fixture.state.releases, 1);
      assert.equal(
        (
          await db.sql`SELECT count(*) FROM run_artifacts WHERE run_id=${run.runId}`
        )[0].count,
        "0",
      );
    } finally {
      await closeHarnessDatabase({ ...db, worker });
    }
  },
);

test(
  "a stale execution key cannot publish a draft after recovery",
  { timeout: 45_000 },
  async () => {
    const db = await openHarnessDatabase("momentum_recovery_stale");
    const fixture = adapter("fixture-recovery-stale", "unused");
    const readStarted = Promise.withResolvers();
    const releaseRead = Promise.withResolvers();
    fixture.recoverDraft = async () => {
      fixture.state.recoveries += 1;
      readStarted.resolve();
      await releaseRead.promise;
      return { body: "stale draft must not publish" };
    };
    const worker = createWorker(
      db.database.href,
      new HarnessRegistry([fixture]),
    );
    try {
      const run = await seed(
        db.sql,
        db.agentId,
        fixture.descriptor.id,
        "recovery-stale",
        "running",
        { nativeSessionId: "ses-recovery-stale", cleanupPending: true },
      );
      const pending = worker.runOnce();
      await readStarted.promise;
      await db.sql`UPDATE agent_runs SET execution_key=${randomUUID()} WHERE id=${run.runId}`;
      releaseRead.resolve();
      const result = await pending;
      assert.equal(result.status, "idle");
      assert.equal(fixture.state.recoveries, 1);
      assert.equal(fixture.state.releases, 0);
      assert.equal(
        (
          await db.sql`SELECT count(*) FROM run_artifacts WHERE run_id=${run.runId}`
        )[0].count,
        "0",
      );
    } finally {
      releaseRead.resolve();
      await closeHarnessDatabase({ ...db, worker });
    }
  },
);

test(
  "cancellation during a recovery read cannot publish a draft",
  { timeout: 45_000 },
  async () => {
    const db = await openHarnessDatabase("momentum_recovery_cancel");
    const fixture = adapter("fixture-recovery-cancel", "unused");
    const readStarted = Promise.withResolvers();
    const releaseRead = Promise.withResolvers();
    fixture.recoverDraft = async () => {
      fixture.state.recoveries += 1;
      readStarted.resolve();
      await releaseRead.promise;
      return { body: "cancelled draft must not publish" };
    };
    const worker = createWorker(
      db.database.href,
      new HarnessRegistry([fixture]),
    );
    try {
      const run = await seed(
        db.sql,
        db.agentId,
        fixture.descriptor.id,
        "recovery-cancel",
        "running",
        { nativeSessionId: "ses-recovery-cancel", cleanupPending: true },
      );
      const pending = worker.runOnce();
      await readStarted.promise;
      await db.sql`UPDATE agent_runs SET cancellation_requested_at=now() WHERE id=${run.runId}`;
      releaseRead.resolve();
      const result = await pending;
      assert.equal(result.status, "cancelled");
      const cancelled = await waitFor(
        db.sql,
        run.runId,
        (row) => row.status === "cancelled",
      );
      assert.equal(cancelled.review_state, null);
      assert.equal(fixture.state.releases, 1);
      assert.equal(
        (
          await db.sql`SELECT count(*) FROM run_artifacts WHERE run_id=${run.runId}`
        )[0].count,
        "0",
      );
    } finally {
      releaseRead.resolve();
      await closeHarnessDatabase({ ...db, worker });
    }
  },
);

test(
  "an unconfirmed interruption never reads a recovery draft",
  { timeout: 45_000 },
  async () => {
    const db = await openHarnessDatabase("momentum_recovery_uncleared");
    const fixture = adapter("fixture-recovery-uncleared", "must not publish");
    fixture.recoverDraft = async () => {
      fixture.state.recoveries += 1;
      return { body: "must not be read" };
    };
    fixture.cancel = async () => {
      fixture.state.cancels += 1;
      throw new Error("runner still active");
    };
    const worker = createWorker(
      db.database.href,
      new HarnessRegistry([fixture]),
    );
    try {
      const run = await seed(
        db.sql,
        db.agentId,
        fixture.descriptor.id,
        "recovery-uncleared",
        "running",
        { nativeSessionId: "ses-recovery-uncleared", cleanupPending: true },
      );
      const result = await worker.runOnce();
      assert.equal(result.status, "blocked");
      const blocked = await waitFor(
        db.sql,
        run.runId,
        (row) => row.status === "blocked",
      );
      assert.equal(blocked.cleanup_pending, true);
      assert.equal(fixture.state.recoveries, 0);
      assert.equal(fixture.state.releases, 0);
      assert.equal(
        (
          await db.sql`SELECT count(*) FROM run_artifacts WHERE run_id=${run.runId}`
        )[0].count,
        "0",
      );
    } finally {
      await closeHarnessDatabase({ ...db, worker });
    }
  },
);

test(
  "owner cancellation reaches the harness and never saves an artifact",
  { timeout: 45_000 },
  async () => {
    const db = await openHarnessDatabase("momentum_owner_cancel");
    const fixture = adapter("fixture-owner-cancel", "must not save");
    const ready = Promise.withResolvers();
    fixture.execute = async (_session, _input, control) => {
      await control.authorize();
      ready.resolve();
      await new Promise((_, reject) =>
        control.signal.addEventListener(
          "abort",
          () => reject(control.signal.reason),
          { once: true },
        ),
      );
    };
    const worker = createWorker(
      db.database.href,
      new HarnessRegistry([fixture]),
      { cancellationPollMs: 10, executionTimeoutMs: 5_000 },
    );
    try {
      const run = await seed(
        db.sql,
        db.agentId,
        fixture.descriptor.id,
        "owner-cancel",
      );
      const pending = worker.runOnce();
      await ready.promise;
      await db.sql`UPDATE agent_runs SET cancellation_requested_at=now() WHERE id=${run.runId}`;
      await pending;
      const cancelled = await waitFor(
        db.sql,
        run.runId,
        (row) => row.status === "cancelled",
      );
      assert.equal(cancelled.cleanup_pending, false);
      assert.equal(fixture.state.cancels, 1);
      assert.equal(
        (
          await db.sql`SELECT count(*) FROM run_artifacts WHERE run_id=${run.runId}`
        )[0].count,
        "0",
      );
    } finally {
      await closeHarnessDatabase({ ...db, worker });
    }
  },
);

test(
  "a draft returned after owner cancellation cannot be saved",
  { timeout: 45_000 },
  async () => {
    const db = await openHarnessDatabase("momentum_cancel_late_result");
    const fixture = adapter("fixture-cancel-late", "late draft");
    const ready = Promise.withResolvers();
    const response = Promise.withResolvers();
    fixture.execute = async (_session, _input, control) => {
      await control.authorize();
      ready.resolve();
      return response.promise;
    };
    const worker = createWorker(
      db.database.href,
      new HarnessRegistry([fixture]),
    );
    try {
      const run = await seed(
        db.sql,
        db.agentId,
        fixture.descriptor.id,
        "late-draft",
      );
      const pending = worker.runOnce();
      await ready.promise;
      await db.sql`UPDATE agent_runs SET cancellation_requested_at=now() WHERE id=${run.runId}`;
      response.resolve({ body: "Late draft" });
      assert.equal((await pending).status, "cancelled");
      assert.equal(
        (await db.sql`SELECT id FROM run_artifacts WHERE run_id=${run.runId}`)
          .length,
        0,
      );
      assert.equal(
        (
          await db.sql`SELECT type FROM run_events WHERE run_id=${run.runId} AND type='run_cancelled'`
        ).length,
        1,
      );
    } finally {
      response.resolve({ body: "Late draft" });
      await closeHarnessDatabase({ ...db, worker });
    }
  },
);

test(
  "bounded execution timeout cancels the harness and records a failed run",
  { timeout: 45_000 },
  async () => {
    const db = await openHarnessDatabase("momentum_timeout");
    const fixture = adapter("fixture-timeout", "must not save");
    fixture.execute = async (_session, _input, control) => {
      control.signal.throwIfAborted();
      return new Promise((_, reject) =>
        control.signal.addEventListener(
          "abort",
          () => reject(control.signal.reason),
          { once: true },
        ),
      );
    };
    const worker = createWorker(
      db.database.href,
      new HarnessRegistry([fixture]),
      { cancellationPollMs: 10, executionTimeoutMs: 25 },
    );
    try {
      const run = await seed(
        db.sql,
        db.agentId,
        fixture.descriptor.id,
        "timeout",
      );
      await worker.runOnce();
      const failed = await waitFor(
        db.sql,
        run.runId,
        (row) => row.status === "failed",
      );
      assert.match(failed.error_message, /interrupted|timed out/i);
      assert.equal(failed.cleanup_pending, false);
      assert.equal(fixture.state.cancels, 1);
      assert.equal(
        (
          await db.sql`SELECT count(*) FROM run_artifacts WHERE run_id=${run.runId}`
        )[0].count,
        "0",
      );
    } finally {
      await closeHarnessDatabase({ ...db, worker });
    }
  },
);

test(
  "a due-time fence rejects a late result and recovers without replay",
  { timeout: 45_000 },
  async () => {
    const db = await openHarnessDatabase("momentum_due_fence");
    const fixture = adapter("fixture-due-fence", "late result");
    const ready = Promise.withResolvers();
    fixture.execute = async (_session, _input, control) => {
      await control.authorize();
      ready.resolve();
      await new Promise((resolve) => setTimeout(resolve, 100));
      return { body: "late result" };
    };
    const worker = createWorker(
      db.database.href,
      new HarnessRegistry([fixture]),
      { cancellationPollMs: 10, executionTimeoutMs: 5_000 },
    );
    try {
      const run = await seed(
        db.sql,
        db.agentId,
        fixture.descriptor.id,
        "due-fence",
      );
      const pending = worker.runOnce();
      await ready.promise;
      await db.sql`UPDATE agent_runs SET next_step_at=now()-interval '1 second' WHERE id=${run.runId}`;
      const stale = await pending;
      assert.equal(stale.status, "idle");
      const [stillRunning] =
        await db.sql`SELECT status,cleanup_pending FROM agent_runs WHERE id=${run.runId}`;
      assert.deepEqual(stillRunning, {
        status: "running",
        cleanup_pending: true,
      });
      assert.equal(
        (
          await db.sql`SELECT count(*) FROM run_artifacts WHERE run_id=${run.runId}`
        )[0].count,
        "0",
      );

      const recovered = await worker.runOnce();
      assert.equal(recovered.status, "failed");
      const [failed] =
        await db.sql`SELECT status,error_message,cleanup_pending FROM agent_runs WHERE id=${run.runId}`;
      assert.deepEqual(failed, {
        status: "failed",
        error_message:
          "The worker stopped during execution. Retry creates a new attempt.",
        cleanup_pending: false,
      });
      assert.equal(fixture.state.cancels, 1);
      assert.equal(
        (
          await db.sql`SELECT count(*) FROM run_artifacts WHERE run_id=${run.runId}`
        )[0].count,
        "0",
      );
    } finally {
      await closeHarnessDatabase({ ...db, worker });
    }
  },
);

test(
  "unconfirmed cleanup blocks redispatch until a later cleanup confirmation",
  { timeout: 45_000 },
  async () => {
    const db = await openHarnessDatabase("momentum_cleanup_hold");
    const fixture = adapter("fixture-cleanup-hold", "must not dispatch");
    fixture.cancel = async () => {
      fixture.state.cancels += 1;
      throw new Error("runner did not confirm abort");
    };
    const worker = createWorker(
      db.database.href,
      new HarnessRegistry([fixture]),
    );
    try {
      const run = await seed(
        db.sql,
        db.agentId,
        fixture.descriptor.id,
        "cleanup-hold",
        "running",
        {
          nativeSessionId: "ses-unconfirmed",
          executionKey: randomUUID(),
          cleanupPending: true,
        },
      );
      await worker.runOnce();
      const blocked = await waitFor(
        db.sql,
        run.runId,
        (row) => row.status === "blocked",
      );
      assert.equal(blocked.cleanup_pending, true);
      assert.equal(fixture.state.starts, 0);
      assert.equal(fixture.state.executes, 0);
      await db.sql`UPDATE agent_runs SET next_step_at=now() WHERE id=${run.runId}`;
      await worker.runOnce();
      const held = await waitFor(
        db.sql,
        run.runId,
        (row) => row.status === "blocked" && row.cleanup_pending === true,
      );
      assert.equal(held.cleanup_pending, true);
      assert.equal(fixture.state.starts, 0);
      assert.equal(fixture.state.executes, 0);
      assert.equal(fixture.state.cancels, 2);
    } finally {
      await closeHarnessDatabase({ ...db, worker });
    }
  },
);
