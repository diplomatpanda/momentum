import crypto from "node:crypto";
import postgres, { type Sql } from "postgres";
import { allowsSimulationCapability } from "../lib/agent-policy";
import { simulatedArtifact } from "./simulation";
import type { RunScope, WorkerResult } from "./types";

const WORKER_LOCK = "momentum:simulation-worker";
const WORKER_ID = process.env.MOMENTUM_WORKER_ID?.trim() || "simulation-worker";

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

function parseScope(value: unknown): RunScope | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.goal !== "string" ||
    typeof record.questTitle !== "string" ||
    !(record.questNotes === null || typeof record.questNotes === "string") ||
    !Array.isArray(record.items) ||
    !Array.isArray(record.capabilityIds) ||
    !record.capabilityIds.every((id) => typeof id === "string")
  ) {
    return null;
  }
  const items = Array.isArray(record.items) ? record.items : [];
  if (
    !items.every((item) => {
      if (!item || typeof item !== "object") return false;
      const row = item as Record<string, unknown>;
      return (
        typeof row.id === "string" &&
        typeof row.version === "number" &&
        typeof row.title === "string" &&
        typeof row.body === "string"
      );
    })
  ) {
    return null;
  }
  return {
    goal: record.goal,
    questTitle: record.questTitle,
    questNotes: record.questNotes,
    items: items as RunScope["items"],
    capabilityIds: record.capabilityIds,
    revisionNote:
      typeof record.revisionNote === "string" ? record.revisionNote : undefined,
  };
}

async function heartbeat(tx: Sql, status: "idle" | "working" | "error") {
  await tx`
    INSERT INTO worker_heartbeat (id, checked_at, worker_id, status)
    VALUES (1, now(), ${WORKER_ID}, ${status})
    ON CONFLICT (id) DO UPDATE SET
      checked_at = EXCLUDED.checked_at,
      worker_id = EXCLUDED.worker_id,
      status = EXCLUDED.status
  `;
}

async function appendEvent(
  tx: Sql,
  runId: string,
  type: string,
  payload: Record<string, unknown>,
) {
  const sequenceRows = await tx<{ sequence: number }[]>`
    SELECT COALESCE(MAX(sequence), 0) + 1 AS sequence
    FROM run_events
    WHERE run_id = ${runId}
  `;
  await tx`
    INSERT INTO run_events (id, run_id, sequence, type, payload, created_at)
    VALUES (
      ${crypto.randomUUID()}, ${runId}, ${sequenceRows[0].sequence}, ${type},
      ${JSON.stringify(payload)}::text::jsonb, now()
    )
  `;
}

async function processCandidate(
  sql: Sql,
  candidate: Candidate,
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

  const agentRows = await tx<{ enabled: boolean }[]>`
      SELECT enabled FROM agents WHERE id = ${run.agent_id} AND owner_key='local' FOR UPDATE
    `;
  const scope = parseScope(run.scope);
  const grantedRows = await tx<{ capability_id: string }[]>`
      SELECT capability_id FROM agent_grants
      WHERE agent_id = ${run.agent_id} AND enabled = TRUE
    `;
  const granted = grantedRows.map((row) => row.capability_id);
  const required = scope?.capabilityIds ?? [];
  const missingRequired = !required.includes("write_draft")
    ? "write_draft"
    : scope && scope.items.length && !required.includes("read_library")
      ? "read_library"
      : undefined;
  const denied =
    scope?.capabilityIds.find(
      (id) => !allowsSimulationCapability(id, granted, required),
    ) ?? missingRequired;
  let missingReference = false;
  if (scope) {
    for (const item of scope.items) {
      const refs = await tx<{ id: string }[]>`
          SELECT ci.id
          FROM content_items ci
          WHERE ci.id = ${item.id} AND ci.owner_key='local' AND ci.status = 'active'
            AND (
              EXISTS (SELECT 1 FROM quests q WHERE q.id=${run.quest_id} AND q.source_item_id=ci.id)
              OR EXISTS (SELECT 1 FROM quest_library_items qli
                WHERE qli.quest_id = ${run.quest_id} AND qli.item_id = ci.id)
              OR EXISTS (SELECT 1 FROM project_library_items pli
                WHERE pli.project_id = ${quest.project_id} AND pli.item_id = ci.id)
            )
        `;
      if (!refs.length) missingReference = true;
    }
  }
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
  if (
    !agentRows[0]?.enabled ||
    !scope ||
    denied ||
    missingReference ||
    missingApproval ||
    unavailableQuest ||
    !validStep
  ) {
    let reason = "Simulation capability is not granted.";
    if (!agentRows[0]?.enabled) reason = "The companion is unavailable.";
    else if (!scope || !validStep)
      reason = "The saved simulation scope is invalid.";
    else if (missingReference)
      reason = "A selected Library reference is no longer available.";
    else if (missingApproval) reason = "The saved proposal needs approval.";
    else if (unavailableQuest)
      reason = "The quest is no longer available for this simulation.";
    await tx`
        UPDATE agent_runs
        SET status = 'failed', error_message = ${reason}, updated_at = now(), version = version + 1
        WHERE id = ${run.id} AND status = ${run.status} AND version = ${run.version}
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
    await appendEvent(tx, run.id, "simulation_failed", { reason });
    if (quest.project_id) {
      await tx`INSERT INTO project_events (id, project_id, event_type, payload, created_at)
        VALUES (${crypto.randomUUID()}, ${quest.project_id}, 'simulation_failed',
        ${JSON.stringify({ title: quest.title, questId: run.quest_id, runId: run.id })}::text::jsonb, now())`;
    }
    await heartbeat(tx, "working");
    return {
      processed: true,
      runId: run.id,
      status: "failed",
      nextStep: run.next_step,
    };
  }

  if (run.next_step === 0) {
    await appendEvent(tx, run.id, "run_started", {
      scenario: run.scenario,
      simulated: true,
    });
    await tx`
        UPDATE agent_runs
        SET status = 'running', next_step = 1, next_step_at = now() + interval '2 seconds',
            updated_at = now(), version = version + 1
        WHERE id = ${run.id} AND status IN ('queued', 'running') AND version = ${run.version}
      `;
    await appendEvent(tx, run.id, "checkpoint", { nextStep: 1 });
    await heartbeat(tx, "working");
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
    await heartbeat(tx, "working");
    return {
      processed: true,
      runId: run.id,
      status: "awaiting_approval",
      nextStep: 2,
    };
  }

  const artifact = simulatedArtifact(scope);
  await tx`
      INSERT INTO run_artifacts (id, run_id, body, checksum, created_at)
      VALUES (${crypto.randomUUID()}, ${run.id}, ${artifact.body}, ${artifact.checksum}, now())
    `;
  await appendEvent(tx, run.id, "simulation_completed", {
    title: quest.title,
    questId: run.quest_id,
    runId: run.id,
  });
  await tx`
      UPDATE agent_runs
      SET status = 'completed', review_state = 'pending', next_step_at = now(),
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
  await heartbeat(tx, "working");
  return {
    processed: true,
    runId: run.id,
    status: "completed",
    nextStep: run.next_step,
  };
}

export async function runOnce(sql: Sql): Promise<WorkerResult> {
  let result: WorkerResult = { processed: false, status: "idle" };
  try {
    await sql.begin(async (tx) => {
      const lock = await tx<{ locked: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(hashtext(${WORKER_LOCK})) AS locked
      `;
      if (!lock[0]?.locked) return;
      await heartbeat(tx, "idle");
      const running = await tx<Candidate[]>`
        SELECT id FROM agent_runs
        WHERE status = 'running' AND owner_key='local'
        ORDER BY next_step_at ASC, created_at ASC, id ASC
        LIMIT 1
      `;
      const queued = running.length
        ? []
        : await tx<Candidate[]>`
            SELECT r.id FROM agent_runs r
            WHERE r.status = 'queued' AND r.owner_key='local' AND r.next_step_at <= now()
            ORDER BY r.next_step_at ASC, r.created_at ASC, r.id ASC
            LIMIT 1
          `;
      const candidate = running[0] ?? queued[0];
      if (!candidate) return;
      result = await processCandidate(tx, candidate);
    });
    return result;
  } catch (error) {
    console.error(
      "Simulation worker transaction rolled back.",
      error instanceof Error ? error.name : "unknown",
    );
    return { processed: false, status: "idle" };
  }
}

export function createWorker(databaseUrl: string) {
  const sql = postgres(databaseUrl, {
    max: 1,
    idle_timeout: 20,
    connect_timeout: 5,
    prepare: false,
    onnotice: () => undefined,
  });
  return { sql, runOnce: () => runOnce(sql) };
}
