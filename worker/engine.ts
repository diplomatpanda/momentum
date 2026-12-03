import crypto from "node:crypto";
import postgres, { type Sql } from "postgres";
import { HarnessFailure } from "./adapters/contract";
import type { HarnessAdapter } from "./adapters/contract";
import { configuredHarnesses, type HarnessRegistry } from "./adapters/registry";
import { appendEvent, heartbeat } from "./journal";
import {
  claimLive,
  executeClaim,
  type LiveAction,
  type LiveExecutionOptions,
} from "./live-execution";
import { parseScope, scopedPermissions } from "./scope";
import type { RunScope, WorkerResult } from "./types";

// Keep the deployment's existing advisory lock across the migration.
const WORKER_LOCK = "momentum:simulation-worker";
const CURRENT_WORKER_RUN_KINDS = [
  "quest",
  "library_enrichment",
  "assistant_guide",
  "assistant_guide_live",
  "assistant_briefing",
  "assistant_coordinator",
] as const;

function isCurrentWorkerRunKind(
  value: unknown,
): value is (typeof CURRENT_WORKER_RUN_KINDS)[number] {
  return CURRENT_WORKER_RUN_KINDS.includes(
    value as (typeof CURRENT_WORKER_RUN_KINDS)[number],
  );
}

type Candidate = { id: string };
type RunRow = {
  id: string;
  quest_id: string;
  agent_id: string;
  scenario: "draft" | "approval";
  status: "queued" | "running";
  next_step: number;
  version: number;
  scope: unknown;
};

const SIMULATION_FAILURE =
  "The simulated runner did not return a usable result.";

type SimulatedQuest = {
  id: string;
  project_id: string | null;
  title: string;
};

async function settleSimulationFailure(
  tx: Sql,
  run: RunRow,
  quest: SimulatedQuest,
  closedProject: boolean,
  failure: HarnessFailure | string = SIMULATION_FAILURE,
): Promise<WorkerResult> {
  const status =
    failure instanceof HarnessFailure ? failure.status : ("failed" as const);
  const reason = failure instanceof HarnessFailure ? failure.message : failure;
  await tx`
    UPDATE agent_runs
    SET status = ${status}, error_message = ${reason}, review_state = NULL,
        finished_at = now(), next_step_at = now(), updated_at = now(), version = version + 1
    WHERE id = ${run.id} AND status IN ('queued','running') AND version = ${run.version}
  `;
  if (!closedProject)
    await tx`
      UPDATE quests SET status='ready', updated_at=now(), version=version+1
      WHERE id=${run.quest_id} AND status='in_progress'
    `;
  await tx`
    UPDATE run_approvals
    SET status = 'cancelled', decided_at = now()
    WHERE run_id = ${run.id} AND status = 'pending'
  `;
  await appendEvent(tx, run.id, `simulation_${status}`, { reason });
  if (quest.project_id) {
    await tx`INSERT INTO project_events (id, project_id, event_type, payload, created_at)
        VALUES (${crypto.randomUUID()}, ${quest.project_id}, ${`simulation_${status}`},
      ${JSON.stringify({ title: quest.title, questId: run.quest_id, runId: run.id })}::text::jsonb, now())`;
  }
  return {
    processed: true,
    runId: run.id,
    status,
    nextStep: run.next_step,
  };
}

async function settleAssistantFailure(
  sql: Sql,
  run: RunRow & { assistant_request_id: string },
  reason = SIMULATION_FAILURE,
): Promise<WorkerResult> {
  await sql`UPDATE agent_runs SET status='failed',error_message=${reason},finished_at=now(),updated_at=now(),version=version+1 WHERE id=${run.id} AND status=${run.status} AND version=${run.version}`;
  await appendEvent(sql, run.id, "assistant_failed", { reason });
  return {
    processed: true,
    runId: run.id,
    status: "failed",
    nextStep: run.next_step,
  };
}

async function processAssistantCandidate(
  sql: Sql,
  candidate: Candidate,
  adapter: HarnessAdapter,
): Promise<WorkerResult> {
  const [run] = await sql<
    (RunRow & { assistant_request_id: string; question: string })[]
  >`
    SELECT r.*, ar.question
    FROM agent_runs r JOIN assistant_requests ar ON ar.id=r.assistant_request_id AND ar.owner_key=r.owner_key
    WHERE r.id=${candidate.id} AND r.run_kind='assistant_guide' AND r.owner_key='local'
      AND r.status IN ('queued','running') AND r.next_step_at <= now()
    FOR UPDATE OF r`;
  if (!run) return { processed: false, status: "idle" };
  const scope = parseScope(run.scope) as RunScope | null;
  const denied = scope
    ? await scopedPermissions(
        sql,
        run,
        scope,
        null,
        adapter.descriptor.capabilities,
      )
    : "The saved Movement scope is invalid.";
  if (denied) {
    await sql`UPDATE agent_runs SET status='failed',error_message=${denied},finished_at=now(),updated_at=now(),version=version+1 WHERE id=${run.id} AND version=${run.version}`;
    await appendEvent(sql, run.id, "assistant_failed", { reason: denied });
    return {
      processed: true,
      runId: run.id,
      status: "failed",
      nextStep: run.next_step,
    };
  }
  if (run.next_step === 0) {
    await appendEvent(sql, run.id, "run_started", {
      kind: "assistant_guide",
      simulated: true,
    });
    await sql`UPDATE agent_runs SET status='running',next_step=1,started_at=COALESCE(started_at,now()),next_step_at=now(),updated_at=now(),version=version+1 WHERE id=${run.id} AND version=${run.version}`;
    await appendEvent(sql, run.id, "checkpoint", { nextStep: 1 });
    return { processed: true, runId: run.id, status: "running", nextStep: 1 };
  }
  // Recheck grants, source versions/checksums, and the explicitly selected
  // People projection immediately before handing the scope to the harness.
  // The earlier admission check protects the queue transition; this check
  // closes the mutation window between that transition and dispatch.
  const dispatchDenied = scope
    ? await scopedPermissions(
        sql,
        run,
        scope,
        null,
        adapter.descriptor.capabilities,
      )
    : "The saved Movement scope is invalid.";
  if (dispatchDenied) {
    await sql`UPDATE agent_runs SET status='failed',error_message=${dispatchDenied},finished_at=now(),version=version+1 WHERE id=${run.id} AND version=${run.version}`;
    await appendEvent(sql, run.id, "assistant_failed", {
      reason: dispatchDenied,
      phase: "dispatch_recheck",
    });
    return {
      processed: true,
      runId: run.id,
      status: "failed",
      nextStep: run.next_step,
    };
  }
  const signal = AbortSignal.timeout(1000);
  const input = {
    runId: run.id,
    scope: scope!,
    companion: {
      name: "Movement",
      role: "Workspace guide",
      instructions: "Use only the supplied context.",
      specialties: ["Workspace guidance"],
    },
  };
  let artifact: { body: string };
  try {
    const session = await adapter.start(input, signal);
    artifact = await adapter.execute(session, input, {
      signal,
      authorize: async () => {},
      emit: async () => {},
    });
  } catch {
    return settleAssistantFailure(sql, run, SIMULATION_FAILURE);
  }
  const checksum = crypto
    .createHash("sha256")
    .update(artifact.body)
    .digest("hex");
  await sql`INSERT INTO run_artifacts(id,run_id,body,checksum,created_at) VALUES(${crypto.randomUUID()},${run.id},${artifact.body},${checksum},now())`;
  await appendEvent(sql, run.id, "assistant_completed", {
    kind: "assistant_guide",
    assistantRequestId: run.assistant_request_id,
  });
  await sql`UPDATE agent_runs SET status='completed',review_state='pending',finished_at=now(),next_step_at=now(),updated_at=now(),version=version+1 WHERE id=${run.id} AND version=${run.version}`;
  return {
    processed: true,
    runId: run.id,
    status: "completed",
    nextStep: run.next_step,
  };
}

async function processCandidate(
  sql: Sql,
  candidate: Candidate,
  adapter: HarnessAdapter,
): Promise<WorkerResult> {
  const tx = sql;
  const questRows = await tx<
    {
      id: string;
      project_id: string | null;
      title: string;
      status: string;
      blocked_reason: string | null;
    }[]
  >`
      SELECT q.id, q.project_id, q.title, q.status, q.blocked_reason
      FROM quests q
      JOIN agent_runs r ON r.quest_id = q.id
      WHERE r.id = ${candidate.id} AND r.owner_key='local' AND q.owner_key='local'
      FOR UPDATE OF q
    `;
  const quest = questRows[0];
  if (!quest) return { processed: false, status: "idle" };
  const [project] = quest.project_id
    ? await tx`SELECT state FROM projects WHERE id = ${quest.project_id} FOR UPDATE`
    : [];
  const runs = await tx<RunRow[]>`
      SELECT * FROM agent_runs
      WHERE id = ${candidate.id} AND status IN ('queued', 'running')
        AND next_step_at <= now()
      FOR UPDATE
    `;
  const run = runs[0];
  if (!run) return { processed: false, status: "idle" };

  const scope = parseScope(run.scope);
  const denied = scope
    ? await scopedPermissions(
        tx,
        run,
        scope,
        quest.project_id,
        adapter.descriptor.capabilities,
      )
    : null;
  const validStep = run.next_step <= (run.scenario === "approval" ? 2 : 1);
  const needsApprovedProposal =
    run.scenario === "approval" && run.next_step === 2;
  const [approved] = needsApprovedProposal
    ? await tx`SELECT id FROM run_approvals WHERE run_id=${run.id} AND status='approved'`
    : [];
  const missingApproval = needsApprovedProposal && !approved;
  const closedProject =
    project?.state === "done" || project?.state === "archived";
  const unavailableQuest =
    quest.status !== "in_progress" ||
    Boolean(quest.blocked_reason?.trim()) ||
    closedProject;
  if (!scope || denied || missingApproval || unavailableQuest || !validStep) {
    let reason = "Simulation capability is not granted.";
    if (!scope || !validStep) reason = "The saved simulation scope is invalid.";
    else if (denied) reason = denied;
    else if (missingApproval) reason = "The saved proposal needs approval.";
    else if (unavailableQuest)
      reason = "The quest is no longer available for this simulation.";
    return settleSimulationFailure(tx, run, quest, closedProject, reason);
  }

  if (run.next_step === 0) {
    await appendEvent(tx, run.id, "run_started", {
      scenario: run.scenario,
      simulated: true,
    });
    await tx`
        UPDATE agent_runs
        SET status = 'running', next_step = 1, started_at = COALESCE(started_at, now()), next_step_at = now() + interval '2 seconds',
            updated_at = now(), version = version + 1
        WHERE id = ${run.id} AND status IN ('queued', 'running') AND version = ${run.version}
      `;
    await appendEvent(tx, run.id, "checkpoint", { nextStep: 1 });
    return { processed: true, runId: run.id, status: "running", nextStep: 1 };
  }

  if (run.scenario === "approval" && run.next_step === 1) {
    const action = "Create a simulated draft";
    const target = "This run’s local result";
    await tx`INSERT INTO run_approvals (id, run_id, action, target, status)
      VALUES (${crypto.randomUUID()}, ${run.id}, ${action}, ${target}, 'pending')`;
    await appendEvent(tx, run.id, "approval_requested", { action, target });
    await tx`
        UPDATE agent_runs
        SET status = 'awaiting_approval', next_step = 2, next_step_at = now() + interval '2 seconds',
            updated_at = now(), version = version + 1
        WHERE id = ${run.id} AND status IN ('queued', 'running') AND version = ${run.version}
      `;
    return {
      processed: true,
      runId: run.id,
      status: "awaiting_approval",
      nextStep: 2,
    };
  }

  const signal = AbortSignal.timeout(1000);
  const input = {
    runId: run.id,
    scope,
    companion: scope.companion ?? {
      name: "",
      role: "",
      instructions: "",
      specialties: [],
    },
  };
  let artifact: { body: string };
  try {
    const session = await adapter.start(input, signal);
    artifact = await adapter.execute(session, input, {
      signal,
      authorize: async () => {},
      emit: async () => {},
    });
  } catch (error) {
    return settleSimulationFailure(
      tx,
      run,
      quest,
      closedProject,
      error instanceof HarnessFailure ? error : SIMULATION_FAILURE,
    );
  }
  const checksum = crypto
    .createHash("sha256")
    .update(artifact.body)
    .digest("hex");
  await tx`
      INSERT INTO run_artifacts (id, run_id, body, checksum, created_at)
      VALUES (${crypto.randomUUID()}, ${run.id}, ${artifact.body}, ${checksum}, now())
    `;
  await appendEvent(tx, run.id, "simulation_completed", {
    title: quest.title,
    questId: run.quest_id,
    runId: run.id,
  });
  await tx`
      UPDATE agent_runs
      SET status = 'completed', review_state = 'pending', next_step_at = now(), finished_at = now(),
          updated_at = now(), version = version + 1
      WHERE id = ${run.id} AND status IN ('queued', 'running') AND version = ${run.version}
    `;
  await tx`
      UPDATE quests SET status = 'review', updated_at = now(), version = version + 1
      WHERE id = ${run.quest_id} AND status <> 'done'
    `;
  if (quest.project_id) {
    await tx`
        INSERT INTO project_events (id, project_id, event_type, payload, created_at)
        VALUES (${crypto.randomUUID()}, ${quest.project_id}, 'simulation_completed',
          ${JSON.stringify({ title: quest.title, questId: run.quest_id, runId: run.id })}::text::jsonb, now())
      `;
  }
  return {
    processed: true,
    runId: run.id,
    status: "completed",
    nextStep: run.next_step,
  };
}

async function runOnce(
  sql: Sql,
  registry: HarnessRegistry,
  stopping: AbortSignal,
  liveOptions: LiveExecutionOptions,
): Promise<WorkerResult> {
  try {
    const result = await sql.begin(
      async (tx): Promise<WorkerResult | LiveAction> => {
        const [lock] = await tx<{ locked: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(hashtext(${WORKER_LOCK})) AS locked
      `;
        if (!lock?.locked) return { processed: false, status: "idle" };
        await heartbeat(tx, "idle", registry.connections());
        const [active] = await tx<
          (Candidate & { adapter_id: string; run_kind: string })[]
        >`
        SELECT id,adapter_id,run_kind FROM agent_runs
        WHERE owner_key='local' AND (status='running' OR cleanup_pending)
        ORDER BY CASE
            WHEN run_kind IN (${CURRENT_WORKER_RUN_KINDS[0]},${CURRENT_WORKER_RUN_KINDS[1]},${CURRENT_WORKER_RUN_KINDS[2]},${CURRENT_WORKER_RUN_KINDS[3]},${CURRENT_WORKER_RUN_KINDS[4]},${CURRENT_WORKER_RUN_KINDS[5]}) THEN 1
            ELSE 0
          END,
          CASE WHEN status='running' THEN 0 ELSE 1 END,next_step_at,created_at,id
        LIMIT 1
      `;
        if (active && !isCurrentWorkerRunKind(active.run_kind))
          return { processed: false, status: "idle" };
        const [candidate] = active
          ? [active]
          : await tx<(Candidate & { adapter_id: string })[]>`
        SELECT id,adapter_id FROM agent_runs
        WHERE status='queued' AND owner_key='local' AND next_step_at<=now()
          AND run_kind IN (${CURRENT_WORKER_RUN_KINDS[0]},${CURRENT_WORKER_RUN_KINDS[1]},${CURRENT_WORKER_RUN_KINDS[2]},${CURRENT_WORKER_RUN_KINDS[3]},${CURRENT_WORKER_RUN_KINDS[4]},${CURRENT_WORKER_RUN_KINDS[5]})
        ORDER BY next_step_at,created_at,id LIMIT 1
      `;
        if (!candidate || stopping.aborted)
          return { processed: false, status: "idle" };
        const mock = registry.get("mock");
        const [kind] =
          await tx`SELECT run_kind FROM agent_runs WHERE id=${candidate.id}`;
        if (
          kind?.run_kind === "assistant_guide" &&
          candidate.adapter_id === "mock"
        )
          return mock
            ? processAssistantCandidate(tx, candidate, mock)
            : { processed: false, status: "idle" };
        if (candidate.adapter_id !== "mock")
          return claimLive(tx, candidate.id, registry);
        if (!mock) return { processed: false, status: "idle" };
        return processCandidate(tx, candidate, mock);
      },
    );
    return "kind" in result
      ? await executeClaim(
          sql,
          result,
          registry.connections(),
          stopping,
          liveOptions,
        )
      : result;
  } catch (error) {
    console.error(
      "Worker operation rolled back.",
      error instanceof Error ? error.name : "unknown",
    );
    return { processed: false, status: "idle" };
  }
}

export function createWorker(
  databaseUrl: string,
  configuredRegistry?: HarnessRegistry,
  liveOptions: LiveExecutionOptions = {},
) {
  const sql = postgres(databaseUrl, {
    max: 1,
    idle_timeout: 20,
    connect_timeout: 5,
    prepare: false,
    onnotice: () => undefined,
  });
  const registry = configuredRegistry ?? configuredHarnesses(sql);
  let checkedAt = 0;
  let current: Promise<WorkerResult> | undefined;
  return {
    sql,
    registry,
    runOnce(stopping = new AbortController().signal): Promise<WorkerResult> {
      if (!current) {
        current = (async () => {
          if (Date.now() - checkedAt > 6000) {
            await registry.refresh();
            checkedAt = Date.now();
          }
          return runOnce(sql, registry, stopping, liveOptions);
        })().finally(() => {
          current = undefined;
        });
      }
      return current;
    },
  };
}
