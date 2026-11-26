import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createDisposableDatabase } from "./disposable-database.mjs";
import { HarnessRegistry } from "../worker-dist/worker/adapters/registry.js";
import { createWorker } from "../worker-dist/worker/engine.js";
import { MockAdapter } from "../worker-dist/worker/adapters/mock.js";

function adapter(id, body) {
  const state = { starts: 0, executes: 0, cancels: 0 };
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
