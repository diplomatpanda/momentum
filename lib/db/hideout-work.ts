import { getDb } from "./client";
import type {
  HideoutWork,
  HideoutWorkAgentCard,
  HideoutWorkItem,
  HideoutWorkProject,
  HideoutWorkReview,
  HideoutWorkQuest,
  HideoutWorkTask,
} from "../hideout-work";
import type { TaskStatus } from "../workspace";
import type { RunStatus } from "../runs";
import { openRunPredicate } from "./run-state";
import { readQuestPrerequisites } from "./quest-prerequisites";

type Sql = ReturnType<typeof getDb>["sql"];
type Row = Record<string, unknown>;
const OWNER = "local";

function date(value: unknown) {
  return value instanceof Date ? value.toISOString() : String(value);
}

function nullableString(value: unknown) {
  return value == null ? null : String(value);
}

function project(row: Row, prefix = "project_"): HideoutWorkProject | null {
  if (row[`${prefix}id`] == null) return null;
  return {
    id: String(row[`${prefix}id`]),
    name: String(row[`${prefix}name`]),
    state: String(row[`${prefix}state`]),
  };
}

function task(
  row: Row,
  agents: HideoutWorkAgentCard[] = [],
  prerequisites: HideoutWorkTask["prerequisites"] = [],
): HideoutWorkTask {
  return {
    kind: "task",
    id: String(row.task_id),
    title: String(row.task_title),
    notes: String(row.task_notes ?? ""),
    status: String(row.task_status) as TaskStatus,
    estimateMinutes:
      row.estimate_minutes == null ? null : Number(row.estimate_minutes),
    targetEndDate:
      row.target_end_date == null
        ? null
        : String(row.target_end_date).slice(0, 10),
    blockedReason: nullableString(row.blocked_reason),
    version: Number(row.task_version),
    updatedAt: date(row.task_updated_at),
    project: project(row),
    prerequisiteBlocked: Boolean(row.prerequisite_blocked),
    prerequisites,
    openRunId: nullableString(row.open_run_id),
    hasOpenRun: Boolean(row.open_run_id),
    group:
      row.group_id == null
        ? null
        : { id: String(row.group_id), title: String(row.group_title) },
    weekPosition: Number(row.week_position ?? 0),
    agents,
  };
}

function review(row: Row): HideoutWorkReview {
  return {
    kind: "review",
    id: String(row.review_item_id),
    title: String(row.review_title),
    status: String(
      row.review_status ?? "pending",
    ) as HideoutWorkReview["status"],
    outcome: row.review_outcome == null ? null : String(row.review_outcome),
    dueOn:
      row.review_due_on == null ? null : String(row.review_due_on).slice(0, 10),
    reviewEnrollmentId:
      row.review_enrollment_id == null
        ? null
        : String(row.review_enrollment_id),
    weekStart: String(row.review_week_start),
    history: Array.isArray(row.review_history)
      ? (row.review_history as Array<Record<string, unknown>>).map((entry) => ({
          outcome: String(entry.outcome),
          reason: entry.reason == null ? null : String(entry.reason),
          occurredAt: String(entry.occurredAt ?? entry.occurred_at ?? ""),
        }))
      : [],
    weekPosition: Number(row.week_position ?? 0),
  };
}

function agent(row: Row): HideoutWorkAgentCard {
  const status = String(row.run_status) as RunStatus;
  const reviewState =
    row.run_review_state == null
      ? null
      : (String(row.run_review_state) as "pending");
  return {
    runId: String(row.run_id),
    taskId: String(row.task_id),
    taskTitle: String(row.task_title),
    agentId: String(row.agent_id),
    agentName: String(row.agent_name),
    status,
    reviewState,
    action:
      status === "awaiting_approval"
        ? "approve"
        : status === "completed" && reviewState === "pending"
          ? "review"
          : status === "queued" || status === "running"
            ? "monitor"
            : "recover",
    goal: String(row.run_goal ?? "No goal recorded"),
    approvalAction: nullableString(row.approval_action),
    approvalTarget: nullableString(row.approval_target),
    error: nullableString(row.run_error),
    createdAt: date(row.run_created_at),
    updatedAt: date(row.run_updated_at),
  };
}

function taskSelect(sql: Sql) {
  return sql`
    SELECT
      q.id AS task_id, q.title AS task_title, q.notes AS task_notes,
      q.status AS task_status, q.estimate_minutes, q.blocked_reason,
      q.target_end_date::text AS target_end_date,
      q.version AS task_version, q.updated_at AS task_updated_at,
      p.id AS project_id, p.name AS project_name, p.state AS project_state,
      g.id AS group_id, g.title AS group_title,
      EXISTS (
        SELECT 1 FROM quest_prerequisites qp
        JOIN quests prerequisite
          ON prerequisite.owner_key = qp.owner_key
         AND prerequisite.id = qp.prerequisite_quest_id
        WHERE qp.owner_key = ${OWNER}
          AND qp.quest_id = q.id
          AND qp.removed_at IS NULL
          AND prerequisite.status <> 'done'
      ) AS prerequisite_blocked,
      open_run.id AS open_run_id
    FROM quests q
    LEFT JOIN projects p ON p.owner_key = q.owner_key AND p.id = q.project_id
    LEFT JOIN quest_groups g ON g.owner_key = q.owner_key AND g.id = q.quest_group_id
    LEFT JOIN LATERAL (
      SELECT r_latest.id
      FROM agent_runs r_latest
      WHERE r_latest.owner_key = q.owner_key
        AND r_latest.quest_id = q.id
        AND ${openRunPredicate(sql, "r_latest")}
      ORDER BY r_latest.created_at DESC, r_latest.id DESC
      LIMIT 1
    ) open_run ON true
    WHERE q.owner_key = ${OWNER}
      AND q.archived_at IS NULL
  `;
}

async function readAgents(tx: Sql, weeklyTaskIds: string[]) {
  const rows = await tx`
    WITH latest AS (
      SELECT DISTINCT ON (r.quest_id)
        r.id, r.quest_id, r.agent_id, r.owner_key, r.status, r.review_state,
        r.error_message, r.created_at, r.updated_at, r.scope->>'goal' AS goal
      FROM agent_runs r
      WHERE r.owner_key=${OWNER} AND r.run_kind='quest'
        AND (
          r.quest_id = ANY(${weeklyTaskIds}::uuid[]) OR
          r.status IN ('queued', 'running', 'awaiting_approval') OR
          (r.status='completed' AND r.review_state='pending')
        )
      ORDER BY r.quest_id, r.created_at DESC, r.id DESC
    )
    SELECT r.id AS run_id, r.quest_id AS task_id, q.title AS task_title,
      r.status AS run_status, r.review_state AS run_review_state,
      r.error_message AS run_error, r.created_at AS run_created_at,
      r.updated_at AS run_updated_at, r.goal AS run_goal,
      a.id AS agent_id, a.name AS agent_name,
      approval.action AS approval_action, approval.target AS approval_target
    FROM latest r
    JOIN quests q ON q.owner_key=r.owner_key AND q.id=r.quest_id
    JOIN agents a ON a.owner_key=r.owner_key AND a.id=r.agent_id
    LEFT JOIN LATERAL (
      SELECT id,action,target FROM run_approvals
      WHERE run_id=r.id AND status='pending'
      ORDER BY id LIMIT 1
    ) approval ON r.status='awaiting_approval'
    WHERE q.archived_at IS NULL AND (
      r.status IN ('queued', 'running') OR
      (r.status='awaiting_approval' AND approval.id IS NOT NULL) OR
      (r.status='completed' AND r.review_state='pending') OR
      (r.status IN ('failed', 'cancelled', 'blocked') AND q.status<>'done'
        AND q.id = ANY(${weeklyTaskIds}::uuid[]))
    )
    ORDER BY r.created_at,r.id
  `;
  return rows.map(agent);
}

export async function getHideoutAgents(weekStart: string) {
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const weekly = await tx`
      SELECT q.id FROM quests q
      WHERE q.owner_key=${OWNER} AND q.archived_at IS NULL AND EXISTS (
        SELECT 1 FROM weekly_quest_memberships m
        WHERE m.owner_key=q.owner_key AND m.week_start=${weekStart}
          AND (m.quest_id=q.id OR m.quest_group_id=q.quest_group_id)
      )`;
    return readAgents(
      tx,
      weekly.map((row) => String(row.id)),
    );
  });
}

export async function getHideoutWork(weekStart: string): Promise<HideoutWork> {
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const weekRows = await tx`
      SELECT position, quest_id, quest_group_id
        ,review_item_id
      FROM weekly_quest_memberships
      WHERE owner_key = ${OWNER} AND week_start = ${weekStart}
      ORDER BY position
    `;
    const weekVersion = Number(
      (
        await tx`SELECT version FROM weekly_weeks WHERE owner_key=${OWNER} AND week_start=${weekStart}`
      )[0]?.version ?? 0,
    );
    const taskIds = weekRows
      .filter((row) => row.quest_id != null)
      .map((row) => String(row.quest_id));
    const groupIds = weekRows
      .filter((row) => row.quest_group_id != null)
      .map((row) => String(row.quest_group_id));
    const reviewIds = weekRows
      .filter((row) => row.review_item_id != null)
      .map((row) => String(row.review_item_id));
    const standalone = taskIds.length
      ? await tx`
          ${taskSelect(tx)}
          AND q.id = ANY(${taskIds}::uuid[])
        `
      : [];
    const groupTasks = groupIds.length
      ? await tx`
          ${taskSelect(tx)}
          AND q.quest_group_id = ANY(${groupIds}::uuid[])
          ORDER BY q.quest_group_id, lower(q.title), q.id
        `
      : [];
    const reviewRows = reviewIds.length
      ? await tx`
          SELECT r.id AS review_item_id, r.title AS review_title,
            COALESCE(nf.review_state, CASE WHEN r.status = 'archived' THEN 'completed' ELSE 'pending' END) AS review_status,
            m.review_enrollment_id, m.position AS week_position,
            m.week_start AS review_week_start,
            latest_review.outcome AS review_outcome,
            latest_review.history AS review_history,
            nf.review_due_on
          FROM content_items r
          JOIN weekly_quest_memberships m
            ON m.owner_key=${OWNER} AND m.week_start=${weekStart} AND m.review_item_id=r.id
          LEFT JOIN note_features nf
            ON nf.owner_key=${OWNER} AND nf.content_item_id=r.id
          LEFT JOIN LATERAL (
            SELECT o.outcome,
              (SELECT json_agg(json_build_object(
                'outcome', h.outcome,
                'reason', h.reason,
                'occurredAt', h.occurred_at
              ) ORDER BY h.occurred_at DESC, h.id DESC)
               FROM note_review_outcomes h
               WHERE h.owner_key=${OWNER} AND h.review_item_id=r.id
                 AND h.review_enrollment_id=m.review_enrollment_id
                 AND h.week_start=m.week_start) AS history
            FROM note_review_outcomes o
            WHERE o.owner_key=${OWNER} AND o.review_item_id=r.id
              AND o.review_enrollment_id=m.review_enrollment_id
              AND o.week_start=m.week_start
            ORDER BY o.occurred_at DESC, o.id DESC LIMIT 1
          ) latest_review ON true
          WHERE r.owner_key=${OWNER} AND r.id = ANY(${reviewIds}::uuid[])
        `
      : [];
    const groupedTaskIds = new Set(
      groupTasks.map((row) => String(row.task_id)),
    );
    const standaloneTasks = standalone.filter(
      (row) => !groupedTaskIds.has(String(row.task_id)),
    );
    const taskRows = [...standaloneTasks, ...groupTasks];
    const selectedGroups = groupIds.length
      ? await tx`
          SELECT g.id, g.title, g.notes, g.version,
            p.id AS project_id, p.name AS project_name, p.state AS project_state
          FROM quest_groups g
          LEFT JOIN projects p ON p.owner_key = g.owner_key AND p.id = g.project_id
          WHERE g.owner_key = ${OWNER} AND g.id = ANY(${groupIds}::uuid[])
            AND EXISTS (
              SELECT 1 FROM quests active_member
              WHERE active_member.owner_key = g.owner_key
                AND active_member.quest_group_id = g.id
                AND active_member.archived_at IS NULL
            )
        `
      : [];
    const groupById = new Map(
      selectedGroups.map((row) => [String(row.id), row]),
    );
    const positionByTask = new Map<string, number>();
    for (const row of weekRows) {
      if (row.quest_id != null)
        positionByTask.set(String(row.quest_id), Number(row.position));
      if (row.quest_group_id != null) {
        for (const member of groupTasks) {
          if (String(member.group_id) === String(row.quest_group_id))
            positionByTask.set(String(member.task_id), Number(row.position));
        }
      }
      if (row.review_item_id != null)
        positionByTask.set(String(row.review_item_id), Number(row.position));
    }
    const prerequisiteRows = await readQuestPrerequisites(
      tx,
      taskRows.map((row) => String(row.task_id)),
    );
    const prerequisitesByTask = new Map<
      string,
      HideoutWorkTask["prerequisites"]
    >();
    for (const row of prerequisiteRows) {
      const list = prerequisitesByTask.get(row.questId) ?? [];
      list.push({
        id: row.prerequisiteQuestId,
        title: row.prerequisiteTitle,
        status: row.prerequisiteStatus,
      });
      prerequisitesByTask.set(row.questId, list);
    }
    for (const row of taskRows)
      row.week_position = positionByTask.get(String(row.task_id)) ?? 0;
    for (const row of reviewRows)
      row.week_position = positionByTask.get(String(row.review_item_id)) ?? 0;

    const agents = await readAgents(
      tx,
      taskRows.map((row) => String(row.task_id)),
    );
    const agentsByTask = new Map(agents.map((item) => [item.taskId, [item]]));

    const tasksByGroup = new Map<string, HideoutWorkTask[]>();
    const taskById = new Map<string, HideoutWorkTask>();
    for (const row of taskRows) {
      const mapped = task(
        row,
        agentsByTask.get(String(row.task_id)) ?? [],
        prerequisitesByTask.get(String(row.task_id)) ?? [],
      );
      taskById.set(mapped.id, mapped);
      if (mapped.group)
        tasksByGroup.set(mapped.group.id, [
          ...(tasksByGroup.get(mapped.group.id) ?? []),
          mapped,
        ]);
    }
    const items: HideoutWorkItem[] = [];
    const reviewsById = new Map(
      reviewRows.map((row) => [String(row.review_item_id), review(row)]),
    );
    for (const row of weekRows) {
      if (row.quest_id != null) {
        const mapped = taskById.get(String(row.quest_id));
        if (mapped && !groupedTaskIds.has(mapped.id)) items.push(mapped);
        continue;
      }
      if (row.review_item_id != null) {
        const mapped = reviewsById.get(String(row.review_item_id));
        if (mapped) items.push(mapped);
        continue;
      }
      const members = tasksByGroup.get(String(row.quest_group_id)) ?? [];
      const groupRow = groupById.get(String(row.quest_group_id));
      if (!groupRow) continue;
      const group: HideoutWorkQuest = {
        kind: "quest",
        id: String(row.quest_group_id),
        title: String(groupRow.title),
        notes: String(groupRow.notes ?? ""),
        version: Number(groupRow.version),
        project: project(groupRow),
        progress: {
          completed: members.filter((member) => member.status === "done")
            .length,
          total: members.length,
        },
        weekPosition: Number(row.position),
        tasks: members,
        agentCount: members.reduce(
          (total, member) => total + member.agents.length,
          0,
        ),
      };
      items.push(group);
    }
    const selectedTaskIds = new Set(taskById.keys());
    return {
      weekStart,
      weekVersion,
      taskProgress: {
        completed: standaloneTasks.filter((row) => row.task_status === "done")
          .length,
        total: standaloneTasks.length,
      },
      items,
      agents: agents.filter((item) => !selectedTaskIds.has(item.taskId)),
    };
  });
}

export async function listHideoutTaskChoices() {
  const { sql } = getDb();
  const rows = await sql`
    SELECT q.id, q.title, q.status, q.quest_group_id
    FROM quests q
    WHERE q.owner_key = ${OWNER} AND q.archived_at IS NULL
    ORDER BY q.updated_at DESC, q.id
  `;
  return rows.map((row) => ({
    id: String(row.id),
    title: String(row.title),
    status: String(row.status) as TaskStatus,
    questGroupId: nullableString(row.quest_group_id),
  }));
}
