import { getDb, newEntityId } from "./client";
import { WorkspaceError, type QuestGroup, type TaskStatus } from "../workspace";

type Sql = ReturnType<typeof getDb>["sql"];
type GroupRow = {
  id: string;
  title: string;
  notes: string;
  project_id: string | null;
  project_name: string | null;
  project_state: string | null;
  version: number;
  total: number;
  completed: number;
};

const OWNER = "local";

function toGroup(row: GroupRow): QuestGroup {
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    projectId: row.project_id,
    projectName: row.project_name,
    archived: row.project_state === "archived",
    version: row.version,
    progress: { total: row.total, completed: row.completed },
  };
}

function groupSelect(sql: Sql) {
  return sql`
    SELECT g.id, g.title, g.notes, g.project_id, g.version,
      p.name AS project_name, p.state AS project_state,
      (count(t.id) FILTER (WHERE t.archived_at IS NULL))::int AS total,
      (count(t.id) FILTER (WHERE t.archived_at IS NULL AND t.status = 'done'))::int AS completed
    FROM quest_groups g
    LEFT JOIN projects p ON p.owner_key = g.owner_key AND p.id = g.project_id
    LEFT JOIN quests t ON t.owner_key = g.owner_key AND t.quest_group_id = g.id
  `;
}

const groupBy = (sql: Sql) => sql`
  GROUP BY g.id, p.id ORDER BY lower(g.title), g.id
`;

export async function listQuestGroups(projectId?: string) {
  const { sql } = getDb();
  const filter = projectId
    ? sql`AND g.project_id = ${projectId}`
    : sql`AND p.state IS DISTINCT FROM 'archived'`;
  const rows = await sql<GroupRow[]>`
    ${groupSelect(sql)} WHERE g.owner_key = ${OWNER} ${filter} ${groupBy(sql)}
  `;
  return rows.map(toGroup);
}

export async function getQuestGroup(id: string) {
  const { sql } = getDb();
  // Read the members and the version used to edit them from one snapshot.
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const [row] = await tx<GroupRow[]>`
      ${groupSelect(tx)} WHERE g.owner_key = ${OWNER} AND g.id = ${id}
      ${groupBy(tx)}
    `;
    if (!row) return null;
    const tasks = await tx<
      {
        id: string;
        title: string;
        status: TaskStatus;
        version: number;
        archived: boolean;
        projectName: string | null;
        blockedReason: string | null;
      }[]
    >`
      SELECT t.id, t.title, t.status, t.version, (t.archived_at IS NOT NULL) AS archived,
        COALESCE(
          NULLIF(t.blocked_reason, ''),
          (
            SELECT 'Waiting on ' || string_agg(prerequisite.title, ', ' ORDER BY prerequisite.title)
            FROM quest_prerequisites qp
            JOIN quests prerequisite
              ON prerequisite.owner_key = qp.owner_key
             AND prerequisite.id = qp.prerequisite_quest_id
            WHERE qp.owner_key = t.owner_key
              AND qp.quest_id = t.id
              AND qp.removed_at IS NULL
              AND prerequisite.status <> 'done'
          )
        ) AS "blockedReason",
        p.name AS "projectName"
      FROM quests t
      LEFT JOIN projects p ON p.owner_key = t.owner_key AND p.id = t.project_id
      WHERE t.owner_key = ${OWNER} AND t.quest_group_id = ${id}
      ORDER BY lower(t.title), t.id
    `;
    return { ...toGroup(row), tasks };
  });
}

export async function getTaskQuest(id: string) {
  const { sql } = getDb();
  const [group] = await sql<{ id: string; title: string }[]>`
    SELECT g.id, g.title FROM quests t
    JOIN quest_groups g ON g.owner_key = t.owner_key AND g.id = t.quest_group_id
    WHERE t.owner_key = ${OWNER} AND t.id = ${id}
  `;
  return group ?? null;
}

export async function listQuestGroupChoices(excludeGroupId?: string) {
  const { sql } = getDb();
  const excluded = excludeGroupId
    ? sql`AND (t.quest_group_id IS NULL OR t.quest_group_id <> ${excludeGroupId})`
    : sql``;
  return sql<
    {
      id: string;
      title: string;
      projectName: string | null;
      groupId: string | null;
      groupTitle: string | null;
      blockedReason: string | null;
    }[]
  >`
    SELECT t.id, t.title, p.name AS "projectName",
      t.quest_group_id AS "groupId", source_group.title AS "groupTitle",
      t.blocked_reason AS "blockedReason"
    FROM quests t
    LEFT JOIN projects p ON p.owner_key = t.owner_key AND p.id = t.project_id
    LEFT JOIN quest_groups source_group ON source_group.owner_key = t.owner_key AND source_group.id = t.quest_group_id
    WHERE t.owner_key = ${OWNER}
      AND t.archived_at IS NULL
      AND p.state IS DISTINCT FROM 'archived'
      ${excluded}
    ORDER BY lower(t.title), t.id
  `;
}

type GroupFields = { title: string; notes: string; projectId: string | null };

async function requireEditableProject(tx: Sql, id: string | null) {
  if (!id) return;
  const [project] = await tx`
    SELECT state FROM projects WHERE owner_key = ${OWNER} AND id = ${id} FOR UPDATE
  `;
  if (!project) throw new WorkspaceError("Project not found.", 404);
  if (project.state === "archived")
    throw new WorkspaceError("Restore the project before editing its quests.");
}

export async function createQuestGroup(
  fields: GroupFields & { requestId: string },
) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${"quest-group-create:" + fields.requestId}, 0))`;
    // Return the original receipt even if the project was archived after the save.
    const [existing] = await tx<{ id: string }[]>`
      SELECT id FROM quest_groups WHERE owner_key = ${OWNER}
        AND request_id = ${fields.requestId}
    `;
    if (existing) return { ...existing, created: false };
    await requireEditableProject(tx, fields.projectId);
    const [group] = await tx<{ id: string }[]>`
      INSERT INTO quest_groups
        (id, owner_key, request_id, project_id, title, notes, created_at, updated_at)
      VALUES
        (${newEntityId("quest", fields.requestId)}, ${OWNER}, ${fields.requestId}, ${fields.projectId},
          ${fields.title}, ${fields.notes}, now(), now())
      ON CONFLICT (request_id) DO NOTHING RETURNING id
    `;
    if (group) return { ...group, created: true };
    const [replay] = await tx`
      SELECT id FROM quest_groups WHERE owner_key = ${OWNER}
        AND request_id = ${fields.requestId}
    `;
    if (!replay)
      throw new WorkspaceError("Quest request could not be completed.");
    return { id: String(replay.id), created: false };
  });
}

export async function updateQuestGroup(
  id: string,
  fields: Partial<GroupFields> & {
    version: number;
    membership?: { taskId: string; action: "add" | "remove" };
  },
) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const [group] = await tx`
      SELECT id, project_id, title, notes, version FROM quest_groups
      WHERE owner_key = ${OWNER} AND id = ${id} FOR NO KEY UPDATE
    `;
    if (!group) return null;
    if (group.version !== fields.version)
      throw new WorkspaceError(
        "This quest changed. Review the current version.",
      );

    const projectId =
      fields.projectId === undefined ? group.project_id : fields.projectId;
    const membership = fields.membership;
    let task:
      | {
          quest_group_id: string | null;
          project_id: string | null;
          archived_at: Date | null;
        }
      | undefined;
    if (membership) {
      [task] = await tx<
        {
          quest_group_id: string | null;
          project_id: string | null;
          archived_at: Date | null;
        }[]
      >`
        SELECT quest_group_id, project_id, archived_at FROM quests
        WHERE owner_key = ${OWNER} AND id = ${membership.taskId} FOR UPDATE
      `;
      if (!task) throw new WorkspaceError("Task not found.", 404);
      if (membership.action === "add" && task.archived_at != null)
        throw new WorkspaceError(
          "Restore the task before adding it to a quest.",
          409,
        );
      if (membership.action === "remove" && task.quest_group_id !== id) {
        throw new WorkspaceError(
          "This task’s quest changed. Refresh and try again.",
        );
      }
    }

    const projectIds = new Set<string>(
      [group.project_id, projectId].filter(Boolean),
    );
    if (membership?.action === "add" && task?.project_id)
      projectIds.add(task.project_id);
    for (const project of [...projectIds].sort()) {
      await requireEditableProject(tx, project);
    }
    if (membership && task) {
      const next = membership.action === "add" ? id : null;
      if (task.quest_group_id === next) return { id, version: fields.version };
      if (task.quest_group_id && task.quest_group_id !== id) {
        await tx`
          UPDATE quest_groups SET version = version + 1, updated_at = now()
          WHERE owner_key = ${OWNER} AND id = ${task.quest_group_id}
        `;
      }
      await tx`
        UPDATE quests SET quest_group_id = ${next}, version = version + 1
        WHERE owner_key = ${OWNER} AND id = ${membership.taskId}
      `;
    }
    const [updated] = await tx<{ id: string; version: number }[]>`
      UPDATE quest_groups SET title = ${fields.title ?? group.title},
        notes = ${fields.notes ?? group.notes}, project_id = ${projectId},
        updated_at = now(), version = version + 1
      WHERE owner_key = ${OWNER} AND id = ${id} RETURNING id, version
    `;
    return updated;
  });
}
