import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { withDisposableDatabase } from "./disposable-database.mjs";
import { buildDraftPrompt } from "../scripts/workstation-executor.mjs";
import { WORKSTATION_RELAY_PROTOCOL } from "../worker-dist/lib/workstation-relay.js";
import {
  appendWorkstationEvent,
  beginWorkstationExecution,
  claimWorkstationRequest,
  confirmWorkstationCleanup,
  enqueueWorkstationRequest,
  finishWorkstationRequest,
  heartbeatWorkstation,
  readAvailability,
  registerWorkstation,
  renewWorkstationLease,
  requestWorkstationCancellation,
} from "../worker-dist/lib/workstation-store.js";
import { HarnessRegistry } from "../worker-dist/worker/adapters/registry.js";
import { WorkstationAdapter } from "../worker-dist/worker/adapters/workstation.js";
import { createWorker } from "../worker-dist/worker/engine.js";

const runnerId = "workstation-test";
const descriptor = {
  id: "fixture",
  name: "Simulated workstation",
  capabilities: ["read_library", "write_draft"],
  simulated: false,
  features: {
    continuation: false,
    toolApprovals: false,
    simulatedApproval: false,
  },
};
const model = "fixture/workstation";
const version = "fixture-1";
process.env.MOMENTUM_ALLOW_RELAY_FIXTURES = "1";

async function withDatabase(action) {
  return withDisposableDatabase(
    "momentum_relay",
    async ({ sql, url, close }) => {
      await registerWorkstation(
        sql,
        runnerId,
        "Fixture PC",
        WORKSTATION_RELAY_PROTOCOL,
        [
          {
            id: descriptor.id,
            capabilities: descriptor.capabilities,
            model,
            version,
            available: true,
          },
        ],
      );
      await action(sql, url);
      await close();
    },
    { sqlOptions: { max: 3, onnotice: () => {} } },
  );
}

test(
  "an unavailable provider keeps its diagnostic and cannot be selected",
  { timeout: 30_000 },
  () =>
    withDatabase(async (sql) => {
      process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE = "1";
      process.env.MOMENTUM_CURSOR_CLI_VERSION = "cursor-fixture-1";
      try {
        const cursor = {
          id: "cursor",
          model: "grok-4.7",
          version: "cursor-fixture-1",
          capabilities: ["read_library", "write_draft"],
          available: true,
        };
        await registerWorkstation(
          sql,
          runnerId,
          "Fixture PC",
          WORKSTATION_RELAY_PROTOCOL,
          [cursor],
        );
        const { runId } = await seed(sql);
        const dispatch = {
          runnerId,
          runId,
          adapterId: cursor.id,
          version: cursor.version,
          model: cursor.model,
          requestId: randomUUID(),
          executionKey: randomUUID(),
          input: { goal: "Synthetic draft" },
        };
        await sql`UPDATE agent_runs SET status='running',adapter_id='cursor',model=${cursor.model},
          harness_version=${cursor.version},execution_key=${dispatch.executionKey},native_session_id=${dispatch.requestId},
          next_step_at=now()+interval '30 seconds' WHERE id=${runId}`;
        await enqueueWorkstationRequest(sql, dispatch);
        await registerWorkstation(
          sql,
          runnerId,
          "Fixture PC",
          WORKSTATION_RELAY_PROTOCOL,
          [{ ...cursor, available: false, reasonCode: "sandbox" }],
        );
        const result = await readAvailability(sql, runnerId, "cursor");
        assert.equal(result.available, false);
        assert.equal(result.reasonCode, "sandbox");
        assert.equal(await claimWorkstationRequest(sql, runnerId), null);
        const [held] =
          await sql`SELECT state,payload,lease_token,result FROM workstation_requests WHERE request_id=${dispatch.requestId}`;
        assert.deepEqual(held, {
          state: "blocked",
          payload: {},
          lease_token: null,
          result: null,
        });
        await assert.rejects(
          enqueueWorkstationRequest(sql, dispatch),
          /model is unavailable/,
        );
      } finally {
        delete process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE;
        delete process.env.MOMENTUM_CURSOR_CLI_VERSION;
      }
    }),
);

async function seed(sql, assignmentPrompt, workflowPrompt) {
  const [{ id: agentId }] =
    await sql`SELECT id FROM agents WHERE template_id='scout'`;
  const questId = randomUUID();
  const runId = randomUUID();
  const scope = {
    goal: "Write a simulated draft.",
    questTitle: "Workstation fixture",
    questNotes: null,
    items: [],
    capabilityIds: ["write_draft"],
    ...(assignmentPrompt ? { assignmentPrompt } : {}),
    ...(workflowPrompt ? { workflowPrompt } : {}),
    companion: {
      name: "Scout",
      role: "Research companion",
      instructions: "Use the supplied scope.",
      specialties: [],
    },
  };
  await sql`INSERT INTO agent_grants(agent_id,capability_id,enabled) VALUES(${agentId},'write_draft',true)
    ON CONFLICT (agent_id,capability_id) DO UPDATE SET enabled=true`;
  await sql`INSERT INTO quests(id,request_id,title,status,created_at,updated_at)
    VALUES(${questId},${randomUUID()},'Workstation fixture','in_progress',now(),now())`;
  await sql`INSERT INTO agent_runs(id,quest_id,agent_id,request_id,scenario,scope,status,adapter_id,model,harness_version)
    VALUES(${runId},${questId},${agentId},${randomUUID()},'draft',${sql.json(scope)},'queued','fixture',${model},${version})`;
  return { questId, runId };
}

const futureRunKind = "unknown_fixture_kind";

async function allowSyntheticFutureRunKind(sql) {
  // Use a probe kind that stays unknown as named roadmap features ship.
  // Only the disposable fixture relaxes the schema to represent that row.
  await sql.unsafe(
    "ALTER TABLE agent_runs DROP CONSTRAINT IF EXISTS agent_runs_run_kind_check",
  );
  await sql.unsafe(
    "ALTER TABLE agent_runs DROP CONSTRAINT IF EXISTS agent_runs_kind_target_check",
  );
}

test(
  "unsupported future runs cannot enter or renew the workstation relay",
  { timeout: 30_000 },
  () =>
    withDatabase(async (sql, url) => {
      await allowSyntheticFutureRunKind(sql);
      const unsupported = await seed(sql);
      const unsupportedRequestId = randomUUID();
      const unsupportedExecutionKey = randomUUID();
      await sql`UPDATE agent_runs SET run_kind=${futureRunKind},status='running',
        execution_key=${unsupportedExecutionKey},native_session_id=${unsupportedRequestId},
        next_step_at=now()+interval '30 seconds' WHERE id=${unsupported.runId}`;
      await sql`INSERT INTO workstation_requests
        (request_id,run_id,execution_key,runner_id,adapter_id,model,runtime_version,payload,state)
        VALUES(${unsupportedRequestId},${unsupported.runId},${unsupportedExecutionKey},${runnerId},
          ${descriptor.id},${model},${version},${sql.json({ goal: "Unsupported future run" })},'queued')`;

      assert.equal(await claimWorkstationRequest(sql, runnerId), null);
      assert.equal(
        (
          await sql`SELECT state FROM workstation_requests WHERE request_id=${unsupportedRequestId}`
        )[0].state,
        "queued",
      );

      const supported = await seed(sql);
      const worker = createWorker(url);
      try {
        assert.deepEqual(await worker.runOnce(), {
          processed: false,
          status: "idle",
        });
        const [known] =
          await sql`SELECT status FROM agent_runs WHERE id=${supported.runId}`;
        assert.equal(known.status, "queued");
      } finally {
        await worker.sql.end({ timeout: 5 });
      }
      await sql`UPDATE agent_runs SET status='cancelled',finished_at=now()
        WHERE id=${unsupported.runId}`;
      const supportedRequestId = randomUUID();
      const supportedExecutionKey = randomUUID();
      await sql`UPDATE agent_runs SET status='running',execution_key=${supportedExecutionKey},
        native_session_id=${supportedRequestId},next_step_at=now()+interval '30 seconds'
        WHERE id=${supported.runId}`;
      await enqueueWorkstationRequest(sql, {
        runnerId,
        runId: supported.runId,
        executionKey: supportedExecutionKey,
        adapterId: descriptor.id,
        model,
        version,
        requestId: supportedRequestId,
        input: { goal: "Supported quest" },
      });
      const supportedDispatch = await claimWorkstationRequest(sql, runnerId);
      assert.equal(supportedDispatch?.runId, supported.runId);
      await requestWorkstationCancellation(sql, supportedRequestId);
      await sql`UPDATE agent_runs SET status='cancelled',finished_at=now()
        WHERE id=${supported.runId}`;

      const stale = await seed(sql);
      const staleRequestId = randomUUID();
      const staleExecutionKey = randomUUID();
      const staleLeaseToken = randomUUID();
      await sql`UPDATE agent_runs SET run_kind=${futureRunKind},status='running',
        execution_key=${staleExecutionKey},native_session_id=${staleRequestId},
        next_step_at=now()+interval '30 seconds' WHERE id=${stale.runId}`;
      await sql`INSERT INTO workstation_requests
        (request_id,run_id,execution_key,runner_id,adapter_id,model,runtime_version,payload,state,lease_token,lease_expires_at)
        VALUES(${staleRequestId},${stale.runId},${staleExecutionKey},${runnerId},${descriptor.id},${model},${version},
          ${sql.json({ goal: "Unsupported stale lease" })},'leased',${staleLeaseToken},now()+interval '30 seconds')`;
      const staleLease = {
        requestId: staleRequestId,
        runId: stale.runId,
        executionKey: staleExecutionKey,
        leaseToken: staleLeaseToken,
      };
      await assert.rejects(
        renewWorkstationLease(sql, runnerId, staleLease),
        /lease/,
      );
      await assert.rejects(
        finishWorkstationRequest(sql, runnerId, {
          ...staleLease,
          status: "completed",
          artifactBody: "Should never be accepted",
        }),
        /lease/,
      );
      assert.equal(
        (
          await sql`SELECT state FROM workstation_requests WHERE request_id=${staleRequestId}`
        )[0].state,
        "leased",
      );
    }),
);

test(
  "rollback worker waits on an unsupported cleanup fence before supported work",
  { timeout: 30_000 },
  () =>
    withDatabase(async (sql, url) => {
      await allowSyntheticFutureRunKind(sql);
      const supported = await seed(sql);
      const supportedExecutionKey = randomUUID();
      const supportedRequestId = randomUUID();
      await sql`UPDATE agent_runs SET status='running',execution_key=${supportedExecutionKey},
        native_session_id=${supportedRequestId},next_step_at=now()+interval '30 seconds'
        WHERE id=${supported.runId}`;
      await enqueueWorkstationRequest(sql, {
        runnerId,
        runId: supported.runId,
        executionKey: supportedExecutionKey,
        adapterId: descriptor.id,
        model,
        version,
        requestId: supportedRequestId,
        input: { goal: "Supported fenced quest" },
      });
      const future = await seed(sql);
      await sql`UPDATE agent_runs SET run_kind=${futureRunKind},status='failed',cleanup_pending=true,
        native_session_id=${randomUUID()},next_step_at=now(),updated_at=now()
        WHERE id=${future.runId}`;

      const worker = createWorker(url, new HarnessRegistry([]));
      try {
        await sql`UPDATE agent_runs SET next_step_at=now()-interval '1 second'
          WHERE id=${supported.runId}`;
        assert.deepEqual(await worker.runOnce(), {
          processed: false,
          status: "idle",
        });
        await sql`UPDATE agent_runs SET next_step_at=now()+interval '30 seconds'
          WHERE id=${supported.runId}`;
        assert.equal(await claimWorkstationRequest(sql, runnerId), null);
        const [supportedRow] =
          await sql`SELECT status,next_step,version FROM agent_runs WHERE id=${supported.runId}`;
        assert.deepEqual(supportedRow, {
          status: "running",
          next_step: 0,
          version: 1,
        });
        const [futureRow] =
          await sql`SELECT status,next_step,version,cleanup_pending FROM agent_runs WHERE id=${future.runId}`;
        assert.deepEqual(futureRow, {
          status: "failed",
          next_step: 0,
          version: 1,
          cleanup_pending: true,
        });
        const events =
          await sql`SELECT id FROM run_events WHERE run_id IN (${supported.runId},${future.runId})`;
        assert.equal(events.length, 0);
        const relay =
          await sql`SELECT id FROM workstation_requests WHERE run_id IN (${supported.runId},${future.runId})`;
        assert.equal(relay.length, 1);
        assert.equal(
          (
            await sql`SELECT state FROM workstation_requests WHERE request_id=${supportedRequestId}`
          )[0].state,
          "queued",
        );
      } finally {
        await worker.sql.end({ timeout: 5 });
      }
    }),
);

async function waitForDispatch(sql) {
  for (let i = 0; i < 80; i++) {
    const dispatch = await claimWorkstationRequest(sql, runnerId);
    if (dispatch) return dispatch;
    await delay(50);
  }
  assert.fail("The worker did not produce a dispatch.");
}

test(
  "a workstation fixture reaches one canonical review and clears its relay payload",
  { timeout: 30_000 },
  () =>
    withDatabase(async (sql, url) => {
      const { questId, runId } = await seed(sql, undefined, {
        key: "quest-assignment",
        body: "{{companion_name}} will draft {{quest_title}}.\n\n{{context}}\n\nReview requested.",
        version: 3,
        source: "owner",
      });
      const adapter = new WorkstationAdapter(
        descriptor,
        sql,
        runnerId,
        model,
        version,
      );
      await sql`UPDATE workstation_runners SET protocol_version='1' WHERE runner_id=${runnerId}`;
      assert.equal(
        (await adapter.check(AbortSignal.timeout(1000))).available,
        false,
      );
      await sql`UPDATE workstation_runners SET protocol_version=${WORKSTATION_RELAY_PROTOCOL} WHERE runner_id=${runnerId}`;
      assert.equal(
        (
          await new WorkstationAdapter(
            descriptor,
            sql,
            runnerId,
            "fixture/other",
            version,
          ).check(AbortSignal.timeout(1000))
        ).available,
        false,
      );
      const worker = createWorker(url, new HarnessRegistry([adapter]));
      const stop = new AbortController();
      const active = worker.runOnce(stop.signal);
      try {
        const dispatch = await waitForDispatch(sql);
        assert.equal(dispatch.runId, runId);
        assert.equal(await claimWorkstationRequest(sql, runnerId), null);
        assert.deepEqual(Object.keys(dispatch.input).sort(), [
          "assignmentPromptParts",
          "companion",
          "goal",
          "notes",
          "sources",
          "title",
        ]);
        const [, template, context, end] = buildDraftPrompt(
          dispatch.input,
        ).split("\n\n");
        assert.equal(template, "Scout will draft Workstation fixture.");
        assert.equal(JSON.parse(context).goal, "Write a simulated draft.");
        assert.equal(end, "Review requested.");
        await renewWorkstationLease(sql, runnerId, dispatch);
        const started = { ...dispatch, sequence: 0, type: "started" };
        assert.equal(
          (await appendWorkstationEvent(sql, runnerId, started)).duplicate,
          false,
        );
        assert.equal(
          (await appendWorkstationEvent(sql, runnerId, started)).duplicate,
          true,
        );
        await appendWorkstationEvent(sql, runnerId, {
          ...dispatch,
          sequence: 1,
          type: "finished",
        });
        const result = {
          ...dispatch,
          status: "completed",
          artifactBody: "Simulated workstation draft.",
        };
        await finishWorkstationRequest(sql, runnerId, result);
        await assert.rejects(
          finishWorkstationRequest(sql, runnerId, result),
          /lease/,
        );
        assert.equal((await active).status, "completed");
        const [run] =
          await sql`SELECT status,review_state FROM agent_runs WHERE id=${runId}`;
        assert.deepEqual(run, { status: "completed", review_state: "pending" });
        const [quest] =
          await sql`SELECT status FROM quests WHERE id=${questId}`;
        assert.equal(quest.status, "review");
        const drafts =
          await sql`SELECT body FROM run_artifacts WHERE run_id=${runId}`;
        assert.equal(drafts.length, 1);
        assert.equal(drafts[0].body, result.artifactBody);
        const [relay] =
          await sql`SELECT payload,result FROM workstation_requests WHERE run_id=${runId}`;
        assert.deepEqual(relay, { payload: {}, result: null });
      } finally {
        stop.abort();
        await active;
        await worker.sql.end({ timeout: 5 });
      }
    }),
);

test(
  "native dispatches fence startup, results, and a lost claim response",
  { timeout: 30_000 },
  () =>
    withDatabase(async (sql) => {
      process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE = "1";
      process.env.MOMENTUM_CODEX_CLI_VERSION = "native-fixture-1";
      const native = {
        id: "codex",
        model: "gpt-6-luna",
        version: "native-fixture-1",
        available: true,
        capabilities: ["read_library", "write_draft"],
      };
      await registerWorkstation(
        sql,
        runnerId,
        "Fixture PC",
        WORKSTATION_RELAY_PROTOCOL,
        [native],
      );
      try {
        const { runId } = await seed(sql);
        const requestId = randomUUID();
        const executionKey = randomUUID();
        await sql`UPDATE agent_runs SET adapter_id=${native.id},model=${native.model},harness_version=${native.version},
        status='running',native_session_id=${requestId},execution_key=${executionKey},next_step_at=now()+interval '20 seconds'
        WHERE id=${runId}`;
        await enqueueWorkstationRequest(sql, {
          requestId,
          runId,
          executionKey,
          runnerId,
          adapterId: native.id,
          model: native.model,
          version: native.version,
          input: { goal: "Synthetic draft" },
        });
        const lease = await waitForDispatch(sql);
        await assert.rejects(
          appendWorkstationEvent(sql, runnerId, {
            ...lease,
            sequence: 0,
            type: "started",
          }),
          /not begun/,
        );
        await requestWorkstationCancellation(sql, requestId);
        await assert.rejects(
          beginWorkstationExecution(sql, runnerId, lease),
          /lease/,
        );
        assert.equal(
          (
            await sql`SELECT state FROM workstation_requests WHERE request_id=${requestId}`
          )[0].state,
          "cancelled",
        );

        await sql`UPDATE workstation_requests SET state='queued' WHERE request_id=${requestId}`;
        const started = await waitForDispatch(sql);
        await beginWorkstationExecution(sql, runnerId, started);
        await assert.rejects(
          beginWorkstationExecution(sql, runnerId, started),
          /already began/,
        );
        await assert.rejects(
          finishWorkstationRequest(sql, runnerId, {
            ...started,
            status: "completed",
            artifactBody: "Synthetic draft",
          }),
          /verified execution events/,
        );
        await registerWorkstation(
          sql,
          runnerId,
          "Fixture PC",
          WORKSTATION_RELAY_PROTOCOL,
          [],
        );
        await assert.rejects(
          renewWorkstationLease(sql, runnerId, started),
          /lease/,
        );
        await requestWorkstationCancellation(sql, requestId);
        assert.equal(
          (
            await sql`SELECT state FROM workstation_requests WHERE request_id=${requestId}`
          )[0].state,
          "cancel_requested",
        );
        await assert.rejects(
          confirmWorkstationCleanup(sql, runnerId, {
            ...started,
            runId: randomUUID(),
          }),
          /no longer valid/,
        );
        await confirmWorkstationCleanup(sql, runnerId, started);
      } finally {
        delete process.env.MOMENTUM_ENABLE_WORKSTATION_NATIVE;
        delete process.env.MOMENTUM_CODEX_CLI_VERSION;
      }
    }),
);

test(
  "recovers a durable finished draft after the worker stops before settlement",
  { timeout: 30_000 },
  () =>
    withDatabase(async (sql, url) => {
      const { runId } = await seed(sql);
      const executionKey = randomUUID();
      const requestId = randomUUID();
      await sql`UPDATE agent_runs SET status='running',execution_key=${executionKey},native_session_id=${requestId},
      cleanup_pending=true,next_step_at=now()+interval '15 seconds' WHERE id=${runId}`;
      await enqueueWorkstationRequest(sql, {
        requestId,
        runId,
        executionKey,
        runnerId,
        adapterId: descriptor.id,
        model,
        version,
        input: { goal: "Fixture" },
      });
      const dispatch = await waitForDispatch(sql);
      await appendWorkstationEvent(sql, runnerId, {
        ...dispatch,
        sequence: 0,
        type: "started",
      });
      await appendWorkstationEvent(sql, runnerId, {
        ...dispatch,
        sequence: 1,
        type: "finished",
      });
      await finishWorkstationRequest(sql, runnerId, {
        ...dispatch,
        status: "completed",
        artifactBody: "Durable draft.",
      });
      await sql`UPDATE agent_runs SET next_step_at=now()-interval '1 second' WHERE id=${runId}`;
      const adapter = new WorkstationAdapter(
        descriptor,
        sql,
        runnerId,
        model,
        version,
      );
      const restarted = createWorker(url, new HarnessRegistry([adapter]));
      try {
        assert.equal((await restarted.runOnce()).status, "completed");
        await restarted.runOnce();
        const drafts =
          await sql`SELECT body FROM run_artifacts WHERE run_id=${runId}`;
        assert.deepEqual([...drafts], [{ body: "Durable draft." }]);
        const [relay] =
          await sql`SELECT result FROM workstation_requests WHERE run_id=${runId}`;
        assert.equal(relay.result, null);
      } finally {
        await restarted.sql.end({ timeout: 5 });
      }
    }),
);

test(
  "a stale canonical fence rejects renewal and results but permits confirmed cleanup",
  { timeout: 30_000 },
  () =>
    withDatabase(async (sql) => {
      const { runId } = await seed(sql);
      const executionKey = randomUUID();
      const requestId = randomUUID();
      await sql`UPDATE agent_runs SET status='running',execution_key=${executionKey},native_session_id=${requestId},
      next_step_at=now()+interval '15 seconds' WHERE id=${runId}`;
      await enqueueWorkstationRequest(sql, {
        requestId,
        runId,
        executionKey,
        runnerId,
        adapterId: descriptor.id,
        model,
        version,
        input: { goal: "Fixture" },
      });
      const dispatch = await waitForDispatch(sql);
      await sql`UPDATE agent_runs SET execution_key=${randomUUID()} WHERE id=${runId}`;
      await assert.rejects(
        renewWorkstationLease(sql, runnerId, dispatch),
        /lease/,
      );
      await assert.rejects(
        finishWorkstationRequest(sql, runnerId, {
          ...dispatch,
          status: "completed",
          artifactBody: "Stale result",
        }),
        /lease/,
      );
      await requestWorkstationCancellation(sql, requestId);
      await confirmWorkstationCleanup(sql, runnerId, dispatch);
      await confirmWorkstationCleanup(sql, runnerId, dispatch);
      const [row] =
        await sql`SELECT state,result FROM workstation_requests WHERE request_id=${requestId}`;
      assert.deepEqual(row, { state: "cancelled", result: null });
      assert.equal(
        (await sql`SELECT id FROM run_artifacts WHERE run_id=${runId}`).length,
        0,
      );
    }),
);

test(
  "an expired workstation lease rejects late delivery until cleanup is confirmed",
  { timeout: 30_000 },
  () =>
    withDatabase(async (sql, url) => {
      const { runId } = await seed(sql);
      const adapter = new WorkstationAdapter(
        descriptor,
        sql,
        runnerId,
        model,
        version,
      );
      const worker = createWorker(url, new HarnessRegistry([adapter]));
      const stop = new AbortController();
      const active = worker.runOnce(stop.signal);
      try {
        const dispatch = await waitForDispatch(sql);
        const { requestId } = dispatch;
        await beginWorkstationExecution(sql, runnerId, dispatch);
        await appendWorkstationEvent(sql, runnerId, {
          ...dispatch,
          sequence: 0,
          type: "started",
        });
        await sql`UPDATE workstation_requests SET lease_expires_at=now()-interval '1 second'
          WHERE request_id=${requestId}`;
        await assert.rejects(
          renewWorkstationLease(sql, runnerId, dispatch),
          /lease/,
        );
        await assert.rejects(
          appendWorkstationEvent(sql, runnerId, {
            ...dispatch,
            sequence: 1,
            type: "finished",
          }),
          /lease/,
        );
        await assert.rejects(
          finishWorkstationRequest(sql, runnerId, {
            ...dispatch,
            status: "completed",
            artifactBody: "Late draft",
          }),
          /lease/,
        );
        assert.equal((await active).status, "blocked");
        const [held] =
          await sql`SELECT cleanup_pending,error_message FROM agent_runs WHERE id=${runId}`;
        assert.equal(held.cleanup_pending, true);
        assert.match(held.error_message, /lease expired.*outcome is unknown/i);
        assert.equal(await heartbeatWorkstation(sql, runnerId), requestId);
        assert.equal(await claimWorkstationRequest(sql, runnerId), null);

        await confirmWorkstationCleanup(sql, runnerId, dispatch);
        await sql`UPDATE agent_runs SET next_step_at=now() WHERE id=${runId}`;
        await worker.runOnce();
        const [released] =
          await sql`SELECT status,cleanup_pending FROM agent_runs WHERE id=${runId}`;
        assert.deepEqual(released, {
          status: "blocked",
          cleanup_pending: false,
        });
        await assert.rejects(
          finishWorkstationRequest(sql, runnerId, {
            ...dispatch,
            status: "completed",
            artifactBody: "Late draft after cleanup",
          }),
          /lease/,
        );
        assert.equal(await claimWorkstationRequest(sql, runnerId), null);
        assert.equal(
          (await sql`SELECT id FROM workstation_requests WHERE run_id=${runId}`)
            .length,
          1,
        );
        assert.equal(
          (await sql`SELECT id FROM run_artifacts WHERE run_id=${runId}`)
            .length,
          0,
        );
      } finally {
        stop.abort();
        await active;
        await worker.sql.end();
      }
    }),
);
