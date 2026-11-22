import assert from "node:assert/strict";
import { execFile, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { withDisposableDatabase } from "./disposable-database.mjs";

const workerPath = fileURLToPath(
  new URL("../worker-dist/worker/main.js", import.meta.url),
);
const execute = promisify(execFile);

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
    await withDisposableDatabase(
      "momentum_worker_test",
      async ({ sql, url, close }) => {
        const env = { ...process.env, DATABASE_URL: url };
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
          await assert.rejects(
            execute(process.execPath, healthArgs, healthEnv),
          );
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
          await assert.rejects(
            execute(process.execPath, healthArgs, healthEnv),
          );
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
            (await sql`SELECT id FROM run_approvals WHERE run_id=${runId}`)[0]
              .id,
            proposal.id,
          );
          assert.equal(
            (await sql`SELECT id FROM run_artifacts WHERE run_id=${runId}`)
              .length,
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
            (await sql`SELECT status FROM quests WHERE id=${questId}`)[0]
              .status,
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
            (
              await sql`SELECT id FROM run_artifacts WHERE run_id=${revoked.runId}`
            ).length,
            0,
          );
          assert.equal(
            (
              await sql`SELECT status FROM quests WHERE id=${revoked.questId}`
            )[0].status,
            "ready",
          );
        } finally {
          await stop("SIGTERM");
          await close({ resources: worker ? [worker] : [] });
        }
      },
    );
  },
);
