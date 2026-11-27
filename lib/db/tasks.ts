import { createHash } from "node:crypto";
import { getDb } from "./client";
import { insertQuestTx, type CreateQuestInput } from "./workspace";
import { WorkspaceError } from "../workspace";

export async function createTask(input: CreateQuestInput) {
  const { sql } = getDb();
  const digest = createHash("sha256")
    .update(JSON.stringify(input))
    .digest("hex");
  return sql.begin(async (tx) => {
    // Serialize identical request IDs before validating project state or inserting.
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${input.requestId}, 614))`;
    const [existing] = await tx`
      SELECT task_request_digest FROM quests
      WHERE owner_key = 'local' AND request_id = ${input.requestId}
    `;
    if (existing && existing.task_request_digest !== digest)
      throw new WorkspaceError(
        "This request ID belongs to different task details.",
      );

    const insert = await insertQuestTx(tx, input);
    if (!existing) {
      if (!insert.created)
        throw new WorkspaceError(
          "This request ID belongs to an existing record.",
        );
      await tx`
        UPDATE quests SET task_request_digest = ${digest}
        WHERE owner_key = 'local' AND id = ${insert.entity.id}
      `;
    }
    return { task: insert.entity, created: insert.created };
  });
}

export async function listTaskPrerequisiteChoices() {
  const { sql } = getDb();
  return sql<{ id: string; title: string; projectName: string | null }[]>`
    SELECT t.id, t.title, p.name AS "projectName" FROM quests t
    LEFT JOIN projects p ON p.owner_key = t.owner_key AND p.id = t.project_id
    WHERE t.owner_key = 'local' AND p.state IS DISTINCT FROM 'archived'
    ORDER BY lower(t.title), t.id
  `;
}
