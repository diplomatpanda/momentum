import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { test } from "node:test";
import postgres from "postgres";
import { HarnessRegistry } from "../worker-dist/worker/adapters/registry.js";
import { createWorker } from "../worker-dist/worker/engine.js";

const execute = promisify(execFile);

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
  await sql`INSERT INTO agent_runs(id,quest_id,agent_id,request_id,scenario,status,scope,adapter_id,model,harness_version,native_session_id,execution_key,cleanup_pending,next_step_at)
    VALUES(${runId},${questId},${agentId},${randomUUID()},'draft',${status},${JSON.stringify(scope())}::text::jsonb,
      ${adapterId},${`fixture/${adapterId}`},'fixture-1',${options.nativeSessionId ?? null},${options.executionKey ?? null},${options.cleanupPending ?? false},${options.nextStepAt ?? new Date()})`;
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
  assert.ok(process.env.TEST_DATABASE_URL);
  const adminUrl = new URL(process.env.TEST_DATABASE_URL);
  const name = `${prefix}_${randomUUID().replaceAll("-", "")}`;
  const database = new URL(adminUrl);
  database.pathname = `/${name}`;
  const admin = postgres(adminUrl.href, { max: 1, onnotice: () => {} });
  const sql = postgres(database.href, { max: 2, prepare: false });
  await admin.unsafe(`CREATE DATABASE ${name}`);
  await execute(process.execPath, ["scripts/migrate.mjs"], {
    env: { ...process.env, DATABASE_URL: database.href },
    windowsHide: true,
  });
  const [{ id: agentId }] =
    await sql`SELECT id FROM agents WHERE template_id='scout'`;
  await sql`INSERT INTO agent_grants(agent_id,capability_id,enabled) VALUES(${agentId},'write_draft',true)`;
  return { admin, sql, database, agentId, name };
}

async function closeHarnessDatabase({ admin, sql, name, worker }) {
  await worker?.sql.end({ timeout: 5 });
  await sql.end({ timeout: 5 });
  await admin.unsafe(`DROP DATABASE ${name} WITH (FORCE)`);
  await admin.end({ timeout: 5 });
}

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
    assert.ok(
      process.env.TEST_DATABASE_URL,
      "Set TEST_DATABASE_URL to a disposable PostgreSQL instance.",
    );
    const adminUrl = new URL(process.env.TEST_DATABASE_URL);
    const name = `momentum_harness_${randomUUID().replaceAll("-", "")}`;
    const database = new URL(adminUrl);
    database.pathname = `/${name}`;
    const admin = postgres(adminUrl.href, { max: 1, onnotice: () => {} });
    const sql = postgres(database.href, { max: 2, prepare: false });
    let created = false;
    try {
      await admin.unsafe(`CREATE DATABASE ${name}`);
      created = true;
      await execute(process.execPath, ["scripts/migrate.mjs"], {
        env: { ...process.env, DATABASE_URL: database.href },
        windowsHide: true,
      });
      const [{ id: agentId }] =
        await sql`SELECT id FROM agents WHERE template_id='scout'`;
      await sql`INSERT INTO agent_grants(agent_id,capability_id,enabled) VALUES(${agentId},'write_draft',true)`;
      const first = adapter("fixture-one", "first adapter result");
      const second = adapter("codex", "Codex compatibility fixture result");
      const registry = new HarnessRegistry([first, second]);
      const worker = createWorker(database.href, registry);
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
      await worker.sql.end({ timeout: 5 });
    } finally {
      await sql.end({ timeout: 5 });
      if (created) await admin.unsafe(`DROP DATABASE ${name} WITH (FORCE)`);
      await admin.end({ timeout: 5 });
    }
  },
);

test(
  "revoking equipment during a run interrupts the adapter before another result can be saved",
  { timeout: 45_000 },
  async () => {
    assert.ok(process.env.TEST_DATABASE_URL);
    const adminUrl = new URL(process.env.TEST_DATABASE_URL);
    const name = `momentum_revocation_${randomUUID().replaceAll("-", "")}`;
    const database = new URL(adminUrl);
    database.pathname = `/${name}`;
    const admin = postgres(adminUrl.href, { max: 1, onnotice: () => {} });
    const sql = postgres(database.href, { max: 1, prepare: false });
    let created = false;
    let worker;
    try {
      await admin.unsafe(`CREATE DATABASE ${name}`);
      created = true;
      await execute(process.execPath, ["scripts/migrate.mjs"], {
        env: { ...process.env, DATABASE_URL: database.href },
        windowsHide: true,
      });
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
      worker = createWorker(database.href, new HarnessRegistry([fixture]));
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
      await worker?.sql.end({ timeout: 5 });
      await sql.end({ timeout: 5 });
      if (created) await admin.unsafe(`DROP DATABASE ${name} WITH (FORCE)`);
      await admin.end({ timeout: 5 });
    }
  },
);

test(
  "recovery of a leased run cleans the native session without redispatch",
  { timeout: 45_000 },
  async () => {
    assert.ok(
      process.env.TEST_DATABASE_URL,
      "Set TEST_DATABASE_URL to a disposable PostgreSQL instance.",
    );
    const adminUrl = new URL(process.env.TEST_DATABASE_URL);
    const name = `momentum_recovery_${randomUUID().replaceAll("-", "")}`;
    const database = new URL(adminUrl);
    database.pathname = `/${name}`;
    const admin = postgres(adminUrl.href, { max: 1, onnotice: () => {} });
    const sql = postgres(database.href, { max: 2, prepare: false });
    let created = false;
    try {
      await admin.unsafe(`CREATE DATABASE ${name}`);
      created = true;
      await execute(process.execPath, ["scripts/migrate.mjs"], {
        env: { ...process.env, DATABASE_URL: database.href },
        windowsHide: true,
      });
      const [{ id: agentId }] =
        await sql`SELECT id FROM agents WHERE template_id='scout'`;
      await sql`INSERT INTO agent_grants(agent_id,capability_id,enabled) VALUES(${agentId},'write_draft',true)`;
      const fixture = adapter("fixture-recovery", "must not dispatch");
      const worker = createWorker(
        database.href,
        new HarnessRegistry([fixture]),
      );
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
          nextStepAt: new Date(Date.now() - 1_000),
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
      await worker.sql.end({ timeout: 5 });
    } finally {
      await sql.end({ timeout: 5 });
      if (created) await admin.unsafe(`DROP DATABASE ${name} WITH (FORCE)`);
      await admin.end({ timeout: 5 });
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
  "bounded execution timeout cancels the harness and records a failed run",
  { timeout: 45_000 },
  async () => {
    const db = await openHarnessDatabase("momentum_timeout");
    const fixture = adapter("fixture-timeout", "must not save");
    fixture.execute = async (_session, _input, control) =>
      new Promise((_, reject) =>
        control.signal.addEventListener(
          "abort",
          () => reject(control.signal.reason),
          { once: true },
        ),
      );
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
          nextStepAt: new Date(Date.now() - 1_000),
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
