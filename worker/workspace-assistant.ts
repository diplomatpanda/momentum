import crypto from "node:crypto";
import type { Sql } from "postgres";
import type { HarnessRegistry } from "./adapters/registry";

const MAX_TASKS = 10;
const MAX_TITLE = 200;
const MAX_NOTES = 2_000;
const MAX_REPLY = 32_000;
const TIMEOUT_MS = 120_000;
const GENERIC_FAILURE =
  "The assistant could not complete this message. Try again.";

export type WorkspaceAssistantTask = { title: string; notes: string };
export type WorkspaceAssistantResponse = {
  reply: string;
  tasks: WorkspaceAssistantTask[];
};

export function parseWorkspaceAssistantResponse(
  body: string,
  canCreateTasks: boolean,
): WorkspaceAssistantResponse {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw new Error("Assistant response was not valid JSON.");
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Assistant response was not an object.");
  const record = value as Record<string, unknown>;
  if (typeof record.reply !== "string" || record.reply.length > MAX_REPLY)
    throw new Error("Assistant response has an invalid reply.");
  if (!record.reply.trim()) throw new Error("Assistant response is empty.");
  if (!Array.isArray(record.tasks))
    throw new Error("Assistant tasks are invalid.");
  const tasks = canCreateTasks
    ? record.tasks.slice(0, MAX_TASKS).map((task) => {
        if (!task || typeof task !== "object" || Array.isArray(task))
          throw new Error("Assistant task is invalid.");
        const entry = task as Record<string, unknown>;
        if (
          typeof entry.title !== "string" ||
          typeof entry.notes !== "string" ||
          !entry.title.trim() ||
          entry.title.length > MAX_TITLE ||
          entry.notes.length > MAX_NOTES
        )
          throw new Error("Assistant task is invalid.");
        return { title: entry.title, notes: entry.notes };
      })
    : [];
  return { reply: record.reply, tasks };
}

type QueueRow = {
  id: string;
  context: unknown;
  message: string;
  history: unknown;
  lease_id: string;
};

type WorkspaceAssistantAdapter = {
  executeWorkspaceAssistant(
    input: {
      generalist: {
        id: string;
        model: string;
        version: string;
        fingerprint: string;
      };
      context: unknown;
      message: string;
      history: unknown;
    },
    signal: AbortSignal,
  ): Promise<string>;
};

function failureReason() {
  return GENERIC_FAILURE;
}

async function fail(sql: Sql, row: QueueRow, reason = failureReason()) {
  await sql`
    UPDATE workspace_assistant_turns
    SET status='failed', reply=${reason}, finished_at=now()
    WHERE id=${row.id} AND lease_id=${row.lease_id} AND status='running'
  `;
}

export async function processWorkspaceAssistantQueue(
  sql: Sql,
  registry: HarnessRegistry,
  stopping: AbortSignal,
) {
  await sql`
    UPDATE workspace_assistant_turns
    SET status='failed', reply=${failureReason()}, finished_at=now()
    WHERE status='queued' AND created_at < now() - interval '5 minutes'
  `;
  await sql`
    UPDATE workspace_assistant_turns
    SET status='failed', reply=${failureReason()}, finished_at=now()
    WHERE status='running' AND started_at < now() - interval '2 minutes'
      AND restore_generation IS NOT DISTINCT FROM (
        SELECT restore_generation FROM offline_sync_state WHERE id=TRUE
      )
  `;
  if (stopping.aborted) return false;
  const row = await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(7571)`;
    const [claimed] = await tx<QueueRow[]>`
      WITH current_generation AS (
        SELECT restore_generation FROM offline_sync_state WHERE id=TRUE
      )
      UPDATE workspace_assistant_turns
      SET status='running', lease_id=${crypto.randomUUID()}, started_at=now()
      WHERE id = (
        SELECT pending.id FROM workspace_assistant_turns pending
        JOIN current_generation generation ON
          pending.restore_generation IS NOT DISTINCT FROM generation.restore_generation
        WHERE pending.status='queued' AND pending.created_at >= now() - interval '5 minutes'
          AND NOT EXISTS (
            SELECT 1 FROM workspace_assistant_turns active
            WHERE active.status='running'
              AND active.restore_generation IS NOT DISTINCT FROM generation.restore_generation
          )
        ORDER BY pending.created_at,pending.id
        FOR UPDATE OF pending SKIP LOCKED
        LIMIT 1
      )
      RETURNING id,context,message,history,lease_id
    `;
    return claimed;
  });
  if (!row) return false;
  const adapter = registry.get("opencode-go") as
    WorkspaceAssistantAdapter | undefined;
  const connection = registry
    .connections()
    .find((entry) => entry.id === "opencode-go" && entry.available);
  if (!adapter || !connection?.generalist) {
    await fail(sql, row, "OpenCode Go is unavailable. Try again shortly.");
    return true;
  }
  const signal = AbortSignal.any([stopping, AbortSignal.timeout(TIMEOUT_MS)]);
  try {
    const context =
      row.context && typeof row.context === "object"
        ? (row.context as Record<string, unknown>)
        : {};
    const body = await adapter.executeWorkspaceAssistant(
      {
        generalist: connection.generalist,
        context: {
          label: context.label,
          canCreateTasks: context.canCreateTasks,
          details: context.details,
        },
        message: row.message,
        history: row.history,
      },
      signal,
    );
    const parsed = parseWorkspaceAssistantResponse(
      body,
      context.canCreateTasks === true,
    );
    await sql`
      UPDATE workspace_assistant_turns
      SET status='completed', reply=${parsed.reply}, tasks=${sql.json(parsed.tasks)},
          finished_at=now()
      WHERE id=${row.id} AND lease_id=${row.lease_id} AND status='running'
        AND restore_generation IS NOT DISTINCT FROM (
          SELECT restore_generation FROM offline_sync_state WHERE id=TRUE
        )
    `;
  } catch {
    await fail(sql, row);
  }
  return true;
}
