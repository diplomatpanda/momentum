import { getDb } from "./client";
import {
  DEFAULT_QUEST_ASSIGNMENT_PROMPT,
  QUEST_ASSIGNMENT_PROMPT_KEY,
  questAssignmentPromptError,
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

export async function getQuestAssignmentPrompt(
  sql = getDb().sql,
): Promise<QuestAssignmentPrompt> {
  const [row] = await sql`
    SELECT body, version, updated_at FROM agent_prompts
    WHERE owner_key='local' AND prompt_key=${QUEST_ASSIGNMENT_PROMPT_KEY}
  `;
  return mapPrompt(row);
}

export async function updateQuestAssignmentPrompt(input: {
  body: string;
  version: number;
}) {
  const error = questAssignmentPromptError(input.body);
  if (error) throw new WorkspaceError(error, 400);
  const { sql } = getDb();
  if (input.version === 1) {
    const inserted = await sql`
      INSERT INTO agent_prompts (id, owner_key, prompt_key, body, version)
      VALUES (${crypto.randomUUID()}, 'local', ${QUEST_ASSIGNMENT_PROMPT_KEY}, ${input.body}, 2)
      ON CONFLICT (owner_key, prompt_key) DO NOTHING
      RETURNING body, version, updated_at
    `;
    if (inserted[0]) return mapPrompt(inserted[0]);
  }
  const rows = await sql`
    UPDATE agent_prompts
    SET body=${input.body}, version=version+1, updated_at=now()
    WHERE owner_key='local' AND prompt_key=${QUEST_ASSIGNMENT_PROMPT_KEY}
      AND version=${input.version}
    RETURNING body, version, updated_at
  `;
  if (!rows[0]) {
    throw new WorkspaceError(
      "The prompt changed. Reload it before saving.",
      409,
    );
  }
  return mapPrompt(rows[0]);
}

export async function resetQuestAssignmentPrompt(input: { version: number }) {
  return updateQuestAssignmentPrompt({
    body: DEFAULT_QUEST_ASSIGNMENT_PROMPT,
    version: input.version,
  });
}
