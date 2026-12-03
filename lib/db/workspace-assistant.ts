import { createHash, randomUUID } from "node:crypto";
import { WorkspaceError } from "../workspace";
import { getDb } from "./client";
import { isItemId } from "./http";
import { insertQuestTx } from "./workspace";

type Sql = ReturnType<typeof getDb>["sql"];
type History = { role: "user" | "assistant"; text: string }[];
type Context = {
  label: string;
  canCreateTasks: boolean;
  projectId?: string;
  questGroupId?: string;
  projectVersion?: number;
  targetVersion?: number;
  details: Record<string, unknown>;
};

const labels: Record<string, string> = {
  "/": "Hideout",
  "/tasks": "Tasks",
  "/quests": "Quests",
  "/library": "Library",
  "/scratch": "Scratch",
  "/settings": "Settings",
};

function missing() {
  return new WorkspaceError("The page context is no longer available.", 404);
}

export function assistantPath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^\/(?:[a-z0-9-]+\/)*[a-z0-9-]*$/i.test(value) &&
    value.length <= 160
  );
}

async function projectContext(sql: Sql, id: string, lock = false) {
  const [project] = await sql`
    SELECT name, left(description, 1500) AS description, state, version,
      left(next_action, 300) AS next_action
    FROM projects WHERE owner_key='local' AND id=${id}
    ${lock ? sql`FOR UPDATE` : sql``}
  `;
  if (!project) throw missing();
  return project;
}

export async function readAssistantContext(
  path: string,
  sql = getDb().sql,
  lock = false,
): Promise<Context> {
  const [, route, section, detail] = path.split("/");
  if (route === "library" && isItemId(section) && !detail) {
    const [note] = await sql`
      SELECT title, left(body, 1800) AS body
      FROM content_items WHERE owner_key='local' AND id=${section}
    `;
    if (!note) throw missing();
    return {
      label: String(note.title),
      canCreateTasks: false,
      details: { note },
    };
  }
  let projectId: string | undefined;
  let questGroupId: string | undefined;
  let targetVersion: number | undefined;
  let label: string | undefined;
  let details: Record<string, unknown> = {};
  if (route === "quests" && section === "projects" && isItemId(detail)) {
    projectId = detail;
  } else if (route === "quests" && isItemId(section) && !detail) {
    const [quest] = await sql`
      SELECT title, left(notes, 1200) AS notes, project_id, version
      FROM quest_groups WHERE owner_key='local' AND id=${section}
      ${lock ? sql`FOR UPDATE` : sql``}
    `;
    if (!quest) throw missing();
    questGroupId = section;
    projectId = quest.project_id ? String(quest.project_id) : undefined;
    targetVersion = Number(quest.version);
    label = String(quest.title);
    details = { quest: { title: quest.title, notes: quest.notes } };
  } else if (route === "tasks" && isItemId(section) && !detail) {
    const [task] = await sql`
      SELECT title, left(notes, 1200) AS notes, project_id, status
      FROM quests WHERE owner_key='local' AND id=${section}
    `;
    if (!task) throw missing();
    const project = task.project_id
      ? await projectContext(sql, String(task.project_id))
      : null;
    return {
      label: String(task.title),
      canCreateTasks: false,
      details: {
        task: { title: task.title, notes: task.notes, status: task.status },
        project,
      },
    };
  } else if (route === "quests" && section === "areas" && isItemId(detail)) {
    const [area] =
      await sql`SELECT id, name FROM project_areas WHERE owner_key='local' AND id=${detail}`;
    if (!area) throw missing();
    const projects = await sql`
      SELECT left(name, 100) AS name, state FROM projects
      WHERE owner_key='local' AND area_id=${detail} AND state <> 'archived'
      ORDER BY updated_at DESC, id LIMIT 12
    `;
    return {
      label: String(area.name),
      canCreateTasks: false,
      details: { area: area.name, projects },
    };
  } else {
    label = labels[path] ?? "Momentum";
    if (path === "/" || path === "/quests" || path === "/tasks") {
      const projects = await sql`
        SELECT left(name, 100) AS name, state FROM projects
        WHERE owner_key='local' AND state NOT IN ('archived', 'done')
        ORDER BY updated_at DESC, id LIMIT 12
      `;
      details = { page: label, projects };
    }
    return { label, canCreateTasks: false, details };
  }
  const project = projectId ? await projectContext(sql, projectId, lock) : null;
  const tasks = lock
    ? []
    : await sql`
    SELECT left(title, 120) AS title, status FROM quests
    WHERE owner_key='local' AND archived_at IS NULL
      AND ${questGroupId ? sql`quest_group_id=${questGroupId}` : sql`project_id=${projectId ?? null}`}
    ORDER BY updated_at DESC, id LIMIT 15
  `;
  return {
    label: label ?? String(project?.name),
    canCreateTasks: project
      ? !["done", "archived"].includes(String(project.state))
      : Boolean(questGroupId),
    projectId,
    questGroupId,
    targetVersion,
    projectVersion: project ? Number(project.version) : undefined,
    details: { ...details, project, tasks },
  };
}

function publicTurn(row: Record<string, unknown>) {
  return {
    id: row.id,
    status: row.status,
    reply: row.reply,
    tasks: row.tasks,
    applied: row.applied_at !== null,
  };
}

export async function getAssistantTurn(id: string) {
  const { sql } = getDb();
  const [row] = await sql`
    SELECT * FROM workspace_assistant_turns WHERE id=${id}
      AND restore_generation IS NOT DISTINCT FROM
        (SELECT restore_generation FROM offline_sync_state WHERE id=TRUE)
  `;
  if (!row) throw new WorkspaceError("Conversation turn unavailable.", 404);
  return publicTurn(row);
}

export async function queueAssistantTurn(input: {
  requestId: string;
  path: string;
  message: string;
  history: History;
}) {
  const { sql } = getDb();
  const fingerprint = createHash("sha256")
    .update(JSON.stringify(input))
    .digest("hex");
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(7571)`;
    const [sync] =
      await tx`SELECT restore_generation FROM offline_sync_state WHERE id=TRUE`;
    if (!sync) throw new Error("Workspace sync state unavailable.");
    const generation = (sync.restore_generation ?? null) as string | null;
    const [previous] =
      await tx`SELECT * FROM workspace_assistant_turns WHERE request_id=${input.requestId}`;
    if (previous) {
      if (
        previous.fingerprint !== fingerprint ||
        previous.restore_generation !== generation
      )
        throw new WorkspaceError("Start a new assistant request.", 409);
      return publicTurn(previous);
    }
    await tx`DELETE FROM workspace_assistant_turns
      WHERE created_at < now() - interval '7 days' AND status IN ('completed', 'failed')`;
    const [pending] = await tx`
      SELECT count(*)::int AS count FROM workspace_assistant_turns
      WHERE status IN ('queued', 'running')
        AND created_at > now() - interval '5 minutes'
        AND restore_generation IS NOT DISTINCT FROM ${generation}::uuid
    `;
    if (Number(pending.count) >= 3)
      throw new WorkspaceError(
        "The assistant is busy. Try again shortly.",
        429,
      );
    const context = await readAssistantContext(input.path, tx);
    const [row] = await tx`
      INSERT INTO workspace_assistant_turns
        (id, request_id, path, fingerprint, context, message, history, restore_generation)
      VALUES
        (${randomUUID()}, ${input.requestId}, ${input.path}, ${fingerprint},
         ${JSON.stringify(context)}::jsonb, ${input.message},
         ${JSON.stringify(input.history)}::jsonb, ${generation})
      RETURNING *
    `;
    return publicTurn(row);
  });
}

export async function applyAssistantTurn(id: string) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const [row] = await tx`
      SELECT * FROM workspace_assistant_turns WHERE id=${id}
        AND restore_generation IS NOT DISTINCT FROM
          (SELECT restore_generation FROM offline_sync_state WHERE id=TRUE)
      FOR UPDATE
    `;
    if (!row) throw new WorkspaceError("Conversation turn unavailable.", 404);
    if (row.applied_at) return publicTurn(row);
    const tasks: unknown = row.tasks;
    if (
      row.status !== "completed" ||
      !Array.isArray(tasks) ||
      !tasks.length ||
      tasks.length > 10
    )
      throw new WorkspaceError("There are no tasks awaiting approval.", 409);
    const context = row.context as Context;
    const latest = await readAssistantContext(String(row.path), tx, true);
    if (
      !context.canCreateTasks ||
      !latest.canCreateTasks ||
      latest.projectId !== context.projectId ||
      latest.questGroupId !== context.questGroupId ||
      latest.projectVersion !== context.projectVersion ||
      latest.targetVersion !== context.targetVersion
    )
      throw new WorkspaceError(
        "The destination changed. Ask for a fresh proposal.",
        409,
      );
    for (const task of tasks) {
      if (
        !task ||
        typeof task.title !== "string" ||
        !task.title.trim() ||
        task.title.length > 200 ||
        /[\u0000-\u001f]/.test(task.title) ||
        typeof task.notes !== "string" ||
        task.notes.includes("\0") ||
        task.notes.length > 2000
      )
        throw new WorkspaceError("The task proposal is invalid.", 409);
      await insertQuestTx(tx, {
        requestId: randomUUID(),
        title: task.title.trim(),
        notes: task.notes,
        projectId: latest.projectId ?? null,
        questGroupId: latest.questGroupId,
      });
    }
    const [applied] = await tx`
      UPDATE workspace_assistant_turns SET applied_at=now() WHERE id=${id} RETURNING *
    `;
    return publicTurn(applied);
  });
}
