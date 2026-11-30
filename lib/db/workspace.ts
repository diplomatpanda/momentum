import { getDb, newEntityId } from "./client";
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
  ProjectArea,
  ProjectBreadcrumb,
  QuestGroup,
  QuestView,
} from "../workspace";
import { WorkspaceError } from "../workspace";
import { recordProjectEvent } from "./project-events";
import {
  buildCompletionTrail,
  lockCompletionTrailRuns,
} from "./completion-trail";
import { selectCompletionQuests } from "../completion-trail";
import { encodeCompletionTrail } from "../completion-trail";
import { mapQuestRow } from "./workspace-projections";
import { getWorkspaceLibrary } from "./workspace-library";
import { recordQuestEvent } from "./quest-events";
import {
  lockQuestEndpoints,
  hasIncompletePrerequisites,
  lockQuestGraph,
  readQuestPrerequisites,
} from "./quest-prerequisites";
import { openRunPredicate } from "./run-state";
import { selectNextQuest } from "./next-quest";
import { lockWeeklyWrite } from "./weekly-lock";
import { rolloverInTransaction } from "./weekly-rollover";
import { currentWorkspaceWeek, validateTimeZone } from "../weekly-shortlist";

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
function dateOnly(value: unknown) {
  return value == null ? null : String(value).slice(0, 10);
}
function priority(value: unknown): 0 | 1 | 2 | 3 | 4 {
  const parsed = Number(value ?? 0);
  return ([0, 1, 2, 3, 4] as const).includes(parsed as 0 | 1 | 2 | 3 | 4)
    ? (parsed as 0 | 1 | 2 | 3 | 4)
    : 0;
}
function breadcrumbs(value: unknown): ProjectBreadcrumb[] {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      value = null;
    }
  }
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    return typeof row.id === "string" && typeof row.name === "string"
      ? [{ id: row.id, name: row.name }]
      : [];
  });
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
    resumeQuestId: row.resume_quest_id ? String(row.resume_quest_id) : null,
    priority: priority(row.priority),
    targetStartDate: dateOnly(row.target_start_date),
    targetEndDate: dateOnly(row.target_end_date),
    createdAt: date(row.created_at),
    updatedAt: date(row.updated_at),
    version: Number(row.version),
    sourceTemplate:
      row.source_template_id &&
      row.source_template_kind &&
      row.source_template_version
        ? {
            id: String(row.source_template_id),
            kind: String(row.source_template_kind) as "project" | "quest",
            version: Number(row.source_template_version),
          }
        : null,
    parentProjectId: row.parent_project_id
      ? String(row.parent_project_id)
      : null,
    parentProjectName: row.parent_project_name
      ? String(row.parent_project_name)
      : null,
    areaId: row.effective_area_id
      ? String(row.effective_area_id)
      : row.area_id
        ? String(row.area_id)
        : null,
    directAreaId: row.area_id ? String(row.area_id) : null,
    areaName: row.effective_area_name
      ? String(row.effective_area_name)
      : row.area_name
        ? String(row.area_name)
        : null,
    inheritedArea: !row.area_id && Boolean(row.effective_area_id),
    breadcrumbs: breadcrumbs(row.breadcrumbs),
  };
}
function area(row: Row): ProjectArea {
  return {
    id: String(row.id),
    name: String(row.name),
    description: String(row.description ?? ""),
    archivedAt: row.archived_at ? date(row.archived_at) : null,
    createdAt: date(row.created_at),
    updatedAt: date(row.updated_at),
    version: Number(row.version),
  };
}
function questGroup(row: Row): QuestGroup {
  return {
    id: String(row.id),
    title: String(row.title),
    notes: String(row.notes ?? ""),
    projectId: row.project_id ? String(row.project_id) : null,
    projectName: row.project_name ? String(row.project_name) : null,
    archived: row.project_state === "archived",
    version: Number(row.version),
    progress: {
      total: Number(row.group_total ?? row.total ?? 0),
      completed: Number(row.group_completed ?? row.completed ?? 0),
    },
  };
}

const projectFields =
  (ownerKey = "local", projectId?: string) =>
  (tx: WorkspaceTx) => {
    const filter = projectId ? tx`AND p.id=${projectId}` : tx``;
    return tx`
  SELECT p.*, parent.name AS parent_project_name,
    effective.area_id AS effective_area_id,
    effective.area_name AS effective_area_name,
    COALESCE(path.breadcrumbs, '[]'::jsonb) AS breadcrumbs
  FROM projects p
  LEFT JOIN projects parent ON parent.id=p.parent_project_id AND parent.owner_key=${ownerKey}
  LEFT JOIN LATERAL (
    WITH RECURSIVE chain(id, parent_project_id, area_id, area_name, depth, visited) AS (
      SELECT p0.id, p0.parent_project_id, p0.area_id, a0.name, 0, ARRAY[p0.id]
      FROM projects p0 LEFT JOIN project_areas a0 ON a0.id=p0.area_id AND a0.owner_key=p0.owner_key
      WHERE p0.id=p.id AND p0.owner_key=${ownerKey}
      UNION ALL
      SELECT parent0.id, parent0.parent_project_id, parent0.area_id, a0.name, c.depth + 1, c.visited || parent0.id
      FROM projects parent0
      LEFT JOIN project_areas a0 ON a0.id=parent0.area_id AND a0.owner_key=parent0.owner_key
      JOIN chain c ON c.parent_project_id=parent0.id
      WHERE parent0.owner_key=${ownerKey} AND NOT parent0.id = ANY(c.visited)
    )
    SELECT area_id, area_name FROM chain
    WHERE area_id IS NOT NULL
    ORDER BY depth
    LIMIT 1
  ) effective ON true
  LEFT JOIN LATERAL (
    WITH RECURSIVE ancestors(id, name, parent_project_id, depth, visited) AS (
      SELECT p0.id, p0.name, p0.parent_project_id, 0, ARRAY[p0.id]
      FROM projects p0 WHERE p0.id=p.id AND p0.owner_key=${ownerKey}
      UNION ALL
      SELECT parent0.id, parent0.name, parent0.parent_project_id, ancestors.depth + 1, ancestors.visited || parent0.id
      FROM projects parent0 JOIN ancestors ON ancestors.parent_project_id=parent0.id
      WHERE parent0.owner_key=${ownerKey} AND NOT parent0.id = ANY(ancestors.visited)
    )
    SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name) ORDER BY depth DESC) AS breadcrumbs
    FROM ancestors WHERE depth > 0
  ) path ON true
  WHERE p.owner_key=${ownerKey} ${filter}
  ORDER BY p.updated_at DESC, p.id
`;
  };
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

export async function listCaptureProjects() {
  const { sql } = getDb();
  return sql<{ id: string; name: string; state: ProjectState }[]>`
    SELECT id, name, state FROM projects
    WHERE owner_key='local' AND state <> 'archived'
    ORDER BY lower(name), id
  `;
}

export async function getWorkspace(options?: {
  includeArchivedTasks?: boolean;
}): Promise<Workspace> {
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const [projects, areas, quests, archived] = await Promise.all([
      projectFields()(tx),
      tx`SELECT * FROM project_areas WHERE owner_key='local' ORDER BY archived_at NULLS FIRST, name, id`,
      tx`SELECT q.*, parent.title AS parent_quest_title, m.title AS milestone_title
         FROM quests q
         LEFT JOIN quests parent ON parent.id=q.parent_quest_id AND parent.owner_key=q.owner_key AND parent.project_id=q.project_id
         LEFT JOIN project_milestones m ON m.id=q.milestone_id AND m.owner_key=q.owner_key AND m.project_id=q.project_id
         WHERE q.owner_key='local' AND q.archived_at IS NULL
         ORDER BY q.updated_at DESC, q.id`,
      options?.includeArchivedTasks
        ? tx`SELECT q.*, parent.title AS parent_quest_title, m.title AS milestone_title
           FROM quests q
           LEFT JOIN quests parent ON parent.id=q.parent_quest_id AND parent.owner_key=q.owner_key AND parent.project_id=q.project_id
           LEFT JOIN project_milestones m ON m.id=q.milestone_id AND m.owner_key=q.owner_key AND m.project_id=q.project_id
           WHERE q.owner_key='local' AND q.archived_at IS NOT NULL
           ORDER BY q.archived_at DESC, q.id`
        : Promise.resolve([] as Row[]),
    ]);
    const mapped = quests.map(mapQuestRow);
    const archivedTasks = archived.map(mapQuestRow);
    const edges = await readQuestPrerequisites(
      tx,
      [...mapped, ...archivedTasks].map((quest) => quest.id),
    );
    const mappedWithEdges = addPrerequisites(mapped, edges);
    const archivedWithEdges = addPrerequisites(archivedTasks, edges);
    return {
      projects: projects.map(project),
      quests: mappedWithEdges,
      areas: areas.map(area),
      ...(options?.includeArchivedTasks
        ? { archivedTasks: archivedWithEdges }
        : {}),
    };
  });
}

/** Return only quests created by the latest immutable coordinator apply. */
export async function latestCoordinatorTaskIds() {
  const { sql } = getDb();
  const [row] = await sql`
    SELECT result
    FROM coordinator_apply_results
    WHERE owner_key='local'
    ORDER BY created_at DESC, id DESC
    LIMIT 1
  `;
  const result = row?.result as { items?: unknown } | undefined;
  if (!result || !Array.isArray(result.items)) return [];
  return result.items.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const value = item as Record<string, unknown>;
    return value.kind === "quest" &&
      value.expectedVersion === null &&
      typeof value.targetId === "string"
      ? [value.targetId]
      : [];
  });
}

type ActivityCursor = { at: string; id: string };

async function readProjectActivity(
  tx: WorkspaceTx,
  id: string,
  after?: ActivityCursor,
) {
  const continuation = after
    ? tx`AND (e.created_at,e.id) > (${after.at}::text::timestamptz,${after.id}::uuid)`
    : tx``;
  const rows = await tx`
    SELECT e.*, to_char(e.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
    FROM project_events e
    JOIN projects p ON p.id=e.project_id AND p.owner_key='local'
    WHERE e.project_id=${id} AND e.owner_key='local'
      AND e.event_type NOT IN ('project_created','checkpoint_saved')
      AND e.created_at >= GREATEST(p.checkpoint_at, (
        SELECT max(paused.created_at) FROM project_events paused
        WHERE paused.project_id=p.id AND paused.owner_key='local'
          AND paused.event_type='project_state_changed' AND paused.payload->>'to'='paused'
      ))
      ${continuation}
    ORDER BY e.created_at,e.id LIMIT 6
  `;
  return {
    eventsSinceCheckpoint: rows.slice(0, 5).map(event),
    activityCursor:
      rows.length > 5
        ? { at: String(rows[4].cursor_at), id: String(rows[4].id) }
        : null,
  };
}

export async function getProjectActivity(id: string, after: ActivityCursor) {
  return readProjectActivity(getDb().sql, id, after);
}

export async function getProjectCheckpointHistory(
  id: string,
  after?: ActivityCursor,
) {
  const { sql } = getDb();
  const params = [id] as string[];
  let cursorClause = "";
  if (after) {
    params.push(after.at, after.id);
    cursorClause = " AND (e.created_at,e.id) < ($2::timestamptz,$3::uuid)";
  }
  const rows = await sql.unsafe(
    "SELECT e.*, to_char(e.created_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS cursor_at " +
      "FROM project_events e JOIN projects p ON p.id=e.project_id AND p.owner_key='local' " +
      "WHERE e.project_id=$1 AND e.owner_key='local' AND e.event_type='checkpoint_saved'" +
      cursorClause +
      " ORDER BY e.created_at DESC,e.id DESC LIMIT 21",
    // postgres's generic unsafe overload infers `never` for a dynamically
    // assembled parameter list; the values are all validated UUID/timestamp
    // strings before reaching this read-only query.
    params as never[],
  );
  return {
    items: rows.slice(0, 20).map(event),
    nextCursor:
      rows.length > 20
        ? { at: String(rows[19].cursor_at), id: String(rows[19].id) }
        : null,
  };
}

export async function getProjectOverview(
  id: string,
): Promise<ProjectOverview | null> {
  const { sql } = getDb();
  const snapshot = await sql.begin(
    "isolation level repeatable read read only",
    async (tx) => {
      const [
        projects,
        milestones,
        quests,
        events,
        eventsSinceCheckpoint,
        activeRun,
        pendingReview,
        nextQuest,
        resumeQuest,
        allProjects,
        subtreeQuests,
        subtreeGroups,
        areaRows,
      ] = await Promise.all([
        projectFields("local", id)(tx),
        tx`SELECT * FROM project_milestones WHERE project_id = ${id} AND owner_key='local' ORDER BY position, id`,
        tx`SELECT q.*, parent.title AS parent_quest_title, m.title AS milestone_title,
              r.id AS active_run_id
          FROM quests q
          LEFT JOIN quests parent ON parent.id=q.parent_quest_id AND parent.owner_key=q.owner_key AND parent.project_id=q.project_id
          LEFT JOIN project_milestones m ON m.id=q.milestone_id AND m.owner_key=q.owner_key AND m.project_id=q.project_id
          LEFT JOIN agent_runs r ON r.quest_id=q.id AND r.owner_key='local' AND (
              ${openRunPredicate(tx, "r")}
          )
          WHERE q.project_id = ${id} AND q.owner_key='local' AND q.archived_at IS NULL
          ORDER BY q.updated_at DESC,q.id`,
        tx`SELECT * FROM project_events WHERE project_id = ${id} AND owner_key='local' AND event_type <> 'project_created' ORDER BY created_at DESC, id DESC LIMIT 5`,
        readProjectActivity(tx, id),
        tx`SELECT q.id AS quest_id,q.title AS quest_title,r.id AS run_id,
                    r.status AS run_status
             FROM quests q
             JOIN LATERAL (
               SELECT r_latest.id,r_latest.status
               FROM agent_runs r_latest
               WHERE r_latest.owner_key='local' AND r_latest.quest_id=q.id
                 AND r_latest.status IN ('queued','running')
               ORDER BY r_latest.created_at DESC,r_latest.id DESC
               LIMIT 1
             ) r ON true
             WHERE q.owner_key='local' AND q.project_id=${id} AND q.archived_at IS NULL
             ORDER BY q.updated_at DESC,q.id LIMIT 1`,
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
          WHERE q.owner_key='local' AND q.project_id=${id} AND q.archived_at IS NULL
            AND r.id IS NOT NULL
            AND (r.status='awaiting_approval'
              OR (r.status='completed' AND r.review_state='pending'))
          ORDER BY CASE WHEN r.status='awaiting_approval' THEN 0
                        WHEN r.status='completed' THEN 1
                        ELSE 2 END,
                   q.updated_at DESC,q.id
          LIMIT 1`,
        selectNextQuest(tx, id),
        tx`SELECT q.id,q.title,q.status,
                  CASE
                    WHEN q.project_id IS DISTINCT FROM p.id THEN 'Moved out of this project'
                    WHEN q.archived_at IS NOT NULL THEN 'Task archived'
                    WHEN q.status='done' THEN 'Already done'
                    WHEN q.status='review' THEN 'Ready for review'
                    WHEN NULLIF(trim(q.blocked_reason), '') IS NOT NULL THEN 'Blocked'
                    WHEN EXISTS (
                      SELECT 1 FROM quest_prerequisites edge
                      JOIN quests required ON required.id=edge.prerequisite_quest_id
                      WHERE edge.quest_id=q.id AND edge.removed_at IS NULL AND required.status <> 'done'
                    ) THEN 'Waiting for a prerequisite'
                    WHEN EXISTS (
                      SELECT 1 FROM agent_runs r WHERE r.quest_id=q.id AND ${openRunPredicate(tx, "r")}
                    ) THEN 'Agent work is unresolved'
                    ELSE NULL
                  END AS reason
           FROM projects p JOIN quests q ON q.id=p.resume_quest_id
           WHERE p.id=${id} AND p.owner_key='local' AND q.owner_key='local'`,
        projectFields()(tx),
        tx`WITH RECURSIVE descendants(id, visited) AS (
             SELECT id, ARRAY[id] FROM projects WHERE id=${id} AND owner_key='local'
             UNION ALL
             SELECT child.id, d.visited || child.id
             FROM projects child JOIN descendants d ON child.parent_project_id=d.id
             WHERE child.owner_key='local' AND NOT child.id = ANY(d.visited)
           )
           SELECT q.*, parent.title AS parent_quest_title, m.title AS milestone_title
           FROM quests q
           LEFT JOIN quests parent ON parent.id=q.parent_quest_id AND parent.owner_key=q.owner_key AND parent.project_id=q.project_id
           LEFT JOIN project_milestones m ON m.id=q.milestone_id AND m.owner_key=q.owner_key AND m.project_id=q.project_id
           WHERE q.owner_key='local' AND q.archived_at IS NULL
             AND q.project_id IN (SELECT id FROM descendants)
           ORDER BY q.updated_at DESC,q.id`,
        tx`WITH RECURSIVE descendants(id, visited) AS (
             SELECT id, ARRAY[id] FROM projects WHERE id=${id} AND owner_key='local'
             UNION ALL
             SELECT child.id, d.visited || child.id
             FROM projects child JOIN descendants d ON child.parent_project_id=d.id
             WHERE child.owner_key='local' AND NOT child.id = ANY(d.visited)
           )
           SELECT g.*, p.name AS project_name, p.state AS project_state,
             count(t.id)::int AS group_total,
             count(t.id) FILTER (WHERE t.status='done')::int AS group_completed
           FROM quest_groups g
           LEFT JOIN projects p ON p.owner_key=g.owner_key AND p.id=g.project_id
           LEFT JOIN quests t ON t.owner_key=g.owner_key AND t.quest_group_id=g.id AND t.archived_at IS NULL
           WHERE g.owner_key='local' AND g.project_id IN (SELECT id FROM descendants)
           GROUP BY g.id,p.id ORDER BY lower(g.title),g.id`,
        tx`SELECT * FROM project_areas WHERE owner_key='local'`,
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
        children: allProjects
          .filter((row) => String(row.parent_project_id ?? "") === id)
          .map(project),
        breadcrumbs: project(projects[0]).breadcrumbs,
        area: areaRows.find(
          (row) => String(row.id) === project(projects[0]).areaId,
        )
          ? area(
              areaRows.find(
                (row) => String(row.id) === project(projects[0]).areaId,
              )!,
            )
          : null,
        subtreeQuests: subtreeQuests.map(mapQuestRow),
        subtreeGroups: subtreeGroups.map(questGroup),
        events: events.map(event),
        activity: eventsSinceCheckpoint,
        activeRun: activeRun[0]
          ? {
              runId: String(activeRun[0].run_id),
              questId: String(activeRun[0].quest_id),
              questTitle: String(activeRun[0].quest_title),
              status: String(activeRun[0].run_status) as "queued" | "running",
            }
          : null,
        resumeQuest: resumeQuest[0]
          ? {
              id: String(resumeQuest[0].id),
              title: String(resumeQuest[0].title),
              status: String(resumeQuest[0].status) as QuestStatus,
              reason: resumeQuest[0].reason
                ? String(resumeQuest[0].reason)
                : null,
            }
          : null,
        pendingReview: pendingReview[0]
          ? {
              runId: String(pendingReview[0].run_id),
              questId: String(pendingReview[0].quest_id),
              questTitle: String(pendingReview[0].quest_title),
              status: String(pendingReview[0].run_status) as
                "awaiting_approval" | "completed",
            }
          : null,
        nextQuest,
      };
    },
  );
  if (!snapshot) return null;
  const view: ProjectView = {
    project: snapshot.project,
    milestones: snapshot.milestones,
    quests: snapshot.quests,
    events: snapshot.events,
    children: snapshot.children,
    breadcrumbs: snapshot.breadcrumbs,
    area: snapshot.area,
    subtreeQuests: snapshot.subtreeQuests,
    subtreeGroups: snapshot.subtreeGroups,
  };
  const linkedSources = await getWorkspaceLibrary("project", id).catch(
    () => null,
  );
  const nextQuest =
    snapshot.nextQuest && view.project.state !== "archived"
      ? snapshot.nextQuest
      : null;

  return {
    ...view,
    milestoneProgress: {
      completed: view.milestones.filter((item) => item.completedAt !== null)
        .length,
      total: view.milestones.length,
    },
    nextQuest: nextQuest
      ? {
          id: String(nextQuest.id),
          title: String(nextQuest.title),
          status: String(nextQuest.status) as QuestStatus,
        }
      : null,
    resumeQuest: snapshot.resumeQuest,
    ...snapshot.activity,
    linkedSources: linkedSources?.items ?? null,
    activeRun: snapshot.activeRun,
    pendingReview:
      snapshot.project.state === "archived" ? null : snapshot.pendingReview,
  };
}

export async function getQuestView(id: string): Promise<QuestView | null> {
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const [quests, projects] = await Promise.all([
      tx`SELECT q.*, parent.title AS parent_quest_title, m.title AS milestone_title
         FROM quests q
         LEFT JOIN quests parent ON parent.id=q.parent_quest_id AND parent.owner_key=q.owner_key AND parent.project_id=q.project_id
         LEFT JOIN project_milestones m ON m.id=q.milestone_id AND m.owner_key=q.owner_key AND m.project_id=q.project_id
         WHERE q.id = ${id} AND q.owner_key='local'`,
      tx`SELECT * FROM projects WHERE owner_key='local' ORDER BY updated_at DESC, id`,
    ]);
    if (!quests[0]) return null;
    const mapped = mapQuestRow(quests[0]);
    const milestones = mapped.projectId
      ? await tx`SELECT * FROM project_milestones WHERE project_id=${mapped.projectId} ORDER BY position,id`
      : [];
    const projectQuests = mapped.projectId
      ? await tx`SELECT q.*, parent.title AS parent_quest_title, m.title AS milestone_title
          FROM quests q
          LEFT JOIN quests parent ON parent.id=q.parent_quest_id AND parent.owner_key=q.owner_key AND parent.project_id=q.project_id
          LEFT JOIN project_milestones m ON m.id=q.milestone_id AND m.owner_key=q.owner_key AND m.project_id=q.project_id
           WHERE q.owner_key='local' AND q.project_id=${mapped.projectId}
             AND q.archived_at IS NULL ORDER BY q.title,q.id`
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
      projectMilestones: milestones.map(milestone),
    };
  });
}

export type CreateProjectInput = {
  requestId: string;
  name: string;
  description?: string;
  priority?: 0 | 1 | 2 | 3 | 4;
  targetWindow?: { start: string | null; end: string | null };
  parentProjectId?: string | null;
  areaId?: string | null;
};
export type TemplateProvenance = {
  id: string;
  kind: "project" | "quest";
  version: number;
};

export type WorkspaceTx = ReturnType<typeof getDb>["sql"];

export async function insertProjectTx(
  tx: WorkspaceTx,
  input: CreateProjectInput,
  ownerKey = "local",
  provenance: TemplateProvenance | null = null,
) {
  const now = new Date().toISOString();
  const id = newEntityId("project", input.requestId);
  if (input.parentProjectId) {
    const [parent] = await tx`
      SELECT id FROM projects WHERE id=${input.parentProjectId} AND owner_key=${ownerKey} FOR SHARE
    `;
    if (!parent) throw new WorkspaceError("Parent project not found.", 404);
  }
  if (input.areaId) {
    const [target] = await tx`
      SELECT id FROM project_areas
      WHERE id=${input.areaId} AND owner_key=${ownerKey} AND archived_at IS NULL
      FOR SHARE
    `;
    if (!target) throw new WorkspaceError("Area not found or archived.", 404);
  }
  const inserted = await tx`
    INSERT INTO projects
      (id, owner_key, request_id, name, description, priority, target_start_date, target_end_date, parent_project_id, area_id, source_template_id, source_template_kind, source_template_version, created_at, updated_at)
    VALUES
      (${id}, ${ownerKey}, ${input.requestId}, ${input.name}, ${input.description ?? ""}, ${input.priority ?? 0}, ${input.targetWindow?.start ?? null}, ${input.targetWindow?.end ?? null}, ${input.parentProjectId ?? null}, ${input.areaId ?? null},
       ${provenance?.id ?? null}, ${provenance?.kind ?? null}, ${provenance?.version ?? null}, ${now}, ${now})
    ON CONFLICT (request_id) DO NOTHING
    RETURNING *
  `;
  if (inserted[0]) {
    await recordProjectEvent(
      tx,
      id,
      "project_created",
      { name: input.name },
      { ownerKey },
    );
    return { entity: project(inserted[0]), created: true };
  }
  const existing =
    await tx`SELECT * FROM projects WHERE owner_key=${ownerKey} AND request_id=${input.requestId}`;
  if (!existing[0])
    throw new WorkspaceError("Project request could not be completed.", 409);
  return { entity: project(existing[0]), created: false };
}

export async function createProject(input: CreateProjectInput) {
  const { sql } = getDb();
  return sql.begin(async (tx) => (await insertProjectTx(tx, input)).entity);
}

export type CreateProjectAreaInput = {
  requestId: string;
  name: string;
  description?: string;
};

export async function listProjectAreas(includeArchived = false) {
  const { sql } = getDb();
  return sql`
    SELECT * FROM project_areas
    WHERE owner_key='local' ${includeArchived ? sql`` : sql`AND archived_at IS NULL`}
    ORDER BY name, id
  `.then((rows) => rows.map(area));
}

export async function createProjectArea(input: CreateProjectAreaInput) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const existing =
      await tx`SELECT * FROM project_areas WHERE request_id=${input.requestId}`;
    if (existing[0]) return area(existing[0]);
    const now = new Date().toISOString();
    const rows = await tx`
      INSERT INTO project_areas (id, owner_key, request_id, name, description, created_at, updated_at)
      VALUES (${newEntityId("area", input.requestId)}, 'local', ${input.requestId}, ${input.name}, ${input.description ?? ""}, ${now}, ${now})
      RETURNING *
    `;
    return area(rows[0]);
  });
}

export type UpdateProjectAreaInput = {
  version: number;
  name?: string;
  description?: string;
  archived?: boolean;
};

export async function updateProjectArea(
  id: string,
  input: UpdateProjectAreaInput,
) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const current =
      await tx`SELECT * FROM project_areas WHERE id=${id} AND owner_key='local' FOR UPDATE`;
    if (!current[0]) return null;
    if (Number(current[0].version) !== input.version)
      return { conflict: true as const, area: area(current[0]) };
    const rows = await tx`
      UPDATE project_areas
      SET name=${input.name ?? String(current[0].name)},
          description=${input.description ?? String(current[0].description ?? "")},
          archived_at=${
            input.archived === undefined
              ? (current[0].archived_at ?? null)
              : input.archived
                ? new Date().toISOString()
                : null
          },
          updated_at=${new Date().toISOString()}, version=version+1
      WHERE id=${id} AND owner_key='local' AND version=${input.version}
      RETURNING *
    `;
    if (!rows[0]) return { conflict: true as const, area: area(current[0]) };
    return { conflict: false as const, area: area(rows[0]) };
  });
}

export async function getProjectArea(id: string) {
  const { sql } = getDb();
  const rows =
    await sql`SELECT * FROM project_areas WHERE id=${id} AND owner_key='local'`;
  if (!rows[0]) return null;
  const projects = await projectFields()(sql);
  const mapped = projects
    .filter((row) => String(row.effective_area_id ?? "") === id)
    .map(project);
  const tasks = await sql`
    SELECT q.*, parent.title AS parent_quest_title, m.title AS milestone_title
    FROM quests q
    LEFT JOIN quests parent ON parent.id=q.parent_quest_id AND parent.owner_key=q.owner_key AND parent.project_id=q.project_id
    LEFT JOIN project_milestones m ON m.id=q.milestone_id AND m.owner_key=q.owner_key AND m.project_id=q.project_id
    WHERE q.owner_key='local' AND q.archived_at IS NULL
      AND q.project_id = ANY(${mapped.map((item) => item.id)}::uuid[])
    ORDER BY q.updated_at DESC,q.id
  `;
  const groups = await sql`
    SELECT g.*, p.name AS project_name, p.state AS project_state,
      count(t.id)::int AS group_total,
      count(t.id) FILTER (WHERE t.status='done')::int AS group_completed
    FROM quest_groups g
    LEFT JOIN projects p ON p.owner_key=g.owner_key AND p.id=g.project_id
    LEFT JOIN quests t ON t.owner_key=g.owner_key AND t.quest_group_id=g.id AND t.archived_at IS NULL
    WHERE g.owner_key='local' AND g.project_id = ANY(${mapped.map((item) => item.id)}::uuid[])
    GROUP BY g.id,p.id ORDER BY lower(g.title),g.id
  `;
  return {
    area: area(rows[0]),
    projects: mapped,
    subtreeQuests: tasks.map(mapQuestRow),
    subtreeGroups: groups.map(questGroup),
  };
}

export type CreateQuestInput = {
  requestId: string;
  title: string;
  notes?: string;
  projectId?: string | null;
  questGroupId?: string;
  estimateMinutes?: number | null;
  blockedReason?: string | null;
  parentQuestId?: string | null;
  milestoneId?: string | null;
  priority?: 0 | 1 | 2 | 3 | 4;
  targetWindow?: { start: string | null; end: string | null };
};
export async function insertQuestTx(
  tx: WorkspaceTx,
  input: CreateQuestInput,
  ownerKey = "local",
  provenance: TemplateProvenance | null = null,
) {
  const existing =
    await tx`SELECT q.*, parent.title AS parent_quest_title, m.title AS milestone_title
      FROM quests q
      LEFT JOIN quests parent ON parent.id=q.parent_quest_id AND parent.owner_key=q.owner_key AND parent.project_id=q.project_id
      LEFT JOIN project_milestones m ON m.id=q.milestone_id AND m.owner_key=q.owner_key AND m.project_id=q.project_id
      WHERE q.owner_key=${ownerKey} AND q.request_id=${input.requestId}`;
  if (existing[0]) return { entity: mapQuestRow(existing[0]), created: false };
  let projectId = input.projectId ?? null;
  if (projectId || input.questGroupId) await lockQuestGraph(tx);
  if (input.questGroupId) {
    const [group] = await tx<{ project_id: string | null }[]>`
      SELECT project_id FROM quest_groups
      WHERE owner_key=${ownerKey} AND id=${input.questGroupId}
      FOR NO KEY UPDATE
    `;
    if (!group) throw new WorkspaceError("Quest not found.", 404);
    if (projectId && projectId !== group.project_id)
      throw new WorkspaceError("The quest moved to a different project.", 409);
    projectId = group.project_id;
  }
  if ((input.parentQuestId || input.milestoneId) && !projectId)
    throw new WorkspaceError(
      "Parent quests and milestones require a project.",
      409,
    );
  if (projectId) {
    if (input.parentQuestId) {
      const [parent] = await tx`
        SELECT project_id FROM quests
        WHERE id=${input.parentQuestId} AND owner_key=${ownerKey} FOR UPDATE
      `;
      if (!parent) throw new WorkspaceError("Parent quest not found.", 404);
      if (String(parent.project_id) !== projectId)
        throw new WorkspaceError(
          "Parent quests must stay in the same project.",
          409,
        );
    }
    if (input.milestoneId) {
      const [target] = await tx`
        SELECT m.project_id FROM project_milestones m
        JOIN projects p ON p.id=m.project_id AND p.owner_key=${ownerKey}
        WHERE m.id=${input.milestoneId} AND m.owner_key=${ownerKey} FOR UPDATE OF m
      `;
      if (!target) throw new WorkspaceError("Milestone not found.", 404);
      if (String(target.project_id) !== projectId)
        throw new WorkspaceError(
          "Milestones must stay in the same project.",
          409,
        );
    }
    const p = await tx`
      SELECT id, state FROM projects
      WHERE owner_key=${ownerKey} AND id=${projectId}
      FOR UPDATE
    `;
    if (!p[0]) throw new WorkspaceError("Project not found.", 404);
    if (p[0].state === "archived" || p[0].state === "done")
      throw new WorkspaceError(
        "Restore the project before adding quests.",
        409,
      );
  }
  const now = new Date().toISOString();
  const id = newEntityId("task", input.requestId);
  const inserted = await tx`
    INSERT INTO quests
      (id, owner_key, request_id, project_id, quest_group_id, title, notes, estimate_minutes, blocked_reason,
       priority, target_start_date, target_end_date, parent_quest_id, milestone_id, source_template_id, source_template_kind,
       source_template_version, created_at, updated_at)
    VALUES
      (${id}, ${ownerKey}, ${input.requestId}, ${projectId}, ${input.questGroupId ?? null}, ${input.title},
       ${input.notes ?? ""}, ${input.estimateMinutes ?? null}, ${input.blockedReason?.trim() || null}, ${input.priority ?? 0}, ${input.targetWindow?.start ?? null}, ${input.targetWindow?.end ?? null},
       ${input.parentQuestId ?? null}, ${input.milestoneId ?? null},
       ${provenance?.id ?? null}, ${provenance?.kind ?? null}, ${provenance?.version ?? null}, ${now}, ${now})
    ON CONFLICT (request_id) DO NOTHING
    RETURNING *
  `;
  if (inserted[0] && input.questGroupId)
    await tx`
      UPDATE quest_groups SET version = version + 1, updated_at = now()
      WHERE owner_key=${ownerKey} AND id=${input.questGroupId}
    `;
  if (inserted[0] && projectId)
    await recordProjectEvent(
      tx,
      projectId,
      "quest_created",
      { questId: id, title: input.title },
      { ownerKey },
    );
  else if (inserted[0])
    await recordQuestEvent(
      tx,
      id,
      "quest_created",
      { title: input.title, projectId: null },
      input.requestId,
    );
  const [resolved] = await tx`
    SELECT q.*, parent.title AS parent_quest_title, m.title AS milestone_title
    FROM quests q
    LEFT JOIN quests parent ON parent.id=q.parent_quest_id AND parent.owner_key=q.owner_key AND parent.project_id=q.project_id
    LEFT JOIN project_milestones m ON m.id=q.milestone_id AND m.owner_key=q.owner_key AND m.project_id=q.project_id
    WHERE q.owner_key=${ownerKey} AND q.request_id=${input.requestId}
  `;
  if (!resolved)
    throw new WorkspaceError("Quest request could not be completed.", 409);
  return { entity: mapQuestRow(resolved), created: Boolean(inserted[0]) };
}

export async function createQuest(input: CreateQuestInput) {
  const { sql } = getDb();
  return sql.begin(async (tx) => (await insertQuestTx(tx, input)).entity);
}

export type UpdateProjectInput = {
  version: number;
  name?: string;
  description?: string;
  state?: ProjectState;
  action?: "restore" | "resume";
  checkpoint?: Omit<ProjectCheckpoint, "savedAt">;
  priority?: 0 | 1 | 2 | 3 | 4;
  targetWindow?: { start: string | null; end: string | null };
  resumeQuestId?: string | null;
  parentProjectId?: string | null;
  areaId?: string | null;
};
export async function updateProjectTx(
  tx: WorkspaceTx,
  id: string,
  input: UpdateProjectInput,
) {
  const current =
    await tx`SELECT * FROM projects WHERE id = ${id} AND owner_key='local' FOR UPDATE`;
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
  const nextPriority = input.priority ?? priority(current[0].priority);
  const nextTargetStart =
    input.targetWindow === undefined
      ? dateOnly(current[0].target_start_date)
      : input.targetWindow.start;
  const nextTargetEnd =
    input.targetWindow === undefined
      ? dateOnly(current[0].target_end_date)
      : input.targetWindow.end;
  const resumeQuestId =
    input.resumeQuestId === undefined
      ? previous.resumeQuestId
      : input.resumeQuestId;
  const parentProjectId =
    input.parentProjectId === undefined
      ? current[0].parent_project_id
        ? String(current[0].parent_project_id)
        : null
      : input.parentProjectId;
  if (parentProjectId) {
    const [parent] = await tx`
      SELECT id FROM projects WHERE id=${parentProjectId} AND owner_key='local' FOR SHARE
    `;
    if (!parent) throw new WorkspaceError("Parent project not found.", 404);
    if (parentProjectId === id)
      throw new WorkspaceError("A project cannot be its own parent.", 409);
    const cycle = await tx`
      WITH RECURSIVE ancestors(id, visited) AS (
        SELECT ${parentProjectId}::uuid, ARRAY[${parentProjectId}::uuid]
        UNION ALL
        SELECT p.parent_project_id, a.visited || p.parent_project_id
        FROM projects p JOIN ancestors a ON p.id=a.id
        WHERE p.owner_key='local' AND p.parent_project_id IS NOT NULL
          AND NOT p.parent_project_id = ANY(a.visited)
      ) SELECT 1 FROM ancestors WHERE id=${id}::uuid LIMIT 1
    `;
    if (cycle.length)
      throw new WorkspaceError(
        "This parent project would create a cycle.",
        409,
      );
  }
  const areaId =
    input.areaId === undefined
      ? current[0].area_id
        ? String(current[0].area_id)
        : null
      : input.areaId;
  if (areaId) {
    const [target] = await tx`
      SELECT id FROM project_areas
      WHERE id=${areaId} AND owner_key='local' AND archived_at IS NULL FOR SHARE
    `;
    if (!target) throw new WorkspaceError("Area not found or archived.", 404);
  }
  if (
    resumeQuestId &&
    input.resumeQuestId !== undefined &&
    resumeQuestId !== previous.resumeQuestId
  ) {
    const [target] = await tx`
      SELECT id FROM quests
      WHERE id=${resumeQuestId} AND owner_key='local' AND project_id=${id} AND archived_at IS NULL`;
    if (!target)
      throw new WorkspaceError(
        "Choose an unarchived task from this project.",
        409,
      );
  }
  const checkpointChanged =
    input.checkpoint !== undefined &&
    (input.checkpoint.lastDecision !==
      (previous.checkpoint?.lastDecision ?? "") ||
      input.checkpoint.nextAction !== (previous.checkpoint?.nextAction ?? ""));
  if (
    nextName === previous.name &&
    nextDescription === previous.description &&
    nextState === previous.state &&
    nextPriority === previous.priority &&
    nextTargetStart === previous.targetStartDate &&
    nextTargetEnd === previous.targetEndDate &&
    resumeQuestId === previous.resumeQuestId &&
    parentProjectId === previous.parentProjectId &&
    areaId === (current[0].area_id ? String(current[0].area_id) : null) &&
    !checkpointChanged
  )
    return { conflict: false as const, project: previous };
  if (
    nextState !== previous.state &&
    (nextState === "archived" || nextState === "done")
  ) {
    const [unresolved] = await tx`
        SELECT 1 FROM agent_runs r JOIN quests q ON q.id=r.quest_id
        WHERE q.project_id=${id} AND q.owner_key='local' AND r.owner_key='local'
          AND ${openRunPredicate(tx, "r")} LIMIT 1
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
        checkpoint_at = ${checkpointChanged || resumeQuestId !== previous.resumeQuestId ? now : (previous.checkpoint?.savedAt ?? null)},
        priority = ${nextPriority}, target_start_date = ${nextTargetStart},
        target_end_date = ${nextTargetEnd},
        resume_quest_id = ${resumeQuestId},
        parent_project_id = ${parentProjectId}, area_id = ${areaId},
        updated_at = ${now}, version = version + 1
      WHERE id = ${id} AND owner_key='local' AND version = ${input.version} RETURNING *
    `;
  const intentChanged = resumeQuestId !== previous.resumeQuestId;
  if (checkpointChanged || intentChanged)
    await recordProjectEvent(tx, id, "checkpoint_saved", {
      lastDecision:
        input.checkpoint?.lastDecision ??
        previous.checkpoint?.lastDecision ??
        "",
      nextAction:
        input.checkpoint?.nextAction ?? previous.checkpoint?.nextAction ?? "",
    });
  if (nextState !== previous.state || (!checkpointChanged && !intentChanged)) {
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
      priority: { from: previous.priority, to: nextPriority },
      targetWindow: {
        from: {
          start: previous.targetStartDate,
          end: previous.targetEndDate,
        },
        to: { start: nextTargetStart, end: nextTargetEnd },
      },
    });
  }
  return { conflict: false as const, project: project(rows[0]) };
}

export async function updateProject(id: string, input: UpdateProjectInput) {
  const { sql } = getDb();
  return sql.begin((tx) => updateProjectTx(tx, id, input));
}

export type UpdateQuestInput = {
  version: number;
  title?: string;
  notes?: string;
  projectId?: string | null;
  estimateMinutes?: number | null;
  status?: QuestStatus;
  blockedReason?: string | null;
  parentQuestId?: string | null;
  milestoneId?: string | null;
  priority?: 0 | 1 | 2 | 3 | 4;
  targetWindow?: { start: string | null; end: string | null };
};

export type ArchiveTaskInput = { version: number; timeZone?: string };
export type RestoreTaskInput = { version: number };

type TaskMutationResult =
  | {
      conflict: false;
      task: ReturnType<typeof mapQuestRow>;
      removedFromWeek?: boolean;
      weekStart?: string;
    }
  | { conflict: true; task: ReturnType<typeof mapQuestRow> };

async function lockTaskForMutation(tx: WorkspaceTx, id: string) {
  const [row] = await tx`
    SELECT q.*, p.state AS project_state,
      parent.title AS parent_quest_title, m.title AS milestone_title
    FROM quests q
    LEFT JOIN projects p ON p.id=q.project_id AND p.owner_key='local'
    LEFT JOIN quests parent ON parent.id=q.parent_quest_id
      AND parent.owner_key=q.owner_key AND parent.project_id=q.project_id
    LEFT JOIN project_milestones m ON m.id=q.milestone_id
      AND m.owner_key=q.owner_key AND m.project_id=q.project_id
    WHERE q.id=${id} AND q.owner_key='local'
    FOR UPDATE OF q
  `;
  return row as Row | undefined;
}

async function taskMutationProjection(tx: WorkspaceTx, row: Row) {
  const task = mapQuestRow(row);
  const prerequisites = await readQuestPrerequisites(tx, [task.id]);
  return addPrerequisites([task], prerequisites)[0];
}

/** Archive a task and remove only its membership in the current week. */
export async function archiveTask(
  id: string,
  input: ArchiveTaskInput,
): Promise<TaskMutationResult | null> {
  if (input.timeZone !== undefined) validateTimeZone(input.timeZone);
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const weekStart = currentWorkspaceWeek();
    await rolloverInTransaction(tx, weekStart);
    // This lock is acquired before the week row and task row by every weekly
    // writer, including the missing-week creation race.
    await lockWeeklyWrite(tx, weekStart);
    await tx`
      SELECT version FROM weekly_weeks
      WHERE owner_key='local' AND week_start=${weekStart}
      FOR UPDATE
    `;
    const current = await lockTaskForMutation(tx, id);
    if (!current) return null;
    if (Number(current.version) !== input.version)
      return {
        conflict: true as const,
        task: await taskMutationProjection(tx, current),
      };
    if (current.archived_at != null)
      return {
        conflict: false as const,
        task: await taskMutationProjection(tx, current),
        removedFromWeek: false,
        weekStart,
      };

    const openRun = await tx`
      SELECT 1
      FROM agent_runs r
      WHERE r.owner_key='local' AND r.quest_id=${id}
        AND ${openRunPredicate(tx, "r")}
      LIMIT 1
    `;
    if (openRun[0])
      throw new WorkspaceError(
        "Finish or cancel the task's active run before archiving it.",
        409,
      );

    const [updated] = await tx`
      UPDATE quests
      SET archived_at=now(), updated_at=now(), version=version+1
      WHERE id=${id} AND owner_key='local' AND version=${input.version}
      RETURNING *
    `;
    if (!updated)
      return {
        conflict: true as const,
        task: await taskMutationProjection(tx, current),
      };
    const removed = await tx`
      DELETE FROM weekly_quest_memberships
      WHERE owner_key='local' AND week_start=${weekStart} AND quest_id=${id}
      RETURNING quest_id
    `;
    if (removed[0]) {
      await tx`
        UPDATE weekly_weeks SET version=version+1
        WHERE owner_key='local' AND week_start=${weekStart}
      `;
    }
    return {
      conflict: false as const,
      task: await taskMutationProjection(tx, { ...current, ...updated }),
      removedFromWeek: Boolean(removed[0]),
      weekStart,
    };
  });
}

/** Restore an archived task without re-enrolling it in any weekly list. */
export async function restoreTask(
  id: string,
  input: RestoreTaskInput,
): Promise<TaskMutationResult | null> {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const current = await lockTaskForMutation(tx, id);
    if (!current) return null;
    if (Number(current.version) !== input.version)
      return {
        conflict: true as const,
        task: await taskMutationProjection(tx, current),
      };
    if (current.archived_at == null)
      return {
        conflict: false as const,
        task: await taskMutationProjection(tx, current),
      };
    const [updated] = await tx`
      UPDATE quests
      SET archived_at=NULL, updated_at=now(), version=version+1
      WHERE id=${id} AND owner_key='local' AND version=${input.version}
      RETURNING *
    `;
    return {
      conflict: !updated,
      task: await taskMutationProjection(tx, { ...current, ...updated }),
    };
  });
}

export async function updateQuestTx(
  tx: WorkspaceTx,
  id: string,
  input: UpdateQuestInput,
) {
  const [observed] = await tx`
      SELECT q.*, p.state AS project_state
      FROM quests q LEFT JOIN projects p ON p.id=q.project_id AND p.owner_key='local'
      WHERE q.id=${id} AND q.owner_key='local'
    `;
  if (!observed) return null;
  const observedParentId = observed.parent_quest_id
    ? String(observed.parent_quest_id)
    : null;
  const requestedParentId =
    input.parentQuestId === undefined ? observedParentId : input.parentQuestId;
  await lockQuestGraph(tx);
  await lockQuestEndpoints(
    tx,
    [id, requestedParentId].filter((value): value is string => Boolean(value)),
  );
  const [current] = await tx`
      SELECT q.*, p.state AS project_state,
        parent.title AS parent_quest_title, m.title AS milestone_title
      FROM quests q
      LEFT JOIN projects p ON p.id=q.project_id AND p.owner_key='local'
      LEFT JOIN quests parent ON parent.id=q.parent_quest_id AND parent.owner_key=q.owner_key AND parent.project_id=q.project_id
      LEFT JOIN project_milestones m ON m.id=q.milestone_id AND m.owner_key=q.owner_key AND m.project_id=q.project_id
      WHERE q.id=${id} AND q.owner_key='local' FOR UPDATE OF q
    `;
  if (!current) return null;
  if (Number(current.version) !== input.version)
    return { conflict: true as const, quest: mapQuestRow(current) };
  if (current.archived_at != null)
    throw new WorkspaceError("Restore the task before editing it.", 409);
  const sourceProjectId = current.project_id
    ? String(current.project_id)
    : null;
  const nextProjectId =
    input.projectId === undefined ? sourceProjectId : input.projectId;
  const parentQuestId =
    input.parentQuestId === undefined
      ? current.parent_quest_id
        ? String(current.parent_quest_id)
        : null
      : input.parentQuestId;
  const milestoneId =
    input.milestoneId === undefined
      ? current.milestone_id
        ? String(current.milestone_id)
        : null
      : input.milestoneId;
  if (parentQuestId === id)
    throw new WorkspaceError("A quest cannot be its own parent.", 409);
  const parent = parentQuestId
    ? (await lockQuestEndpoints(tx, [parentQuestId])).get(parentQuestId)
    : undefined;
  if (parentQuestId && !parent)
    throw new WorkspaceError("Parent quest not found.", 404);
  let targetMilestone: Row | undefined;
  if (milestoneId) {
    const rows = await tx`
        SELECT m.id,m.project_id,m.title FROM project_milestones m
        JOIN projects p ON p.id=m.project_id AND p.owner_key='local'
        WHERE m.id=${milestoneId} AND m.owner_key='local' FOR UPDATE OF m
      `;
    if (!rows[0]) throw new WorkspaceError("Milestone not found.", 404);
    targetMilestone = rows[0];
  }
  const projectIds = [sourceProjectId, nextProjectId]
    .filter((value): value is string => Boolean(value))
    .sort();
  const lockedProjects: Row[] = [];
  for (const projectId of projectIds) {
    const rows =
      await tx`SELECT id,state FROM projects WHERE id=${projectId} AND owner_key='local' FOR UPDATE`;
    if (rows[0]) lockedProjects.push(rows[0]);
  }
  const sourceProject = lockedProjects.find(
    (row) => String(row.id) === sourceProjectId,
  );
  const targetProject = lockedProjects.find(
    (row) => String(row.id) === nextProjectId,
  );
  if (sourceProject?.state === "archived")
    throw new WorkspaceError(
      "Restore the project before editing its quests.",
      409,
    );
  if (!sourceProject && sourceProjectId)
    throw new WorkspaceError("Project not found.", 404);
  if (!targetProject && nextProjectId)
    throw new WorkspaceError("Project not found.", 404);
  if (targetProject?.state === "archived")
    throw new WorkspaceError(
      "Restore the project before moving a quest there.",
      409,
    );
  if (
    input.parentQuestId !== undefined &&
    parent &&
    (!nextProjectId || String(parent.project_id) !== nextProjectId)
  )
    throw new WorkspaceError(
      "Parent quests must stay in the same project.",
      409,
    );
  if (
    targetMilestone &&
    (!nextProjectId || String(targetMilestone.project_id) !== nextProjectId)
  )
    throw new WorkspaceError("Milestones must stay in the same project.", 409);
  if (parentQuestId) {
    const cycle = await tx`
        WITH RECURSIVE ancestors(id) AS (
          SELECT ${parentQuestId}::uuid
          UNION
          SELECT q.parent_quest_id
          FROM quests q JOIN ancestors a ON a.id=q.id
          WHERE q.owner_key='local' AND q.parent_quest_id IS NOT NULL
        )
        SELECT 1 FROM ancestors WHERE id=${id}::uuid LIMIT 1
      `;
    if (cycle.length)
      throw new WorkspaceError("This parent quest would create a cycle.", 409);
  }
  const nextTitle = input.title ?? String(current.title);
  const nextNotes = input.notes ?? String(current.notes);
  const nextEstimate =
    input.estimateMinutes === undefined
      ? current.estimate_minutes
      : input.estimateMinutes;
  const nextStatus = input.status ?? String(current.status);
  if (
    nextStatus !== current.status &&
    nextStatus !== "ready" &&
    (await hasIncompletePrerequisites(tx, id))
  ) {
    throw new WorkspaceError(
      "Finish this task’s prerequisites before advancing it.",
    );
  }
  if (nextStatus !== current.status || nextProjectId !== sourceProjectId) {
    const [unresolved] = await tx`
        SELECT 1 FROM agent_runs
        WHERE owner_key='local' AND quest_id=${id}
          AND ${openRunPredicate(tx)} LIMIT 1
      `;
    if (unresolved)
      throw new WorkspaceError(
        "Resolve the open simulation from its run page before moving this quest.",
        409,
      );
  }
  const nextBlockedReason =
    input.blockedReason === undefined
      ? current.blocked_reason
      : input.blockedReason?.trim() || null;
  const nextPriority = input.priority ?? priority(current.priority);
  const nextTargetStart =
    input.targetWindow === undefined
      ? dateOnly(current.target_start_date)
      : input.targetWindow.start;
  const nextTargetEnd =
    input.targetWindow === undefined
      ? dateOnly(current.target_end_date)
      : input.targetWindow.end;
  const currentParent = current.parent_quest_id
    ? String(current.parent_quest_id)
    : null;
  const currentMilestone = current.milestone_id
    ? String(current.milestone_id)
    : null;
  if (
    nextTitle === current.title &&
    nextNotes === current.notes &&
    nextProjectId === sourceProjectId &&
    parentQuestId === currentParent &&
    milestoneId === currentMilestone &&
    nextEstimate === current.estimate_minutes &&
    nextStatus === current.status &&
    nextBlockedReason === current.blocked_reason &&
    nextPriority === priority(current.priority) &&
    nextTargetStart === dateOnly(current.target_start_date) &&
    nextTargetEnd === dateOnly(current.target_end_date)
  )
    return { conflict: false as const, quest: mapQuestRow(current) };
  const rows = await tx`
      UPDATE quests SET title=${nextTitle},notes=${nextNotes},project_id=${nextProjectId},
        parent_quest_id=${parentQuestId},milestone_id=${milestoneId},
        estimate_minutes=${nextEstimate},status=${nextStatus},blocked_reason=${nextBlockedReason},
        priority=${nextPriority},target_start_date=${nextTargetStart},target_end_date=${nextTargetEnd},
        updated_at=${new Date().toISOString()},version=version+1
      WHERE id=${id} AND owner_key='local' AND version=${input.version} RETURNING *
    `;
  if (!rows[0])
    return {
      conflict: true as const,
      quest: mapQuestRow(
        (
          await tx`
              SELECT q.*, parent.title AS parent_quest_title, m.title AS milestone_title
              FROM quests q
              LEFT JOIN quests parent ON parent.id=q.parent_quest_id AND parent.owner_key=q.owner_key AND parent.project_id=q.project_id
              LEFT JOIN project_milestones m ON m.id=q.milestone_id AND m.owner_key=q.owner_key AND m.project_id=q.project_id
              WHERE q.id=${id} AND q.owner_key='local'
            `
        )[0],
      ),
    };
  const projectId = rows[0].project_id ? String(rows[0].project_id) : null;
  if (sourceProjectId && sourceProjectId !== projectId)
    await recordProjectEvent(tx, sourceProjectId, "quest_moved_out", {
      questId: id,
      title: nextTitle,
    });
  if (sourceProjectId === null && projectId !== null)
    await recordQuestEvent(tx, id, "quest_project_linked", {
      projectId: { from: null, to: projectId },
      title: { from: current.title, to: nextTitle },
    });
  if (projectId)
    await recordProjectEvent(
      tx,
      projectId,
      sourceProjectId !== projectId ? "quest_moved_in" : "quest_updated",
      {
        questId: id,
        title: { from: current.title, to: nextTitle },
        status: { from: current.status, to: nextStatus },
        projectId: { from: sourceProjectId, to: projectId },
        parentQuestId: { from: currentParent, to: parentQuestId },
        milestoneId: { from: currentMilestone, to: milestoneId },
        priority: { from: priority(current.priority), to: nextPriority },
        targetWindow: {
          from: {
            start: dateOnly(current.target_start_date),
            end: dateOnly(current.target_end_date),
          },
          to: { start: nextTargetStart, end: nextTargetEnd },
        },
      },
    );
  else if (projectId === null)
    await recordQuestEvent(
      tx,
      id,
      sourceProjectId === null ? "quest_updated" : "quest_project_unlinked",
      {
        title: { from: current.title, to: nextTitle },
        status: { from: current.status, to: nextStatus },
        projectId: { from: sourceProjectId, to: projectId },
        priority: { from: priority(current.priority), to: nextPriority },
        targetWindow: {
          from: {
            start: dateOnly(current.target_start_date),
            end: dateOnly(current.target_end_date),
          },
          to: { start: nextTargetStart, end: nextTargetEnd },
        },
      },
    );
  const [fresh] = await tx`
      SELECT q.*,parent.title AS parent_quest_title,m.title AS milestone_title
      FROM quests q
      LEFT JOIN quests parent ON parent.id=q.parent_quest_id AND parent.owner_key=q.owner_key AND parent.project_id=q.project_id
      LEFT JOIN project_milestones m ON m.id=q.milestone_id AND m.owner_key=q.owner_key AND m.project_id=q.project_id
      WHERE q.id=${id} AND q.owner_key='local'
    `;
  return { conflict: false as const, quest: mapQuestRow(fresh) };
}

export async function updateQuest(id: string, input: UpdateQuestInput) {
  const { sql } = getDb();
  return sql.begin((tx) => updateQuestTx(tx, id, input));
}

export async function createMilestone(
  projectId: string,
  input: { requestId: string; title: string; position?: number },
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
      input.position === undefined
        ? await tx`SELECT COALESCE(MAX(position), -1) + 1 AS position FROM project_milestones WHERE project_id=${projectId}`
        : [{ position: input.position }];
    await tx`
      UPDATE project_milestones SET position = position + 1
      WHERE project_id=${projectId} AND position >= ${Number(pos[0].position)}
    `;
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
    // Completing a milestone uses the shared quest -> project -> milestone ->
    // run lock order. The initial candidate read is deliberately unlocked;
    // membership is checked again after the project lock and a changed set is
    // returned as a retryable conflict without locking a newly discovered quest.
    if (input.completed === true) {
      // Quest grouping writers serialize on this advisory lock before taking
      // quest/project/milestone row locks. Taking it before the candidate read
      // keeps completion and regrouping on one deadlock-free graph boundary.
      await lockQuestGraph(tx);
      const initialCandidates = (
        await tx`
        SELECT id,version,status,project_id,milestone_id
        FROM quests
        WHERE owner_key='local' AND project_id=${projectId}
          AND milestone_id=${milestoneId}
        ORDER BY id
      `
      ).map((row) => ({
        id: String(row.id),
        version: Number(row.version),
        status: String(row.status),
        projectId: row.project_id ? String(row.project_id) : null,
        milestoneId: row.milestone_id ? String(row.milestone_id) : null,
      }));
      for (const candidate of initialCandidates)
        await tx`
          SELECT id,version,status,project_id,milestone_id
          FROM quests
          WHERE id=${candidate.id} AND owner_key='local'
          FOR UPDATE
        `;
      const [lockedProject] = await tx`
        SELECT id,state,version,checkpoint_at,last_decision,next_action
        FROM projects
        WHERE id=${projectId} AND owner_key='local'
        FOR UPDATE
      `;
      if (!lockedProject) return null;
      const [current] = await tx`
        SELECT m.*,p.state AS project_state
        FROM project_milestones m
        JOIN projects p ON p.id=m.project_id AND p.owner_key='local'
        WHERE m.id=${milestoneId} AND m.project_id=${projectId}
          AND m.owner_key='local'
        FOR UPDATE OF m
      `;
      if (!current) return null;
      const currentMilestone = milestone(current);
      if (currentMilestone.version !== input.version)
        return { conflict: true as const, milestone: currentMilestone };
      if (current.project_state === "archived")
        throw new WorkspaceError(
          "Restore the project before editing milestones.",
          409,
        );
      const membership = (
        await tx`
        SELECT id,version,status,project_id,milestone_id
        FROM quests
        WHERE owner_key='local' AND project_id=${projectId}
          AND milestone_id=${milestoneId}
        ORDER BY id
      `
      ).map((row) => ({
        id: String(row.id),
        version: Number(row.version),
        status: String(row.status),
        projectId: row.project_id ? String(row.project_id) : null,
        milestoneId: row.milestone_id ? String(row.milestone_id) : null,
      }));
      if (
        initialCandidates.length !== membership.length ||
        initialCandidates.some(
          (item, index) =>
            item.id !== membership[index]?.id ||
            item.version !== membership[index]?.version,
        )
      )
        return {
          conflict: true as const,
          milestone: currentMilestone,
        };
      const previousCompletedAt = currentMilestone.completedAt;
      const nextTitle = input.title ?? String(current.title);
      if (previousCompletedAt && nextTitle === current.title)
        return { conflict: false as const, milestone: currentMilestone };
      if (previousCompletedAt) {
        const rows = await tx`
          UPDATE project_milestones
          SET title=${nextTitle},version=version+1
          WHERE id=${milestoneId} AND owner_key='local' AND version=${input.version}
          RETURNING *
        `;
        if (!rows[0])
          return { conflict: true as const, milestone: currentMilestone };
        await recordProjectEvent(tx, projectId, "milestone_updated", {
          milestoneId,
          title: { from: current.title, to: nextTitle },
          completed: { from: true, to: true },
        });
        return { conflict: false as const, milestone: milestone(rows[0]) };
      }

      const retained = selectCompletionQuests(membership).retained;
      const lockedRuns = await lockCompletionTrailRuns(tx, retained);
      const [dbNow] = await tx`SELECT now() AS db_time`;
      const completedAt =
        dbNow.db_time instanceof Date
          ? dbNow.db_time
          : new Date(String(dbNow.db_time));
      const completionEventId = crypto.randomUUID();
      let built: Awaited<ReturnType<typeof buildCompletionTrail>>;
      try {
        built = await buildCompletionTrail(tx, {
          projectId,
          milestoneId,
          milestoneVersion: Number(current.version) + 1,
          projectVersion: Number(lockedProject.version),
          checkpointAt: lockedProject.checkpoint_at,
          lastDecision: String(lockedProject.last_decision ?? ""),
          nextAction: String(lockedProject.next_action ?? ""),
          candidateQuests: membership,
          completedAt,
          completionEventId,
          lockedRuns,
        });
      } catch (error) {
        if (error instanceof Error && /UTF-8 bytes/.test(error.message))
          throw new WorkspaceError(error.message, 409);
        throw error;
      }
      const rows = await tx`
        UPDATE project_milestones
        SET title=${nextTitle},completed_at=${completedAt.toISOString()},version=version+1
        WHERE id=${milestoneId} AND owner_key='local' AND version=${input.version}
        RETURNING *
      `;
      if (!rows[0])
        return { conflict: true as const, milestone: currentMilestone };
      const eventPayload = {
        milestoneId,
        title: { from: current.title, to: nextTitle },
        completed: { from: false, to: true },
        completionTrail: built.trail,
      };
      // The cap applies to the complete immutable project event, including
      // its existing milestone transition fields.
      try {
        encodeCompletionTrail(eventPayload);
      } catch (error) {
        if (error instanceof Error && /UTF-8 bytes/.test(error.message))
          throw new WorkspaceError(error.message, 409);
        throw error;
      }
      await recordProjectEvent(
        tx,
        projectId,
        "milestone_updated",
        eventPayload,
        { id: completionEventId, createdAt: completedAt.toISOString() },
      );
      return { conflict: false as const, milestone: milestone(rows[0]) };
    }
    const current =
      await tx`SELECT m.*, p.state AS project_state FROM project_milestones m JOIN projects p ON p.id=m.project_id AND p.owner_key='local' WHERE m.id=${milestoneId} AND m.project_id=${projectId} AND m.owner_key='local' FOR UPDATE OF m`;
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
