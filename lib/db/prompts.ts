import { getDb } from "./client";
import {
  DEFAULT_QUEST_ASSIGNMENT_PROMPT,
  DEFAULT_WORKFLOW_PROMPTS,
  QUEST_ASSIGNMENT_PROMPT_KEY,
  workflowPromptError,
  type WorkflowPrompt,
  type WorkflowPromptKey,
  type QuestAssignmentPrompt,
} from "../prompt-template";
import { WorkspaceError } from "../workspace";

type PromptRow = Record<string, unknown>;

function mapPrompt(row: PromptRow | undefined): QuestAssignmentPrompt {
  return {
    key: QUEST_ASSIGNMENT_PROMPT_KEY,
    body: String(row?.body ?? DEFAULT_QUEST_ASSIGNMENT_PROMPT),
    version: Number(row?.version ?? 1),
    updatedAt: row?.updated_at
      ? new Date(String(row.updated_at)).toISOString()
      : null,
  };
}

function mapWorkflowPrompt(
  key: WorkflowPromptKey,
  row: PromptRow | undefined,
  source: WorkflowPrompt["source"] = "owner",
  companionId: string | null = null,
): WorkflowPrompt {
  return {
    key,
    body: String(row?.body ?? DEFAULT_WORKFLOW_PROMPTS[key]),
    version: Number(row?.version ?? 1),
    updatedAt: row?.updated_at
      ? new Date(String(row.updated_at)).toISOString()
      : null,
    source,
    companionId,
  };
}

/** Resolve the effective prompt. Companion rows inherit the owner row. */
export async function getWorkflowPrompt(
  key: WorkflowPromptKey,
  companionId?: string | null,
  sql = getDb().sql,
): Promise<WorkflowPrompt> {
  const [row] = await sql`
    SELECT body, version, updated_at, companion_id FROM agent_prompts
    WHERE owner_key='local' AND prompt_key=${key}
      AND companion_id IS NOT DISTINCT FROM ${companionId ?? null}
  `;
  if (row)
    return mapWorkflowPrompt(
      key,
      row,
      companionId ? "companion" : "owner",
      companionId ?? null,
    );
  if (companionId) {
    const [owner] = await sql`
      SELECT body, version, updated_at FROM agent_prompts
      WHERE owner_key='local' AND prompt_key=${key} AND companion_id IS NULL
    `;
    return mapWorkflowPrompt(key, owner, "owner", null);
  }
  return mapWorkflowPrompt(key, undefined, "owner", null);
}

export async function getWorkflowPromptCatalog(companionId?: string | null) {
  const sql = getDb().sql;
  return Promise.all(
    (Object.keys(DEFAULT_WORKFLOW_PROMPTS) as WorkflowPromptKey[]).map((key) =>
      getWorkflowPrompt(key, companionId, sql),
    ),
  );
}

export async function updateWorkflowPrompt(input: {
  key: WorkflowPromptKey;
  body: string;
  version: number;
  companionId?: string | null;
}) {
  const error = workflowPromptError(input.key, input.body);
  if (error) throw new WorkspaceError(error, 400);
  const companionId = input.companionId ?? null;
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const current = await getWorkflowPrompt(input.key, companionId, tx);
    if (current.version !== input.version)
      throw new WorkspaceError(
        "The prompt changed. Reload it before saving.",
        409,
      );
    const nextVersion = current.version + 1;
    const rows = await tx`
      INSERT INTO agent_prompts (id, owner_key, prompt_key, companion_id, body, version)
      VALUES (${crypto.randomUUID()}, 'local', ${input.key}, ${companionId}, ${input.body}, ${nextVersion})
      ON CONFLICT (owner_key, prompt_key, companion_id) DO UPDATE
      SET body=EXCLUDED.body, version=EXCLUDED.version, updated_at=now()
      WHERE agent_prompts.version=${input.version}
      RETURNING body, version, updated_at, companion_id
    `;
    if (!rows[0])
      throw new WorkspaceError(
        "The prompt changed. Reload it before saving.",
        409,
      );
    await tx`
      INSERT INTO agent_prompt_history
        (id, owner_key, prompt_key, companion_id, version, body, action)
      VALUES
        (${crypto.randomUUID()}, 'local', ${input.key}, ${companionId}, ${nextVersion}, ${input.body}, 'save')
    `;
    return mapWorkflowPrompt(
      input.key,
      rows[0],
      companionId ? "companion" : "owner",
      companionId,
    );
  });
}

export async function restoreWorkflowPrompt(input: {
  key: WorkflowPromptKey;
  version: number;
  companionId?: string | null;
  historyVersion?: number;
  inherit?: boolean;
}) {
  const companionId = input.companionId ?? null;
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const current = await getWorkflowPrompt(input.key, companionId, tx);
    if (current.version !== input.version)
      throw new WorkspaceError(
        "The prompt changed. Reload it before restoring.",
        409,
      );
    if (input.inherit && companionId) {
      await tx`DELETE FROM agent_prompts WHERE owner_key='local' AND prompt_key=${input.key} AND companion_id=${companionId}`;
      await tx`
        INSERT INTO agent_prompt_history (id,owner_key,prompt_key,companion_id,version,body,action)
        VALUES (${crypto.randomUUID()},'local',${input.key},${companionId},${current.version + 1},${current.body},'inherit')
      `;
      return getWorkflowPrompt(input.key, companionId, tx);
    }
    const [history] = await tx`
      SELECT body FROM agent_prompt_history
      WHERE owner_key='local' AND prompt_key=${input.key}
        AND companion_id IS NOT DISTINCT FROM ${companionId}
        AND version=${input.historyVersion ?? 0}
      ORDER BY id DESC LIMIT 1
    `;
    const body = String(history?.body ?? DEFAULT_WORKFLOW_PROMPTS[input.key]);
    const error = workflowPromptError(input.key, body);
    if (error) throw new WorkspaceError(error, 400);
    const rows = await tx`
      INSERT INTO agent_prompts (id,owner_key,prompt_key,companion_id,body,version)
      VALUES (${crypto.randomUUID()},'local',${input.key},${companionId},${body},${current.version + 1})
      ON CONFLICT (owner_key,prompt_key,companion_id) DO UPDATE SET body=EXCLUDED.body, version=EXCLUDED.version, updated_at=now()
      WHERE agent_prompts.version=${input.version}
      RETURNING body,version,updated_at,companion_id
    `;
    if (!rows[0])
      throw new WorkspaceError(
        "The prompt changed. Reload it before restoring.",
        409,
      );
    await tx`
      INSERT INTO agent_prompt_history (id,owner_key,prompt_key,companion_id,version,body,action)
      VALUES (${crypto.randomUUID()},'local',${input.key},${companionId},${current.version + 1},${body},'restore')
    `;
    return mapWorkflowPrompt(
      input.key,
      rows[0],
      companionId ? "companion" : "owner",
      companionId,
    );
  });
}

export async function listWorkflowPromptHistory(
  key: WorkflowPromptKey,
  companionId?: string | null,
) {
  const rows = await getDb().sql`
    SELECT version, body, action, created_at,
      COALESCE((SELECT json_agg(r.id ORDER BY r.created_at DESC)
        FROM agent_runs r
        WHERE r.owner_key='local'
          AND r.scope->'workflowPrompt'->>'key'=h.prompt_key
          AND r.scope->'workflowPrompt'->>'version'=h.version::text
          AND (
            (h.companion_id IS NULL
              AND r.scope->'workflowPrompt'->>'source'='owner'
              AND r.scope->'workflowPrompt'->>'companionId' IS NULL)
            OR
            (h.companion_id IS NOT NULL
              AND r.scope->'workflowPrompt'->>'source'='companion'
              AND r.scope->'workflowPrompt'->>'companionId'=h.companion_id::text)
          )), '[]'::json) AS run_ids
    FROM agent_prompt_history h
    WHERE h.owner_key='local' AND h.prompt_key=${key}
      AND h.companion_id IS NOT DISTINCT FROM ${companionId ?? null}
    ORDER BY h.version DESC, h.created_at DESC LIMIT 50
  `;
  return rows.map((row) => ({
    version: Number(row.version),
    body: String(row.body),
    action: String(row.action),
    createdAt: new Date(String(row.created_at)).toISOString(),
    runIds: Array.isArray(row.run_ids) ? row.run_ids.map(String) : [],
  }));
}

export async function getQuestAssignmentPrompt(
  sql = getDb().sql,
): Promise<QuestAssignmentPrompt> {
  const [row] = await sql`
    SELECT body, version, updated_at FROM agent_prompts
    WHERE owner_key='local' AND prompt_key=${QUEST_ASSIGNMENT_PROMPT_KEY}
      AND companion_id IS NULL
  `;
  return mapPrompt(row);
}

export async function updateQuestAssignmentPrompt(input: {
  body: string;
  version: number;
}) {
  const prompt = await updateWorkflowPrompt({
    key: QUEST_ASSIGNMENT_PROMPT_KEY,
    ...input,
  });
  return {
    ...prompt,
    key: QUEST_ASSIGNMENT_PROMPT_KEY,
  } as QuestAssignmentPrompt;
}

export async function resetQuestAssignmentPrompt(input: { version: number }) {
  return updateQuestAssignmentPrompt({
    body: DEFAULT_QUEST_ASSIGNMENT_PROMPT,
    version: input.version,
  });
}
