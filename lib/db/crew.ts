import { getDb } from "./client";
import { WorkspaceError } from "../workspace";
import type { AgentProfile } from "../crew";
import { disconnectedAgentStatus } from "../crew";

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
    enabled: Boolean(row.enabled),
    version: Number(row.version),
    createdAt: date(row.created_at),
    updatedAt: date(row.updated_at),
    ...disconnectedAgentStatus,
  };
}

export async function getCrew() {
  const { sql } = getDb();
  const rows =
    await sql`SELECT * FROM agents ORDER BY CASE template_id WHEN 'scout' THEN 0 WHEN 'patch' THEN 1 WHEN 'muse' THEN 2 WHEN 'sage' THEN 3 WHEN 'pip' THEN 4 ELSE 5 END, id`;
  return rows.map(mapAgentRow);
}

export async function getAgent(id: string) {
  const { sql } = getDb();
  const rows = await sql`SELECT * FROM agents WHERE id = ${id}`;
  return rows[0] ? mapAgentRow(rows[0]) : null;
}

export async function updateAgentEnabled(
  id: string,
  input: { version: number; enabled: boolean },
) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const current = await tx`SELECT * FROM agents WHERE id = ${id} FOR UPDATE`;
    if (!current[0]) return null;
    const currentAgent = mapAgentRow(current[0]);
    if (currentAgent.version !== input.version)
      return { conflict: true as const, agent: currentAgent };
    if (currentAgent.enabled === input.enabled)
      return { conflict: false as const, agent: currentAgent };
    const rows = await tx`
      UPDATE agents
      SET enabled = ${input.enabled}, updated_at = ${new Date().toISOString()}, version = version + 1
      WHERE id = ${id} AND version = ${input.version}
      RETURNING *
    `;
    if (!rows[0]) {
      const latest = await tx`SELECT * FROM agents WHERE id = ${id}`;
      return {
        conflict: true as const,
        agent: mapAgentRow(latest[0]),
      };
    }
    return { conflict: false as const, agent: mapAgentRow(rows[0]) };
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
