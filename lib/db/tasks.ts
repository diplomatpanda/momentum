import { createHash } from "node:crypto";
import { getDb } from "./client";
import { insertQuestTx, type CreateQuestInput } from "./workspace";
import { WorkspaceError } from "../workspace";
import {
  currentWorkspaceWeek,
  previousMondayForWeekStart,
} from "../weekly-shortlist";
import { lockWeeklyWrite } from "./weekly-lock";
import { rolloverInTransaction } from "./weekly-rollover";

export type CreateTaskInput = CreateQuestInput & {
  addToThisWeek?: boolean;
  expectedWeekStart?: string;
  previousWeekConfirmed?: boolean;
};

async function prepareCurrentWeek(
  tx: ReturnType<typeof getDb>["sql"],
  expectedWeekStart?: string,
  previousWeekConfirmed = false,
) {
  const currentWeek = currentWorkspaceWeek();
  const weekStart =
    previousWeekConfirmed &&
    expectedWeekStart === previousMondayForWeekStart(currentWeek)
      ? expectedWeekStart
      : currentWeek;
  if (expectedWeekStart && expectedWeekStart !== weekStart)
    throw new WorkspaceError(
      "This week changed while the form was open. Review the current week before creating the task.",
      409,
    );
  await rolloverInTransaction(tx, currentWeek);
  await lockWeeklyWrite(tx, weekStart);
  const [week] = await tx`
    SELECT version FROM weekly_weeks
    WHERE owner_key='local' AND week_start=${weekStart}
    FOR UPDATE
  `;
  return { weekStart, hasWeek: Boolean(week) };
}

async function addTaskToCurrentWeek(
  tx: ReturnType<typeof getDb>["sql"],
  taskId: string,
  weekStart: string,
  hasWeek: boolean,
) {
  if (!hasWeek) {
    await tx`
      INSERT INTO weekly_weeks (owner_key, week_start, version)
      VALUES ('local', ${weekStart}, 1)
      ON CONFLICT (owner_key, week_start) DO NOTHING
    `;
  } else {
    await tx`
      UPDATE weekly_weeks SET version=version+1
      WHERE owner_key='local' AND week_start=${weekStart}
    `;
  }
  const [{ position }] = await tx`
    SELECT COALESCE(max(position) + 1, 0)::int AS position
    FROM weekly_quest_memberships
    WHERE owner_key='local' AND week_start=${weekStart}
  `;
  await tx`
    INSERT INTO weekly_quest_memberships
      (owner_key, week_start, quest_id, position)
    VALUES ('local', ${weekStart}, ${taskId}, ${position})
  `;
}

export async function createTask(input: CreateTaskInput) {
  const { sql } = getDb();
  const {
    addToThisWeek,
    expectedWeekStart,
    previousWeekConfirmed,
    ...questInput
  } = input;
  const digest = createHash("sha256")
    .update(
      JSON.stringify(
        addToThisWeek
          ? {
              ...questInput,
              addToThisWeek,
              expectedWeekStart,
              ...(previousWeekConfirmed && { previousWeekConfirmed }),
            }
          : questInput,
      ),
    )
    .digest("hex");
  return sql.begin(async (tx) => {
    // Serialize identical request IDs before validating project state or inserting.
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${input.requestId}, 614))`;
    const [existing] = await tx`
      SELECT id, task_request_digest FROM quests
      WHERE owner_key = 'local' AND request_id = ${input.requestId}
    `;
    if (existing && existing.task_request_digest !== digest)
      throw new WorkspaceError(
        "This request ID belongs to different task details.",
      );

    if (existing) {
      // insertQuestTx resolves the existing request row; do not insert a
      // second task when a committed response is retried.
      const insert = await insertQuestTx(tx, questInput);
      return { task: insert.entity, created: false };
    }

    const currentWeek = addToThisWeek
      ? await prepareCurrentWeek(tx, expectedWeekStart, previousWeekConfirmed)
      : null;

    const insert = await insertQuestTx(tx, questInput);
    if (!insert.created)
      throw new WorkspaceError(
        "This request ID belongs to an existing record.",
      );
    await tx`
      UPDATE quests SET task_request_digest = ${digest}
      WHERE owner_key = 'local' AND id = ${insert.entity.id}
    `;
    if (currentWeek)
      await addTaskToCurrentWeek(
        tx,
        insert.entity.id,
        currentWeek.weekStart,
        currentWeek.hasWeek,
      );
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
