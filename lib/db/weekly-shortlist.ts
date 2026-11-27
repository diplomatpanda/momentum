import { getDb } from "./client";
import { WorkspaceError } from "../workspace";
import type { LibraryReference } from "../workspace-library";
import type {
  WeeklyQuest,
  WeeklyQuestGroup,
  WeeklyWorkSuggestion,
  WeeklyWeek,
} from "../weekly-shortlist";
import { previousMondayForWeekStart } from "../weekly-shortlist";

type Row = Record<string, unknown>;
const OWNER = "local" as const;

function reference(row: Row): LibraryReference {
  return {
    id: String(row.source_id),
    title: String(row.source_title),
    kind: String(row.source_kind),
    status: String(row.source_status) as "active" | "archived",
  };
}

function task(row: Row): WeeklyQuest {
  const completed = row.quest_status === "done";
  const manualBlocker = String(row.blocked_reason ?? "").trim();
  const projectState = String(row.project_state ?? "");
  const blocker = completed
    ? null
    : manualBlocker ||
      (row.latest_run_status === "blocked" ? "A run is blocked." : null) ||
      (row.has_incomplete_prerequisite === true ||
      String(row.has_incomplete_prerequisite) === "true"
        ? "A prerequisite is incomplete."
        : null) ||
      (["archived", "paused", "done"].includes(projectState)
        ? `Project is ${projectState}.`
        : null);
  return {
    kind: "task",
    id: String(row.quest_id),
    title: String(row.quest_title),
    status: String(row.quest_status) as WeeklyQuest["status"],
    project: row.project_id
      ? {
          id: String(row.project_id),
          name: String(row.project_name),
          state: String(row.project_state),
        }
      : null,
    source: row.source_id ? reference(row) : null,
    followThrough: completed
      ? "completed"
      : blocker
        ? "newly_blocked"
        : "remaining",
    blocker,
  };
}

function group(row: Row): WeeklyQuestGroup {
  const total = Number(row.group_total ?? 0);
  const completed = Number(row.group_completed ?? 0);
  const status = total > 0 && completed === total ? "done" : "ready";
  const projectState = String(row.project_state ?? "");
  const blocker = ["archived", "paused", "done"].includes(projectState)
    ? `Project is ${projectState}.`
    : null;
  return {
    kind: "quest",
    id: String(row.group_id),
    title: String(row.group_title),
    status,
    project: row.project_id
      ? {
          id: String(row.project_id),
          name: String(row.project_name),
          state: projectState,
        }
      : null,
    source: null,
    followThrough:
      status === "done" ? "completed" : blocker ? "newly_blocked" : "remaining",
    blocker,
    progress: { completed, total },
  };
}

function suggestion(row: Row): WeeklyWorkSuggestion {
  return {
    ...task(row),
    reason: String(row.suggestion_reason),
  };
}

async function readWeek(
  tx: ReturnType<typeof getDb>["sql"],
  weekStart: string,
) {
  const rows = await tx`
    SELECT
      w.version,
      m.position,
      q.id AS quest_id,
      q.title AS quest_title,
      q.status AS quest_status,
      q.blocked_reason,
      p.id AS project_id,
      p.name AS project_name,
      p.state AS project_state,
      c.id AS source_id,
      c.title AS source_title,
      c.kind AS source_kind,
      c.status AS source_status,
      latest_run.status AS latest_run_status,
      EXISTS (
        SELECT 1
        FROM quest_prerequisites qp
        JOIN quests prerequisite
          ON prerequisite.id = qp.prerequisite_quest_id
         AND prerequisite.owner_key = 'local'
        WHERE qp.owner_key = 'local'
          AND qp.quest_id = q.id
          AND qp.removed_at IS NULL
          AND prerequisite.status <> 'done'
      ) AS has_incomplete_prerequisite,
      g.id AS group_id,
      g.title AS group_title,
      COALESCE(group_progress.group_total, 0) AS group_total,
      COALESCE(group_progress.group_completed, 0) AS group_completed,
      g.project_id AS group_project_id
    FROM weekly_weeks w
    LEFT JOIN weekly_quest_memberships m
      ON m.owner_key = w.owner_key AND m.week_start = w.week_start
    LEFT JOIN quests q
      ON q.id = m.quest_id AND q.owner_key = w.owner_key
    LEFT JOIN quest_groups g
      ON g.id = m.quest_group_id AND g.owner_key = w.owner_key
    LEFT JOIN LATERAL (
      SELECT count(*)::int AS group_total,
             count(*) FILTER (WHERE member.status = 'done')::int AS group_completed
      FROM quests member
      WHERE member.owner_key = g.owner_key AND member.quest_group_id = g.id
    ) group_progress ON true
    LEFT JOIN projects p
      ON p.id = COALESCE(q.project_id, g.project_id) AND p.owner_key = w.owner_key
    LEFT JOIN content_items c
      ON c.id = q.source_item_id AND c.owner_key = w.owner_key
    LEFT JOIN LATERAL (
      SELECT r.status
      FROM agent_runs r
      WHERE r.owner_key = 'local' AND r.quest_id = q.id
      ORDER BY r.created_at DESC, r.id DESC
      LIMIT 1
    ) latest_run ON true
    WHERE w.owner_key = ${OWNER} AND w.week_start = ${weekStart}
    ORDER BY m.position ASC
  `;
  const version = rows[0]?.version == null ? 0 : Number(rows[0].version);
  const items = rows
    .filter((row) => row.quest_id != null || row.group_id != null)
    .map((row) => (row.group_id != null ? group(row) : task(row)));
  return {
    ownerKey: OWNER,
    weekStart,
    version,
    items,
    quests: items.filter((item): item is WeeklyQuest => item.kind === "task"),
  } satisfies WeeklyWeek;
}

async function readSuggestions(
  tx: ReturnType<typeof getDb>["sql"],
  weekStart: string,
) {
  const rows = await tx`
    SELECT
      q.id AS quest_id,
      q.title AS quest_title,
      q.status AS quest_status,
      q.blocked_reason,
      p.id AS project_id,
      p.name AS project_name,
      p.state AS project_state,
      c.id AS source_id,
      c.title AS source_title,
      c.kind AS source_kind,
      c.status AS source_status,
      latest_run.status AS latest_run_status,
      FALSE AS has_incomplete_prerequisite,
      CASE
        WHEN q.status = 'in_progress' THEN 'Already in progress.'
        WHEN q.status = 'review' THEN 'Needs review.'
        WHEN EXISTS (
          SELECT 1 FROM quest_prerequisites qp
          JOIN quests prerequisite
            ON prerequisite.id = qp.prerequisite_quest_id
           AND prerequisite.owner_key = 'local'
          WHERE qp.owner_key = 'local'
            AND qp.quest_id = q.id
            AND qp.removed_at IS NULL
        ) THEN 'Prerequisites are complete.'
        ELSE 'Ready to start.'
      END AS suggestion_reason
    FROM quests q
    LEFT JOIN projects p
      ON p.id = q.project_id AND p.owner_key = 'local'
    LEFT JOIN content_items c
      ON c.id = q.source_item_id AND c.owner_key = 'local'
    LEFT JOIN LATERAL (
      SELECT r.status
      FROM agent_runs r
      WHERE r.owner_key = 'local' AND r.quest_id = q.id
      ORDER BY r.created_at DESC, r.id DESC
      LIMIT 1
    ) latest_run ON true
    WHERE q.owner_key = 'local'
      AND q.status IN ('ready', 'in_progress', 'review')
      AND NOT COALESCE(q.blocked_reason ~ '[^[:space:]]', FALSE)
      AND (q.project_id IS NULL OR p.state IN ('idea', 'exploring', 'active'))
      AND (q.source_item_id IS NULL OR c.status = 'active')
      AND NOT EXISTS (
        SELECT 1 FROM agent_runs r
        WHERE r.owner_key = 'local'
          AND r.quest_id = q.id
          AND r.status IN ('queued', 'running', 'awaiting_approval')
      )
      AND COALESCE((
        SELECT r_latest.status
        FROM agent_runs r_latest
        WHERE r_latest.owner_key = 'local'
          AND r_latest.quest_id = q.id
        ORDER BY r_latest.created_at DESC, r_latest.id DESC
        LIMIT 1
      ), '') <> 'blocked'
      AND NOT EXISTS (
        SELECT 1
        FROM quest_prerequisites qp
        JOIN quests prerequisite
          ON prerequisite.id = qp.prerequisite_quest_id
         AND prerequisite.owner_key = 'local'
        WHERE qp.owner_key = 'local'
          AND qp.quest_id = q.id
          AND qp.removed_at IS NULL
          AND prerequisite.status <> 'done'
      )
      AND NOT EXISTS (
        SELECT 1
        FROM weekly_quest_memberships selected
        WHERE selected.owner_key = 'local'
          AND selected.week_start = ${weekStart}
          AND selected.quest_id = q.id
      )
    ORDER BY
      CASE q.status
        WHEN 'in_progress' THEN 0
        WHEN 'review' THEN 1
        ELSE 2
      END,
      q.updated_at DESC,
      q.id
    LIMIT 3
  `;
  return rows.map(suggestion);
}

export async function getWeeklyShortlist(weekStart: string) {
  const { sql } = getDb();
  return sql.begin(async (tx) => ({
    week: await readWeek(tx, weekStart),
    previousWeek: await readWeek(tx, previousMondayForWeekStart(weekStart)),
    suggestions: await readSuggestions(tx, weekStart),
  }));
}

export async function saveWeeklyShortlist(input: {
  weekStart: string;
  expectedVersion: number;
  items?: { kind: "task" | "quest"; id: string }[];
  questIds?: string[];
}) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const items =
      input.items ??
      (input.questIds ?? []).map((id) => ({ kind: "task" as const, id }));
    const current = await tx`
      SELECT version FROM weekly_weeks
      WHERE owner_key = ${OWNER} AND week_start = ${input.weekStart}
      FOR UPDATE
    `;
    let created = false;
    if (!current[0] && input.expectedVersion === 0) {
      const inserted = await tx`
        INSERT INTO weekly_weeks (owner_key, week_start, version)
        VALUES (${OWNER}, ${input.weekStart}, 1)
        ON CONFLICT (owner_key, week_start) DO NOTHING
        RETURNING version
      `;
      created = Boolean(inserted[0]);
    }
    const locked = await tx`
      SELECT version FROM weekly_weeks
      WHERE owner_key = ${OWNER} AND week_start = ${input.weekStart}
      FOR UPDATE
    `;
    const version = locked[0] ? Number(locked[0].version) : 0;
    if (!created && version !== input.expectedVersion) {
      return {
        conflict: true as const,
        week: await readWeek(tx, input.weekStart),
        suggestions: await readSuggestions(tx, input.weekStart),
      };
    }

    const taskIds = items
      .filter((item) => item.kind === "task")
      .map((item) => item.id);
    const groupIds = items
      .filter((item) => item.kind === "quest")
      .map((item) => item.id);
    const questRows = taskIds.length
      ? await tx`
          SELECT id FROM quests
          WHERE owner_key = ${OWNER} AND id = ANY(${taskIds}::uuid[])
        `
      : [];
    const groupRows = groupIds.length
      ? await tx`
          SELECT id FROM quest_groups
          WHERE owner_key = ${OWNER} AND id = ANY(${groupIds}::uuid[])
        `
      : [];
    if (
      questRows.length !== taskIds.length ||
      groupRows.length !== groupIds.length ||
      new Set(items.map((item) => item.kind + ":" + item.id)).size !==
        items.length
    )
      throw new WorkspaceError(
        "One or more weekly items are not available.",
        400,
      );

    if (!created) {
      const updated = await tx`
        UPDATE weekly_weeks
        SET version = version + 1
        WHERE owner_key = ${OWNER}
          AND week_start = ${input.weekStart}
          AND version = ${input.expectedVersion}
        RETURNING version
      `;
      if (!updated[0])
        return {
          conflict: true as const,
          week: await readWeek(tx, input.weekStart),
          suggestions: await readSuggestions(tx, input.weekStart),
        };
    }

    await tx`
      DELETE FROM weekly_quest_memberships
      WHERE owner_key = ${OWNER} AND week_start = ${input.weekStart}
    `;
    for (const [position, item] of items.entries()) {
      await tx`
        INSERT INTO weekly_quest_memberships
          (owner_key, week_start, quest_id, quest_group_id, position)
        VALUES (
          ${OWNER},
          ${input.weekStart},
          ${item.kind === "task" ? item.id : null},
          ${item.kind === "quest" ? item.id : null},
          ${position}
        )
      `;
    }
    return {
      conflict: false as const,
      week: await readWeek(tx, input.weekStart),
      suggestions: await readSuggestions(tx, input.weekStart),
    };
  });
}
