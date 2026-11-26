import assert from "node:assert/strict";
import { execFile, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import postgres from "postgres";
import { HarnessFailure } from "../worker-dist/worker/adapters/contract.js";
import { HarnessRegistry } from "../worker-dist/worker/adapters/registry.js";
import { createWorker } from "../worker-dist/worker/engine.js";

const execute = promisify(execFile);
const workerPath = fileURLToPath(
  new URL("../worker-dist/worker/main.js", import.meta.url),
);

async function waitFor(read, expected) {
  let value;
  for (let attempt = 0; attempt < 150; attempt++) {
    value = await read();
    if (expected(value)) return value;
    await delay(100);
  }
  assert.fail(
    "Timed out waiting for a committed worker state. Last: " +
      JSON.stringify({
        status: value?.status,
        step: value?.next_step,
        error: value?.error_message,
      }),
  );
}

test(
  "worker resumes committed steps and honors approval and live grant checks",
  { timeout: 75_000 },
  async () => {
    assert.ok(
      process.env.TEST_DATABASE_URL,
      "Use a disposable PostgreSQL server with database creation privileges.",
    );
    const adminUrl = new URL(process.env.TEST_DATABASE_URL);
    const name = "momentum_worker_test_" + randomUUID().replaceAll("-", "");
    const database = new URL(adminUrl);
    database.pathname = "/" + name;
    const admin = postgres(adminUrl.href, { max: 1, onnotice: () => {} });
    const sql = postgres(database.href, { max: 2, prepare: false });
    const env = { ...process.env, DATABASE_URL: database.href };
    let created = false;
    let worker;
    async function stop(signal) {
      if (!worker || worker.exitCode !== null || worker.signalCode !== null)
        return;
      const exited = once(worker, "exit");
      worker.kill(signal);
      await exited;
    }
    function start() {
      worker = fork(workerPath, [], {
        env,
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      });
    }

    try {
      await admin.unsafe("CREATE DATABASE " + name);
      created = true;
      await execute(process.execPath, ["scripts/migrate.mjs"], {
        env,
        windowsHide: true,
      });
      const [{ id: agentId }] =
        await sql`SELECT id FROM agents WHERE template_id='scout'`;
      await sql`INSERT INTO agent_grants(agent_id,capability_id,enabled) VALUES (${agentId},'write_draft',true)`;
      const projectId = randomUUID();
      await sql`INSERT INTO projects(id,request_id,name,state,created_at,updated_at)
      VALUES(${projectId},${randomUUID()},'Worker lifecycle','active',now(),now())`;

      async function seedRun() {
        const runId = randomUUID();
        const questId = randomUUID();
        await sql`INSERT INTO quests(id,request_id,project_id,title,status,created_at,updated_at)
        VALUES(${questId},${randomUUID()},${projectId},'A simulated quest','in_progress',now(),now())`;
        await sql`INSERT INTO agent_runs(id,quest_id,agent_id,request_id,scenario,status,scope)
        VALUES(${runId},${questId},${agentId},${randomUUID()},'approval','queued',
        ${JSON.stringify({ goal: "Write an outline", questTitle: "A simulated quest", questNotes: null, items: [], capabilityIds: ["write_draft"] })}::text::jsonb)`;
        return { runId, questId };
      }
      const readRun = async (runId) =>
        (await sql`SELECT * FROM agent_runs WHERE id=${runId}`)[0];
      async function approve(runId) {
        await sql.begin(async (tx) => {
          await tx`UPDATE run_approvals SET status='approved',decided_at=now() WHERE run_id=${runId}`;
          await tx`UPDATE agent_runs SET status='queued',next_step_at=now(),version=version+1 WHERE id=${runId}`;
        });
      }

      const { runId, questId } = await seedRun();
      start();
      await waitFor(
        () => readRun(runId),
        (row) => row.status === "running" && row.next_step === 1,
      );
      await stop("SIGKILL");
      const checkpoint = await readRun(runId);
      assert.equal(checkpoint.next_step, 1);
      assert.equal(checkpoint.status, "running");
      start();
      await waitFor(
        () => readRun(runId),
        (row) => row.status === "awaiting_approval",
      );
      const [proposal] =
        await sql`SELECT id FROM run_approvals WHERE run_id=${runId}`;
      await stop("SIGKILL");
      const healthArgs = [workerPath, "--health", "--require-opencode"];
      const healthEnv = {
        env: { ...env, MOMENTUM_OPENCODE_MODEL: "momentum/draft" },
        windowsHide: true,
      };
      const hostedHealthEnv = {
        ...healthEnv,
        env: {
          ...env,
          MOMENTUM_OPENCODE_MODEL: "opencode-go/deepseek-v4.1-flash",
        },
      };
      await assert.rejects(execute(process.execPath, healthArgs, healthEnv));
      await sql`UPDATE worker_heartbeat
        SET checked_at=now(),harnesses='[{"id":"opencode","available":true}]'::jsonb
        WHERE id=1`;
      await execute(process.execPath, healthArgs, healthEnv);
      await assert.rejects(
        execute(process.execPath, healthArgs, hostedHealthEnv),
      );
      await sql`UPDATE worker_heartbeat
        SET checked_at=now(),harnesses='[{"id":"opencode-go","available":true}]'::jsonb
        WHERE id=1`;
      await execute(process.execPath, healthArgs, hostedHealthEnv);
      await assert.rejects(execute(process.execPath, healthArgs, healthEnv));
      await sql`UPDATE worker_heartbeat SET checked_at=now()-interval '13 seconds' WHERE id=1`;
      await assert.rejects(
        execute(process.execPath, healthArgs, hostedHealthEnv),
      );
      await sql`UPDATE worker_heartbeat SET checked_at=now(),harnesses='[]'::jsonb WHERE id=1`;
      start();
      await execute(process.execPath, [workerPath, "--health"], {
        env,
        windowsHide: true,
      });
      assert.equal((await readRun(runId)).status, "awaiting_approval");
      assert.equal(
        (await sql`SELECT id FROM run_approvals WHERE run_id=${runId}`)[0].id,
        proposal.id,
      );
      assert.equal(
        (await sql`SELECT id FROM run_artifacts WHERE run_id=${runId}`).length,
        0,
      );

      await approve(runId);
      const finished = await waitFor(
        () => readRun(runId),
        (row) => row.status === "completed",
      );
      assert.equal(finished.id, runId);
      assert.equal(finished.review_state, "pending");
      assert.equal(
        (await sql`SELECT status FROM quests WHERE id=${questId}`)[0].status,
        "review",
      );
      const events =
        await sql`SELECT type FROM run_events WHERE run_id=${runId} ORDER BY sequence`;
      assert.deepEqual(
        events.map(({ type }) => type),
        [
          "run_started",
          "checkpoint",
          "approval_requested",
          "simulation_completed",
        ],
      );
      const artifacts =
        await sql`SELECT body,checksum FROM run_artifacts WHERE run_id=${runId}`;
      assert.equal(artifacts.length, 1);
      assert.match(artifacts[0].body, /Simulated Momentum draft/);
      assert.match(artifacts[0].checksum, /^[a-f0-9]{64}$/);

      const revoked = await seedRun();
      await waitFor(
        () => readRun(revoked.runId),
        (row) => row.status === "awaiting_approval",
      );
      await sql`UPDATE agent_grants SET enabled=false WHERE agent_id=${agentId} AND capability_id='write_draft'`;
      await approve(revoked.runId);
      const failed = await waitFor(
        () => readRun(revoked.runId),
        (row) => row.status === "failed",
      );
      assert.match(failed.error_message, /not granted/);
      assert.equal(
        (await sql`SELECT id FROM run_artifacts WHERE run_id=${revoked.runId}`)
          .length,
        0,
      );
      assert.equal(
        (await sql`SELECT status FROM quests WHERE id=${revoked.questId}`)[0]
          .status,
        "ready",
      );
    } finally {
      await stop("SIGTERM");
      await sql.end({ timeout: 5 });
      if (created)
        await admin.unsafe("DROP DATABASE " + name + " WITH (FORCE)");
      await admin.end({ timeout: 5 });
    }
  },
);

test(
  "mock adapter-declared statuses settle at both adapter boundaries and the next job runs",
  { timeout: 60_000 },
  async () => {
    assert.ok(process.env.TEST_DATABASE_URL);
    const adminUrl = new URL(process.env.TEST_DATABASE_URL);
    const name = "momentum_mock_statuses_" + randomUUID().replaceAll("-", "");
    const database = new URL(adminUrl);
    database.pathname = "/" + name;
    const admin = postgres(adminUrl.href, { max: 1, onnotice: () => {} });
    const sql = postgres(database.href, { max: 2, prepare: false });
    let created = false;
    try {
      await admin.unsafe("CREATE DATABASE " + name);
      created = true;
      await execute(process.execPath, ["scripts/migrate.mjs"], {
        env: { ...process.env, DATABASE_URL: database.href },
        windowsHide: true,
      });
      const [{ id: agentId }] =
        await sql`SELECT id FROM agents WHERE template_id='scout'`;
      await sql`INSERT INTO agent_grants(agent_id,capability_id,enabled)
        VALUES(${agentId},'write_draft',true)`;
      const state = { phase: "start", status: "failed" };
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
      let worker = createWorker(database.href, new HarnessRegistry([fixture]));
      const seed = async (suffix) => {
        const projectId = randomUUID();
        const questId = randomUUID();
        const runId = randomUUID();
        await sql`INSERT INTO projects(id,request_id,name,state,created_at,updated_at)
          VALUES(${projectId},${randomUUID()},${`Status ${suffix}`},'active',now(),now())`;
        await sql`INSERT INTO quests(id,request_id,project_id,title,status,created_at,updated_at)
          VALUES(${questId},${randomUUID()},${projectId},${`Status quest ${suffix}`},'in_progress',now(),now())`;
        await sql`INSERT INTO agent_runs(id,quest_id,agent_id,request_id,scenario,status,scope,adapter_id)
          VALUES(${runId},${questId},${agentId},${randomUUID()},'draft','queued',
          ${JSON.stringify({ goal: "Draft", questTitle: `Status quest ${suffix}`, questNotes: null, items: [], capabilityIds: ["write_draft"], companion: { name: "Scout", role: "Research", instructions: "Use only supplied context.", specialties: [] } })}::text::jsonb,'mock')`;
        return { questId, runId };
      };
      try {
        let healthy;
        for (const phase of ["start", "execute"]) {
          for (const status of ["failed", "blocked", "cancelled"]) {
            state.phase = phase;
            state.status = status;
            const run = await seed(`${phase}-${status}`);
            await worker.runOnce();
            await sql`UPDATE agent_runs SET next_step_at=now() WHERE id=${run.runId}`;
            await sql`INSERT INTO run_approvals(id,run_id,action,target,status)
              VALUES(${randomUUID()},${run.runId},'Fixture approval','Local draft','pending')`;
            if (phase === "execute" && status === "cancelled")
              healthy = await seed("healthy");
            const result = await worker.runOnce();
            assert.equal(result.status, status);
            const [approval] =
              await sql`SELECT status FROM run_approvals WHERE run_id=${run.runId}`;
            assert.equal(approval.status, "cancelled");
            const [row] =
              await sql`SELECT status,error_message FROM agent_runs WHERE id=${run.runId}`;
            assert.deepEqual(row, {
              status,
              error_message: `${phase} ${status}`,
            });
            assert.equal(
              (await sql`SELECT status FROM quests WHERE id=${run.questId}`)[0]
                .status,
              "ready",
            );
            assert.equal(
              (
                await sql`SELECT count(*) FROM run_events WHERE run_id=${run.runId} AND type=${`simulation_${status}`}`
              )[0].count,
              "1",
            );
            assert.equal(
              (
                await sql`SELECT id FROM run_artifacts WHERE run_id=${run.runId}`
              ).length,
              0,
            );
          }
        }
        state.phase = "healthy";
        assert.ok(healthy);
        await worker.sql.end({ timeout: 5 });
        worker = createWorker(database.href, new HarnessRegistry([fixture]));
        await worker.runOnce();
        await sql`UPDATE agent_runs SET next_step_at=now() WHERE id=${healthy.runId}`;
        assert.equal((await worker.runOnce()).status, "completed");
        assert.equal(
          (
            await sql`SELECT status FROM agent_runs WHERE id=${healthy.runId}`
          )[0].status,
          "completed",
        );
      } finally {
        await worker.sql.end({ timeout: 5 });
      }
    } finally {
      await sql.end({ timeout: 5 });
      if (created)
        await admin.unsafe("DROP DATABASE " + name + " WITH (FORCE)");
      await admin.end({ timeout: 5 });
    }
  },
);
