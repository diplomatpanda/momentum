import { getDb } from "./client";
import type {
  Milestone,
  Project,
  ProjectCheckpoint,
  ProjectEvent,
  ProjectState,
  QuestStatus,
  Workspace,
  ProjectView,
  ProjectOverview,
  QuestView,
} from "../workspace";
import { nextActionableQuest, WorkspaceError } from "../workspace";
import { recordProjectEvent } from "./project-events";
import { mapQuestRow } from "./workspace-projections";
import { getWorkspaceLibrary } from "./workspace-library";
import { readQuestPrerequisites } from "./quest-prerequisites";

type Row = Record<string, unknown>;

function addPrerequisites(
  quests: ReturnType<typeof mapQuestRow>[],
  edges: Awaited<ReturnType<typeof readQuestPrerequisites>>,
) {
  const byQuest = new Map<string, typeof edges>();
  for (const item of edges)
    byQuest.set(item.questId, [...(byQuest.get(item.questId) ?? []), item]);
  return quests.map((quest) => {
    const prerequisites = byQuest.get(quest.id) ?? [];
    return {
      ...quest,
      prerequisites,
      prerequisiteBlocked: prerequisites.some(
        (item) => item.prerequisiteStatus !== "done",
      ),
    };
  });
}

function date(value: unknown) {
  return value instanceof Date ? value.toISOString() : String(value);
}
function project(row: Row): Project {
  return {
    id: String(row.id),
    name: String(row.name),
    description: String(row.description ?? ""),
    state: String(row.state) as ProjectState,
    archivedFromState: row.archived_from_state
      ? (String(row.archived_from_state) as Exclude<ProjectState, "archived">)
      : null,
    checkpoint: row.checkpoint_at
      ? {
          lastDecision: String(row.last_decision),
          nextAction: String(row.next_action),
          savedAt: date(row.checkpoint_at),
        }
      : null,
    createdAt: date(row.created_at),
    updatedAt: date(row.updated_at),
    version: Number(row.version),
  };
}
function milestone(row: Row): Milestone {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    title: String(row.title),
    position: Number(row.position),
    completedAt: row.completed_at ? date(row.completed_at) : null,
    version: Number(row.version),
  };
}
function event(row: Row): ProjectEvent {
  let value: unknown = row.payload;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      value = null;
    }
  }
  const payload =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    type: String(row.event_type),
    payload,
    createdAt: date(row.created_at),
  };
}

export async function getWorkspace(): Promise<Workspace> {
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const [projects, quests] = await Promise.all([
      tx`SELECT * FROM projects ORDER BY updated_at DESC, id`,
      tx`SELECT * FROM quests ORDER BY updated_at DESC, id`,
    ]);
    const mapped = quests.map(mapQuestRow);
    const edges = await readQuestPrerequisites(
      tx,
      mapped.map((quest) => quest.id),
    );
    return {
      projects: projects.map(project),
      quests: addPrerequisites(mapped, edges),
    };
  });
}

export async function getProjectOverview(
  id: string,
): Promise<ProjectOverview | null> {
  const { sql } = getDb();
  const snapshot = await sql.begin(
    "isolation level repeatable read read only",
    async (tx) => {
      const [projects, milestones, quests, events, pendingReview] =
        await Promise.all([
          tx`SELECT * FROM projects WHERE id = ${id} AND owner_key='local'`,
          tx`SELECT * FROM project_milestones WHERE project_id = ${id} AND owner_key='local' ORDER BY position, id`,
          tx`SELECT q.*,r.id AS active_run_id,
              (SELECT r_latest.status FROM agent_runs r_latest
               WHERE r_latest.quest_id=q.id AND r_latest.owner_key='local'
               ORDER BY r_latest.created_at DESC, r_latest.id DESC
               LIMIT 1) AS latest_run_status
          FROM quests q
          LEFT JOIN agent_runs r ON r.quest_id=q.id AND r.owner_key='local' AND (
            r.status IN ('queued','running','awaiting_approval')
            OR (r.status='completed' AND r.review_state='pending')
          )
          WHERE q.project_id = ${id} AND q.owner_key='local' ORDER BY q.updated_at DESC,q.id`,
          tx`SELECT * FROM project_events WHERE project_id = ${id} AND owner_key='local' AND event_type <> 'project_created' ORDER BY created_at DESC, id DESC LIMIT 5`,
          tx`SELECT q.id AS quest_id,q.title AS quest_title,r.id AS run_id,
                  r.status AS run_status,r.review_state
          FROM quests q
          LEFT JOIN LATERAL (
            SELECT r_latest.id,r_latest.status,r_latest.review_state
            FROM agent_runs r_latest
            WHERE r_latest.owner_key='local' AND r_latest.quest_id=q.id
            ORDER BY r_latest.created_at DESC,r_latest.id DESC
            LIMIT 1
          ) r ON true
          WHERE q.owner_key='local' AND q.project_id=${id}
            AND r.id IS NOT NULL
            AND (r.status='awaiting_approval'
              OR (r.status='completed' AND r.review_state='pending'))
          ORDER BY CASE WHEN r.status='awaiting_approval' THEN 0
                        WHEN r.status='completed' THEN 1
                        ELSE 2 END,
                   q.updated_at DESC,q.id
          LIMIT 1`,
        ]);
      if (!projects[0]) return null;
      const mapped = quests.map(mapQuestRow);
      const edges = await readQuestPrerequisites(
        tx,
        mapped.map((quest) => quest.id),
      );
      return {
        project: project(projects[0]),
        milestones: milestones.map(milestone),
        quests: addPrerequisites(mapped, edges),
        events: events.map(event),
        pendingReview: pendingReview[0]
          ? {
              runId: String(pendingReview[0].run_id),
              questId: String(pendingReview[0].quest_id),
              questTitle: String(pendingReview[0].quest_title),
              status: String(pendingReview[0].run_status) as
                "awaiting_approval" | "completed",
            }
          : null,
        blockedQuestIds: new Set(
          quests
            .filter((row) => row.latest_run_status === "blocked")
            .map((row) => String(row.id)),
        ),
      };
    },
  );
  if (!snapshot) return null;
  const view: ProjectView = {
    project: snapshot.project,
    milestones: snapshot.milestones,
    quests: snapshot.quests,
    events: snapshot.events,
  };
  const blockedQuestIds = snapshot.blockedQuestIds;
  const linkedSources = await getWorkspaceLibrary("project", id).catch(
    () => null,
  );
  const nextQuest =
    view.project.state === "archived"
      ? null
      : nextActionableQuest(
          view.quests.filter((quest) => !blockedQuestIds.has(quest.id)),
        );

  return {
    ...view,
    milestoneProgress: {
      completed: view.milestones.filter((item) => item.completedAt !== null)
        .length,
      total: view.milestones.length,
    },
    nextQuest: nextQuest
      ? {
          id: nextQuest.id,
          title: nextQuest.title,
          status: nextQuest.status,
        }
      : null,
    linkedSources: linkedSources?.items ?? null,
    pendingReview:
      snapshot.project.state === "archived" ? null : snapshot.pendingReview,
  };
}

export async function getQuestView(id: string): Promise<QuestView | null> {
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const [quests, projects] = await Promise.all([
      tx`SELECT * FROM quests WHERE id = ${id}`,
      tx`SELECT * FROM projects ORDER BY updated_at DESC, id`,
    ]);
    if (!quests[0]) return null;
    const mapped = mapQuestRow(quests[0]);
    const projectQuests = mapped.projectId
      ? await tx`SELECT * FROM quests WHERE project_id=${mapped.projectId} ORDER BY title,id`
      : [];
    const mappedProjectQuests = projectQuests.map(mapQuestRow);
    const edges = await readQuestPrerequisites(tx, [
      mapped.id,
      ...mappedProjectQuests.map((quest) => quest.id),
    ]);
    const byQuest = new Map<string, ReturnType<typeof mapQuestRow>>(
      addPrerequisites(mappedProjectQuests, edges).map((quest) => [
        quest.id,
        quest,
      ]),
    );
    return {
      quest: addPrerequisites([mapped], edges)[0],
      projects: projects.map(project),
      projectQuests: [...byQuest.values()],
    };
  });
}

export type CreateProjectInput = {
  requestId: string;
  name: string;
  description?: string;
};
export async function createProject(input: CreateProjectInput) {
  const { sql } = getDb();
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  return sql.begin(async (tx) => {
    const inserted =
      await tx`INSERT INTO projects (id, request_id, name, description, created_at, updated_at) VALUES (${id}, ${input.requestId}, ${input.name}, ${input.description ?? ""}, ${now}, ${now}) ON CONFLICT (request_id) DO NOTHING RETURNING *`;
    if (inserted[0]) {
      await recordProjectEvent(tx, id, "project_created", { name: input.name });
      return project(inserted[0]);
    }
    const existing =
      await tx`SELECT * FROM projects WHERE request_id = ${input.requestId}`;
    if (!existing[0])
      throw new WorkspaceError("Project request could not be completed.", 409);
    // Request IDs are idempotency keys. A retry returns the original record,
    // even when the client has since changed its local draft.
    return project(existing[0]);
  });
}

export type CreateQuestInput = {
  requestId: string;
  title: string;
  notes?: string;
  projectId?: string | null;
  estimateMinutes?: number | null;
  blockedReason?: string | null;
};
export async function createQuest(input: CreateQuestInput) {
  const { sql } = getDb();
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  return sql.begin(async (tx) => {
    const existing =
      await tx`SELECT * FROM quests WHERE request_id = ${input.requestId}`;
    if (existing[0]) return mapQuestRow(existing[0]);
    if (input.projectId) {
      const p =
        await tx`SELECT state FROM projects WHERE id = ${input.projectId} FOR UPDATE`;
      if (!p[0]) throw new WorkspaceError("Project not found.", 404);
      if (p[0].state === "archived")
        throw new WorkspaceError(
          "Restore the project before adding quests.",
          409,
        );
    }
    const inserted =
      await tx`INSERT INTO quests (id, request_id, project_id, title, notes, estimate_minutes, blocked_reason, created_at, updated_at) VALUES (${id}, ${input.requestId}, ${input.projectId ?? null}, ${input.title}, ${input.notes ?? ""}, ${input.estimateMinutes ?? null}, ${input.blockedReason?.trim() || null}, ${now}, ${now}) ON CONFLICT (request_id) DO NOTHING RETURNING *`;
    if (inserted[0]) {
      if (input.projectId)
        await recordProjectEvent(tx, input.projectId, "quest_created", {
          questId: id,
          title: input.title,
        });
      return mapQuestRow(inserted[0]);
    }
    const retry =
      await tx`SELECT * FROM quests WHERE request_id = ${input.requestId}`;
    if (!retry[0])
      throw new WorkspaceError("Quest request could not be completed.", 409);
    return mapQuestRow(retry[0]);
  });
}

export type UpdateProjectInput = {
  version: number;
  name?: string;
  description?: string;
  state?: ProjectState;
  action?: "restore" | "resume";
  checkpoint?: Omit<ProjectCheckpoint, "savedAt">;
};
export async function updateProject(id: string, input: UpdateProjectInput) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const current =
      await tx`SELECT * FROM projects WHERE id = ${id} FOR UPDATE`;
    if (!current[0]) return null;
    if (Number(current[0].version) !== input.version)
      return { conflict: true as const, project: project(current[0]) };
    if (current[0].state === "archived" && input.action !== "restore")
      throw new WorkspaceError("Restore the project before editing it.", 409);
    if (input.action === "restore" && current[0].state !== "archived")
      throw new WorkspaceError("Only archived projects can be restored.", 409);
    if (input.action === "resume" && current[0].state !== "paused")
      throw new WorkspaceError("Only paused projects can be resumed.", 409);
    const previous = project(current[0]);
    const nextState =
      input.action === "restore"
        ? (previous.archivedFromState ?? "idea")
        : input.action === "resume"
          ? "active"
          : (input.state ?? previous.state);
    const archivedFrom = nextState === "archived" ? previous.state : null;
    const nextName = input.name ?? previous.name;
    const nextDescription = input.description ?? previous.description;
    const checkpointChanged =
      input.checkpoint !== undefined &&
      (input.checkpoint.lastDecision !==
        (previous.checkpoint?.lastDecision ?? "") ||
        input.checkpoint.nextAction !==
          (previous.checkpoint?.nextAction ?? ""));
    if (
      nextName === previous.name &&
      nextDescription === previous.description &&
      nextState === previous.state &&
      !checkpointChanged
    )
      return { conflict: false as const, project: previous };
    if (
      nextState !== previous.state &&
      (nextState === "archived" || nextState === "done")
    ) {
      const [unresolved] = await tx`
        SELECT 1 FROM agent_runs r JOIN quests q ON q.id=r.quest_id
        WHERE q.project_id=${id} AND (
          r.status IN ('queued','running','awaiting_approval')
          OR (r.status='completed' AND r.review_state='pending')
        ) LIMIT 1
      `;
      if (unresolved)
        throw new WorkspaceError(
          "Resolve this project’s simulations before closing it.",
          409,
        );
    }
    const now = new Date().toISOString();
    const rows = await tx`
      UPDATE projects SET name = ${nextName}, description = ${nextDescription},
        state = ${nextState}, archived_from_state = ${archivedFrom},
        last_decision = ${input.checkpoint?.lastDecision ?? previous.checkpoint?.lastDecision ?? ""},
        next_action = ${input.checkpoint?.nextAction ?? previous.checkpoint?.nextAction ?? ""},
        checkpoint_at = ${checkpointChanged ? now : (previous.checkpoint?.savedAt ?? null)},
        updated_at = ${now}, version = version + 1
      WHERE id = ${id} AND version = ${input.version} RETURNING *
    `;
    if (checkpointChanged) {
      await recordProjectEvent(tx, id, "checkpoint_saved", {});
    } else {
      const type =
        input.action === "restore"
          ? "project_restored"
          : input.action === "resume"
            ? "project_resumed"
            : nextState !== previous.state
              ? "project_state_changed"
              : "project_updated";
      await recordProjectEvent(tx, id, type, {
        from: previous.state,
        to: nextState,
        name: { from: previous.name, to: nextName },
        descriptionChanged: previous.description !== nextDescription,
      });
    }
    return { conflict: false as const, project: project(rows[0]) };
  });
}

export type UpdateQuestInput = {
  version: number;
  title?: string;
  notes?: string;
  projectId?: string | null;
  estimateMinutes?: number | null;
  status?: QuestStatus;
  blockedReason?: string | null;
};
export async function updateQuest(id: string, input: UpdateQuestInput) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const current =
      await tx`SELECT q.*, p.state AS project_state FROM quests q LEFT JOIN projects p ON p.id=q.project_id WHERE q.id=${id} FOR UPDATE OF q`;
    if (!current[0]) return null;
    if (Number(current[0].version) !== input.version)
      return { conflict: true as const, quest: mapQuestRow(current[0]) };
    const sourceProjectId = current[0].project_id
      ? String(current[0].project_id)
      : null;
    const targetProjectId =
      input.projectId === undefined || input.projectId === null
        ? null
        : input.projectId;
    const projectIds = [sourceProjectId, targetProjectId]
      .filter((value): value is string => Boolean(value))
      .sort();
    const lockedProjects: Row[] = [];
    for (const projectId of projectIds) {
      const rows =
        await tx`SELECT id, state FROM projects WHERE id = ${projectId} FOR UPDATE`;
      if (rows[0]) lockedProjects.push(rows[0]);
    }
    const sourceProject = lockedProjects.find(
      (row) => String(row.id) === sourceProjectId,
    );
    const targetProject = lockedProjects.find(
      (row) => String(row.id) === targetProjectId,
    );
    if (sourceProject?.state === "archived")
      throw new WorkspaceError(
        "Restore the project before editing its quests.",
        409,
      );
    if (!sourceProject && sourceProjectId)
      throw new WorkspaceError("Project not found.", 404);
    if (!targetProject && targetProjectId)
      throw new WorkspaceError("Project not found.", 404);
    if (targetProject?.state === "archived")
      throw new WorkspaceError(
        "Restore the project before moving a quest there.",
        409,
      );
    const nextTitle = input.title ?? String(current[0].title);
    const nextNotes = input.notes ?? String(current[0].notes);
    const nextProjectId =
      input.projectId === undefined ? sourceProjectId : input.projectId;
    if (nextProjectId !== sourceProjectId) {
      const [incident] = await tx`
        SELECT 1 FROM quest_prerequisites
        WHERE owner_key='local' AND removed_at IS NULL
          AND (quest_id=${id} OR prerequisite_quest_id=${id})
        LIMIT 1
      `;
      if (incident)
        throw new WorkspaceError(
          "Remove this quest’s active prerequisite links before moving it.",
          409,
        );
    }
    const nextEstimate =
      input.estimateMinutes === undefined
        ? current[0].estimate_minutes
        : input.estimateMinutes;
    const nextStatus = input.status ?? String(current[0].status);
    if (nextStatus !== current[0].status || nextProjectId !== sourceProjectId) {
      const [unresolved] = await tx`
        SELECT 1 FROM agent_runs
        WHERE quest_id=${id} AND (
          status IN ('queued','running','awaiting_approval')
          OR (status='completed' AND review_state='pending')
        ) LIMIT 1
      `;
      if (unresolved)
        throw new WorkspaceError(
          "Resolve the open simulation from its run page before moving this quest.",
          409,
        );
    }
    const nextBlockedReason =
      input.blockedReason === undefined
        ? current[0].blocked_reason
        : input.blockedReason?.trim() || null;
    if (
      nextTitle === current[0].title &&
      nextNotes === current[0].notes &&
      nextProjectId === sourceProjectId &&
      nextEstimate === current[0].estimate_minutes &&
      nextStatus === current[0].status &&
      nextBlockedReason === current[0].blocked_reason
    )
      return { conflict: false as const, quest: mapQuestRow(current[0]) };
    const rows =
      await tx`UPDATE quests SET title=${nextTitle}, notes=${nextNotes}, project_id=${nextProjectId}, estimate_minutes=${nextEstimate}, status=${nextStatus}, blocked_reason=${nextBlockedReason}, updated_at=${new Date().toISOString()}, version=version+1 WHERE id=${id} AND version=${input.version} RETURNING *`;
    if (!rows[0])
      return {
        conflict: true as const,
        quest: mapQuestRow((await tx`SELECT * FROM quests WHERE id=${id}`)[0]),
      };
    const projectId = rows[0].project_id ? String(rows[0].project_id) : null;
    if (sourceProjectId && sourceProjectId !== projectId)
      await recordProjectEvent(tx, sourceProjectId, "quest_moved_out", {
        questId: id,
        title: nextTitle,
      });
    if (projectId)
      await recordProjectEvent(
        tx,
        projectId,
        sourceProjectId !== projectId ? "quest_moved_in" : "quest_updated",
        {
          questId: id,
          title: { from: current[0].title, to: nextTitle },
          status: { from: current[0].status, to: nextStatus },
          projectId: { from: sourceProjectId, to: projectId },
        },
      );
    return { conflict: false as const, quest: mapQuestRow(rows[0]) };
  });
}

export async function createMilestone(
  projectId: string,
  input: { requestId: string; title: string },
) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const existing =
      await tx`SELECT * FROM project_milestones WHERE request_id=${input.requestId}`;
    if (existing[0]) return milestone(existing[0]);
    const p =
      await tx`SELECT state FROM projects WHERE id=${projectId} FOR UPDATE`;
    if (!p[0]) throw new WorkspaceError("Project not found.", 404);
    if (p[0].state === "archived")
      throw new WorkspaceError(
        "Restore the project before adding milestones.",
        409,
      );
    const lockedExisting =
      await tx`SELECT * FROM project_milestones WHERE request_id=${input.requestId}`;
    if (lockedExisting[0]) return milestone(lockedExisting[0]);
    const pos =
      await tx`SELECT COALESCE(MAX(position), -1) + 1 AS position FROM project_milestones WHERE project_id=${projectId}`;
    const rows =
      await tx`INSERT INTO project_milestones (id, request_id, project_id, title, position) VALUES (${crypto.randomUUID()}, ${input.requestId}, ${projectId}, ${input.title}, ${Number(pos[0].position)}) RETURNING *`;
    await recordProjectEvent(tx, projectId, "milestone_created", {
      milestoneId: rows[0].id,
      title: input.title,
    });
    return milestone(rows[0]);
  });
}

export async function updateMilestone(
  projectId: string,
  milestoneId: string,
  input: { version: number; title?: string; completed?: boolean },
) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const current =
      await tx`SELECT m.*, p.state AS project_state FROM project_milestones m JOIN projects p ON p.id=m.project_id WHERE m.id=${milestoneId} AND m.project_id=${projectId} FOR UPDATE`;
    if (!current[0]) return null;
    if (current[0].project_state === "archived")
      throw new WorkspaceError(
        "Restore the project before editing milestones.",
        409,
      );
    if (Number(current[0].version) !== input.version)
      return { conflict: true as const, milestone: milestone(current[0]) };
    const previousCompletedAt = milestone(current[0]).completedAt;
    const completedAt =
      input.completed === undefined
        ? previousCompletedAt
        : input.completed
          ? (previousCompletedAt ?? new Date().toISOString())
          : null;
    const nextTitle = input.title ?? String(current[0].title);
    if (nextTitle === current[0].title && completedAt === previousCompletedAt)
      return { conflict: false as const, milestone: milestone(current[0]) };
    const rows =
      await tx`UPDATE project_milestones SET title=${input.title ?? current[0].title}, completed_at=${completedAt}, version=version+1 WHERE id=${milestoneId} AND version=${input.version} RETURNING *`;
    if (!rows[0])
      return {
        conflict: true as const,
        milestone: milestone(
          (
            await tx`SELECT * FROM project_milestones WHERE id=${milestoneId}`
          )[0],
        ),
      };
    await recordProjectEvent(tx, projectId, "milestone_updated", {
      milestoneId,
      title: { from: current[0].title, to: nextTitle },
      completed: {
        from: Boolean(current[0].completed_at),
        to: Boolean(completedAt),
      },
    });
    return { conflict: false as const, milestone: milestone(rows[0]) };
  });
}
