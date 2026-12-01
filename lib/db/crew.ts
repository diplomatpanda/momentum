import { getDb } from "./client";
import { WorkspaceError } from "../workspace";
import type { AgentProfile } from "../crew";
import { disconnectedAgentStatus } from "../crew";
import {
  BUILT_IN_HARNESSES,
  DEFAULT_COMPANION_HARNESS_ID,
  getHarnessName,
} from "../harness";
import { getHarnessAvailability } from "./harnesses";

type Row = Record<string, unknown>;

function date(value: unknown) {
  return value instanceof Date ? value.toISOString() : String(value);
}

export function mapAgentRow(row: Row): AgentProfile {
  return {
    id: String(row.id),
    ownerKey: String(row.owner_key ?? "local"),
    templateId: String(row.template_id),
    name: String(row.name),
    role: String(row.role),
    purpose: String(row.purpose),
    instructions: String(row.instructions),
    specialties: row.specialties as string[],
    defaultHarnessId: String(
      row.default_harness_id ?? DEFAULT_COMPANION_HARNESS_ID,
    ),
    enabled: Boolean(row.enabled),
    version: Number(row.version),
    createdAt: date(row.created_at),
    updatedAt: date(row.updated_at),
    ...disconnectedAgentStatus,
  };
}

async function readCrew(
  sql: ReturnType<typeof getDb>["sql"],
  id: string | null = null,
) {
  const [{ harnesses, workerAvailable }, rows] = await Promise.all([
    getHarnessAvailability(sql),
    sql`
    SELECT a.*, (SELECT checked_at FROM worker_heartbeat WHERE id=1) AS availability_checked_at,
      EXISTS(SELECT 1 FROM agent_grants g
        WHERE g.agent_id=a.id AND g.capability_id='write_draft' AND g.enabled) AS can_draft,
      EXISTS(SELECT 1 FROM worker_heartbeat h
        WHERE h.id=1 AND h.checked_at > now() - interval '12 seconds') AS worker_available,
      (SELECT count(*)::int FROM agent_runs r WHERE r.owner_key=a.owner_key AND r.agent_id=a.id AND r.status='queued') AS queued_assignments,
      current_run.title AS current_run_title, current_run.id AS current_run_id, current_run.status AS current_run_status
    FROM agents a
    LEFT JOIN LATERAL (
      SELECT r.id,r.status,COALESCE(q.title,c.title,r.scope->>'questTitle') AS title FROM agent_runs r
      LEFT JOIN quests q ON q.id=r.quest_id AND q.owner_key=r.owner_key
      LEFT JOIN content_items c ON c.id=r.content_item_id AND c.owner_key=r.owner_key
      WHERE r.agent_id=a.id AND r.owner_key='local' AND (
        r.status IN ('queued','running','awaiting_approval')
        OR (r.status='completed' AND r.review_state='pending')
      )
      ORDER BY CASE r.status WHEN 'awaiting_approval' THEN 0 WHEN 'completed' THEN 1
        WHEN 'running' THEN 2 ELSE 3 END, r.created_at DESC, r.id DESC
      LIMIT 1
    ) current_run ON true
    WHERE a.owner_key='local' AND a.template_id <> 'movement'
      AND (${id}::uuid IS NULL OR a.id=${id}::uuid)
    ORDER BY CASE a.template_id WHEN 'scout' THEN 0 WHEN 'patch' THEN 1
      WHEN 'muse' THEN 2 WHEN 'sage' THEN 3 WHEN 'pip' THEN 4 ELSE 5 END,a.id
  `,
  ]);
  return rows.map((row): AgentProfile => {
    const agent = mapAgentRow(row);
    const harness = harnesses.find(({ id }) => id === agent.defaultHarnessId);
    const harnessName = getHarnessName(agent.defaultHarnessId);
    const defaultHarnessAvailable = harness?.available === true;
    const defaultHarnessReason = defaultHarnessAvailable
      ? `${harnessName} is available.`
      : (harness?.reason ??
        (workerAvailable
          ? `${harnessName} is not configured on the worker.`
          : "The worker is unavailable."));
    const simulationAvailable =
      agent.enabled && row.can_draft === true && row.worker_available === true;
    const simulationReason = !agent.enabled
      ? "Enable this companion first."
      : !row.can_draft
        ? "Request draft writing in Workshop."
        : !row.worker_available
          ? "The simulation worker is unavailable."
          : "Available for local simulations.";
    return {
      ...agent,
      queuedAssignments: Number(row.queued_assignments),
      availabilityCheckedAt: row.availability_checked_at
        ? new Date(row.availability_checked_at).toISOString()
        : null,
      defaultHarnessAvailable,
      defaultHarnessReason,
      ...(defaultHarnessAvailable && !harness?.simulated
        ? {
            connectionStatus: "available" as const,
            connectionReason: `${harnessName} is available for scoped drafting.`,
          }
        : {}),
      simulationAvailable,
      simulationReason,
      ...(row.current_run_id
        ? {
            currentRun: {
              id: String(row.current_run_id),
              title: row.current_run_title
                ? String(row.current_run_title)
                : undefined,
              status: row.current_run_status as NonNullable<
                AgentProfile["currentRun"]
              >["status"],
            },
          }
        : {}),
    };
  });
}

export async function getCrew() {
  return readCrew(getDb().sql);
}

export async function getAgent(id: string) {
  const [agent] = await readCrew(getDb().sql, id);
  return agent ?? null;
}

export async function getCompanionHarnessChoices() {
  const { harnesses } = await getHarnessAvailability();
  return BUILT_IN_HARNESSES.map(({ id, name }) => ({
    id,
    name,
    available: harnesses.some(
      (harness) => harness.id === id && harness.available,
    ),
  }));
}

export async function updateAgentSettings(
  id: string,
  input: { version: number } & (
    | { enabled: boolean }
    | { defaultHarnessId: string }
    | { instructions: string }
  ),
) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const current =
      await tx`SELECT id,template_id FROM agents WHERE id = ${id} AND owner_key='local' FOR UPDATE`;
    if (!current[0]) return null;
    if (current[0].template_id === "movement") return null;
    const [currentAgent] = await readCrew(tx, id);
    if (currentAgent.version !== input.version)
      return { conflict: true as const, agent: currentAgent };
    const enabled = "enabled" in input ? input.enabled : currentAgent.enabled;
    const defaultHarnessId =
      "defaultHarnessId" in input
        ? input.defaultHarnessId
        : currentAgent.defaultHarnessId;
    const instructions =
      "instructions" in input ? input.instructions : currentAgent.instructions;
    if (
      currentAgent.enabled === enabled &&
      currentAgent.defaultHarnessId === defaultHarnessId &&
      currentAgent.instructions === instructions
    )
      return { conflict: false as const, agent: currentAgent };
    if (currentAgent.enabled && !enabled && currentAgent.currentRun)
      throw new WorkspaceError(
        "Resolve this companion's open runs before disabling them.",
        409,
      );
    const rows = await tx`
      UPDATE agents
      SET enabled = ${enabled}, default_harness_id = ${defaultHarnessId},
          instructions = ${instructions},
          updated_at = ${new Date().toISOString()}, version = version + 1
      WHERE id = ${id} AND version = ${input.version}
      RETURNING *
    `;
    const [agent] = await readCrew(tx, id);
    return { conflict: !rows[0], agent };
  });
}

export function crewMutationError(error: unknown) {
  if (error instanceof WorkspaceError)
    return Response.json({ error: error.message }, { status: error.status });
  return Response.json(
    { error: "Crew unavailable. Try again in a moment." },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}
