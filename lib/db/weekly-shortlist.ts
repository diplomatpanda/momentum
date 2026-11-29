import { getDb } from "./client";
import { WorkspaceError } from "../workspace";
import type { LibraryReference } from "../workspace-library";
import type {
  WeeklyQuest,
  WeeklyQuestGroup,
  WeeklyReview,
  WeeklyWorkSuggestion,
  WeeklyWeek,
} from "../weekly-shortlist";
import {
  currentWorkspaceWeek,
  previousMondayForWeekStart,
  WEEKLY_QUEST_REVIEW_LIMIT,
  type WeeklyItemRef,
} from "../weekly-shortlist";
import {
  ensureMovementReviewForContentInTransaction,
  syncMovementReviewStateInTransaction,
} from "./movement-review";
import { lockWeeklyWrite } from "./weekly-lock";
import { rolloverInTransaction } from "./weekly-rollover";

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
    archivedAt:
      row.archived_at instanceof Date
        ? row.archived_at.toISOString()
        : row.archived_at == null
          ? null
          : String(row.archived_at),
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

function review(row: Row): WeeklyReview {
  const outcome =
    row.review_outcome == null ? null : String(row.review_outcome);
  const status = (
    outcome === "complete"
      ? "completed"
      : outcome === "defer"
        ? "deferred"
        : outcome === "skip"
          ? "skipped"
          : String(row.review_status ?? "pending")
  ) as WeeklyReview["status"];
  const dueOn =
    row.review_due_on == null ? null : String(row.review_due_on).slice(0, 10);
  const history = Array.isArray(row.review_history)
    ? (row.review_history as Array<Record<string, unknown>>).map((entry) => ({
        outcome: String(entry.outcome),
        reason: entry.reason == null ? null : String(entry.reason),
        occurredAt: String(entry.occurredAt ?? entry.occurred_at ?? ""),
      }))
    : [];
  const completed = status === "completed" || outcome === "complete";
  const blocker =
    dueOn && dueOn < new Date().toISOString().slice(0, 10)
      ? `Due ${dueOn}`
      : null;
  return {
    kind: "review",
    id: String(row.review_item_id),
    title: String(row.review_title),
    status,
    project: null,
    source: null,
    followThrough: completed
      ? "completed"
      : blocker
        ? "newly_blocked"
        : "remaining",
    blocker,
    outcome,
    dueOn,
    history,
    reviewEnrollmentId:
      row.review_enrollment_id == null
        ? null
        : String(row.review_enrollment_id),
    weekPosition: Number(row.position ?? 0),
  };
}

function suggestion(row: Row): WeeklyWorkSuggestion {
  return {
    ...task(row),
    reason: String(row.suggestion_reason),
  };
}

function reviewSuggestion(row: Row): WeeklyWorkSuggestion {
  return {
    ...review(row),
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
      q.target_end_date::text AS target_end_date,
      q.quest_group_id AS task_group_id,
      q.archived_at,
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
      ,r.id AS review_item_id,
      m.review_enrollment_id,
      r.title AS review_title,
      COALESCE(nf.review_state, CASE WHEN r.status = 'archived' THEN 'completed' ELSE 'pending' END) AS review_status,
      nf.review_due_on,
      latest_review.outcome AS review_outcome,
      latest_review.history AS review_history,
      NULL::date AS unused_review_due_on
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
        AND member.archived_at IS NULL
    ) group_progress ON true
    LEFT JOIN projects p
      ON p.id = COALESCE(q.project_id, g.project_id) AND p.owner_key = w.owner_key
    LEFT JOIN content_items c
      ON c.id = q.source_item_id AND c.owner_key = w.owner_key
    LEFT JOIN content_items r
      ON r.id = m.review_item_id AND r.owner_key = w.owner_key
    LEFT JOIN LATERAL (
      SELECT o.outcome,
        (SELECT json_agg(json_build_object(
          'outcome', h.outcome,
          'reason', h.reason,
          'occurredAt', h.occurred_at
        ) ORDER BY h.occurred_at DESC, h.id DESC)
         FROM note_review_outcomes h
         WHERE h.owner_key = w.owner_key AND h.review_item_id = r.id
           AND h.review_enrollment_id = m.review_enrollment_id
           AND h.week_start = w.week_start AND h.position = m.position) AS history
      FROM note_review_outcomes o
      WHERE o.owner_key = w.owner_key AND o.review_item_id = r.id
        AND o.review_enrollment_id = m.review_enrollment_id
        AND o.week_start = w.week_start AND o.position = m.position
      ORDER BY o.occurred_at DESC, o.id DESC
      LIMIT 1
    ) latest_review ON true
    LEFT JOIN note_features nf
      ON nf.owner_key = w.owner_key AND nf.content_item_id = r.id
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
  const reviews = rows.filter((row) => row.review_item_id != null).map(review);
  const ordered = rows
    .filter(
      (row) =>
        row.quest_id != null ||
        row.group_id != null ||
        row.review_item_id != null,
    )
    .map((row) =>
      row.review_item_id != null
        ? review(row)
        : row.group_id != null
          ? group(row)
          : task(row),
    );
  return {
    ownerKey: OWNER,
    weekStart,
    version,
    items: ordered,
    quests: items.filter((item): item is WeeklyQuest => item.kind === "task"),
    reviews,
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
        WHEN q.target_end_date < CURRENT_DATE THEN 'Overdue since ' || q.target_end_date::text || '.'
        WHEN q.target_end_date = CURRENT_DATE THEN 'Due today.'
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
      AND q.archived_at IS NULL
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
          AND (selected.quest_id = q.id OR EXISTS (
            SELECT 1 FROM weekly_quest_memberships selected_group
            WHERE selected_group.owner_key = selected.owner_key
              AND selected_group.week_start = selected.week_start
              AND selected_group.quest_group_id = q.quest_group_id
          ))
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

async function readReviewSuggestions(
  tx: ReturnType<typeof getDb>["sql"],
  weekStart: string,
) {
  const reviewRows = await tx`
    SELECT c.id AS review_item_id, c.title AS review_title,
      nf.review_state AS review_status,
      latest_review.outcome AS review_outcome,
      nf.review_due_on,
      CASE
        WHEN nf.review_due_on < CURRENT_DATE THEN 'Overdue since ' || nf.review_due_on::text || '.'
        WHEN nf.review_due_on = CURRENT_DATE THEN 'Due today.'
        WHEN latest_review.outcome = 'defer' THEN 'Deferred previously.'
        ELSE 'Ready for review.'
      END AS suggestion_reason
    FROM content_items c
    JOIN note_features nf
      ON nf.owner_key = c.owner_key AND nf.content_item_id = c.id
    LEFT JOIN LATERAL (
      SELECT o.outcome
      FROM note_review_outcomes o
      WHERE o.owner_key = 'local' AND o.review_item_id = c.id
      ORDER BY o.occurred_at DESC, o.id DESC
      LIMIT 1
    ) latest_review ON true
    WHERE c.owner_key = 'local'
      AND c.kind IN ('Note', 'Link', 'Review')
      AND c.status = 'active'
      AND nf.review_state = 'pending'
      AND NOT EXISTS (
        SELECT 1 FROM weekly_quest_memberships selected
        WHERE selected.owner_key = 'local'
          AND selected.week_start = ${weekStart}
          AND selected.review_item_id = c.id
      )
    ORDER BY c.updated_at DESC, c.id
    LIMIT 3
  `;
  return reviewRows.map(reviewSuggestion);
}

export async function getWeeklyShortlist(weekStart: string) {
  const { sql } = getDb();
  return sql.begin(async (tx) => ({
    week: await readWeek(tx, weekStart),
    previousWeek: await readWeek(tx, previousMondayForWeekStart(weekStart)),
    suggestions: await readSuggestions(tx, weekStart),
    reviewSuggestions: await readReviewSuggestions(tx, weekStart),
  }));
}

type WeeklyWrite = {
  weekStart: string;
  expectedVersion: number;
  current?: boolean;
};

async function lockWritableWeek(
  tx: ReturnType<typeof getDb>["sql"],
  weekStart: string,
  current?: boolean,
) {
  if (current) {
    if (weekStart !== currentWorkspaceWeek())
      throw new WorkspaceError(
        "A new week has started. Refresh and try again.",
        409,
      );
    await rolloverInTransaction(tx, weekStart);
  }
  await lockWeeklyWrite(tx, weekStart);
}

async function readWriteResult(
  tx: ReturnType<typeof getDb>["sql"],
  weekStart: string,
  conflict: boolean,
) {
  return {
    conflict,
    week: await readWeek(tx, weekStart),
    suggestions: await readSuggestions(tx, weekStart),
    reviewSuggestions: await readReviewSuggestions(tx, weekStart),
  };
}

export async function saveWeeklyShortlist(
  input: WeeklyWrite & {
    items?: WeeklyItemRef[];
    questIds?: string[];
  },
) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const items =
      input.items ??
      (input.questIds ?? []).map((id) => ({ kind: "task" as const, id }));
    await lockWritableWeek(tx, input.weekStart, input.current);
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
    if (input.questIds && locked[0]) {
      const nonTask = await tx`
        SELECT 1 FROM weekly_quest_memberships
        WHERE owner_key=${OWNER} AND week_start=${input.weekStart}
          AND (quest_group_id IS NOT NULL OR review_item_id IS NOT NULL)
        LIMIT 1
      `;
      if (nonTask[0])
        throw new WorkspaceError(
          "The legacy task-only weekly save cannot replace quest or review memberships.",
          409,
        );
    }
    if (!created && version !== input.expectedVersion) {
      return {
        conflict: true as const,
        week: await readWeek(tx, input.weekStart),
        suggestions: await readSuggestions(tx, input.weekStart),
        reviewSuggestions: await readReviewSuggestions(tx, input.weekStart),
      };
    }

    const nonTasks = items.filter(({ kind }) => kind !== "task");
    if (nonTasks.length > WEEKLY_QUEST_REVIEW_LIMIT) {
      const savedIds = new Set(
        (await readWeek(tx, input.weekStart)).items.map(
          ({ kind, id }) => `${kind}:${id}`,
        ),
      );
      if (nonTasks.some(({ kind, id }) => !savedIds.has(`${kind}:${id}`)))
        throw new WorkspaceError(
          "A week can contain at most 25 quests and reviews.",
          400,
        );
    }

    const taskIds = items
      .filter((item) => item.kind === "task")
      .map((item) => item.id);
    const groupIds = items
      .filter((item) => item.kind === "quest")
      .map((item) => item.id);
    const reviewIds = items
      .filter((item) => item.kind === "review")
      .map((item) => item.id);
    const taskRows = taskIds.length
      ? await tx`
          SELECT id, archived_at FROM quests
          WHERE owner_key = ${OWNER} AND id = ANY(${taskIds}::uuid[])
          ORDER BY id FOR SHARE
        `
      : [];
    const groupRows = groupIds.length
      ? await tx`
          SELECT id FROM quest_groups
          WHERE owner_key = ${OWNER} AND id = ANY(${groupIds}::uuid[])
        `
      : [];
    const reviewRows = reviewIds.length
      ? await tx`
          SELECT id FROM content_items
          WHERE owner_key = ${OWNER} AND id = ANY(${reviewIds}::uuid[])
            AND kind IN ('Note', 'Link', 'Review') AND status = 'active'
        `
      : [];
    const existingReviews = await tx`
      SELECT review_item_id, review_enrollment_id
      FROM weekly_quest_memberships
      WHERE owner_key=${OWNER} AND week_start=${input.weekStart}
        AND review_item_id IS NOT NULL
    `;
    const enrollmentByReview = new Map(
      existingReviews.map((row) => [
        String(row.review_item_id),
        row.review_enrollment_id == null
          ? crypto.randomUUID()
          : String(row.review_enrollment_id),
      ]),
    );
    const archivedTaskIds = taskRows
      .filter((row) => row.archived_at != null)
      .map((row) => String(row.id));
    const existingTaskMemberships = archivedTaskIds.length
      ? await tx`
          SELECT quest_id FROM weekly_quest_memberships
          WHERE owner_key=${OWNER} AND week_start=${input.weekStart}
            AND quest_id = ANY(${archivedTaskIds}::uuid[])
        `
      : [];
    const existingTaskIds = new Set(
      existingTaskMemberships.map((row) => String(row.quest_id)),
    );
    if (archivedTaskIds.some((id) => !existingTaskIds.has(id)))
      throw new WorkspaceError(
        "Archived tasks cannot be added to a weekly list.",
        409,
      );
    if (
      taskRows.length !== taskIds.length ||
      groupRows.length !== groupIds.length ||
      reviewRows.length !== reviewIds.length ||
      new Set(items.map((item) => item.kind + ":" + item.id)).size !==
        items.length
    )
      throw new WorkspaceError(
        "One or more weekly items are not available.",
        400,
      );

    // Weekly review is a projection of the real Movement inbox. Enroll each
    // canonical item in this transaction before writing the membership so a
    // Review action can never be privately pending in only one surface.
    for (const reviewId of reviewIds)
      await ensureMovementReviewForContentInTransaction(tx, {
        contentItemId: reviewId,
        requeue: !enrollmentByReview.has(reviewId),
      });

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
          reviewSuggestions: await readReviewSuggestions(tx, input.weekStart),
        };
    }

    await tx`
      DELETE FROM weekly_quest_memberships
      WHERE owner_key = ${OWNER} AND week_start = ${input.weekStart}
    `;
    for (const [position, item] of items.entries()) {
      const enrollment =
        item.kind === "review"
          ? (enrollmentByReview.get(item.id) ?? crypto.randomUUID())
          : null;
      if (item.kind === "review" && !enrollmentByReview.has(item.id)) {
        await tx`
          INSERT INTO note_features
            (id, owner_key, content_item_id, review_state, pending_token)
          VALUES (${crypto.randomUUID()}, ${OWNER}, ${item.id}, 'pending', ${enrollment})
          ON CONFLICT (owner_key, content_item_id) DO UPDATE
            SET review_state='pending', pending_token=${enrollment},
                version=note_features.version+1, updated_at=now()
        `;
        await tx`
          INSERT INTO note_review_outcomes
            (id, owner_key, review_item_id, review_enrollment_id, week_start, position, outcome, reason, request_id)
          VALUES
            (${crypto.randomUUID()}, ${OWNER}, ${item.id}, ${enrollment}, ${input.weekStart}, ${position}, 'requeue', 'Added to weekly review.', ${crypto.randomUUID()})
        `;
      }
      await tx`
        INSERT INTO weekly_quest_memberships
          (owner_key, week_start, quest_id, quest_group_id, review_item_id, review_enrollment_id, position)
        VALUES (
          ${OWNER},
          ${input.weekStart},
          ${item.kind === "task" ? item.id : null},
          ${item.kind === "quest" ? item.id : null},
          ${item.kind === "review" ? item.id : null},
          ${enrollment},
          ${position}
        )
      `;
    }
    return {
      conflict: false as const,
      week: await readWeek(tx, input.weekStart),
      suggestions: await readSuggestions(tx, input.weekStart),
      reviewSuggestions: await readReviewSuggestions(tx, input.weekStart),
    };
  });
}

/** Append one item without replacing a user's in-progress ordered draft. */
export async function addWeeklyItem(
  input: WeeklyWrite & {
    item: WeeklyItemRef;
  },
) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    await lockWritableWeek(tx, input.weekStart, input.current);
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
    if (!created && version !== input.expectedVersion)
      return {
        conflict: true as const,
        week: await readWeek(tx, input.weekStart),
        suggestions: await readSuggestions(tx, input.weekStart),
        reviewSuggestions: await readReviewSuggestions(tx, input.weekStart),
      };

    const existing = await tx`
      SELECT 1 FROM weekly_quest_memberships
      WHERE owner_key = ${OWNER} AND week_start = ${input.weekStart}
        AND ${
          input.item.kind === "task"
            ? tx`quest_id = ${input.item.id}`
            : input.item.kind === "quest"
              ? tx`quest_group_id = ${input.item.id}`
              : tx`review_item_id = ${input.item.id}`
        }
    `;
    if (existing[0])
      return {
        conflict: false as const,
        week: await readWeek(tx, input.weekStart),
        suggestions: await readSuggestions(tx, input.weekStart),
        reviewSuggestions: await readReviewSuggestions(tx, input.weekStart),
      };
    if (input.item.kind !== "task") {
      const [{ count }] = await tx`
        SELECT count(*)::int AS count
        FROM weekly_quest_memberships
        WHERE owner_key=${OWNER} AND week_start=${input.weekStart}
          AND quest_id IS NULL
      `;
      if (Number(count) >= WEEKLY_QUEST_REVIEW_LIMIT)
        throw new WorkspaceError(
          "A week can contain at most 25 quests and reviews.",
          400,
        );
    }

    const valid =
      input.item.kind === "quest"
        ? await tx`SELECT 1 FROM quest_groups WHERE owner_key=${OWNER} AND id=${input.item.id}`
        : input.item.kind === "task"
          ? await tx`SELECT 1 FROM quests WHERE owner_key=${OWNER} AND id=${input.item.id} AND archived_at IS NULL FOR SHARE`
          : await tx`SELECT 1 FROM content_items WHERE owner_key=${OWNER} AND id=${input.item.id} AND kind IN ('Note', 'Link', 'Review') AND status='active'`;
    if (!valid[0])
      throw new WorkspaceError(
        "One or more weekly items are not available.",
        400,
      );

    if (!created) {
      const updated = await tx`
        UPDATE weekly_weeks SET version = version + 1
        WHERE owner_key=${OWNER} AND week_start=${input.weekStart} AND version=${input.expectedVersion}
        RETURNING version
      `;
      if (!updated[0])
        return {
          conflict: true as const,
          week: await readWeek(tx, input.weekStart),
          suggestions: await readSuggestions(tx, input.weekStart),
          reviewSuggestions: await readReviewSuggestions(tx, input.weekStart),
        };
    }
    const [{ position }] = await tx`
      SELECT COALESCE(max(position) + 1, 0)::int AS position
      FROM weekly_quest_memberships
      WHERE owner_key=${OWNER} AND week_start=${input.weekStart}
    `;
    const enrollment =
      input.item.kind === "review" ? crypto.randomUUID() : null;
    if (input.item.kind === "review") {
      await ensureMovementReviewForContentInTransaction(tx, {
        contentItemId: input.item.id,
      });
      await tx`
        INSERT INTO note_features
          (id, owner_key, content_item_id, review_state, pending_token)
        VALUES (${crypto.randomUUID()}, ${OWNER}, ${input.item.id}, 'pending', ${enrollment})
        ON CONFLICT (owner_key, content_item_id) DO UPDATE
          SET review_state='pending', pending_token=${enrollment},
              version=note_features.version+1, updated_at=now()
      `;
      await tx`
        INSERT INTO note_review_outcomes
          (id, owner_key, review_item_id, review_enrollment_id, week_start, position, outcome, reason, request_id)
        VALUES
          (${crypto.randomUUID()}, ${OWNER}, ${input.item.id}, ${enrollment}, ${input.weekStart}, ${position}, 'requeue', 'Added to weekly review.', ${crypto.randomUUID()})
      `;
    }
    await tx`
      INSERT INTO weekly_quest_memberships
        (owner_key, week_start, quest_id, quest_group_id, review_item_id, review_enrollment_id, position)
      VALUES (
        ${OWNER}, ${input.weekStart},
        ${input.item.kind === "task" ? input.item.id : null},
        ${input.item.kind === "quest" ? input.item.id : null},
        ${input.item.kind === "review" ? input.item.id : null},
        ${enrollment}, ${position}
      )
    `;
    return {
      conflict: false as const,
      week: await readWeek(tx, input.weekStart),
      suggestions: await readSuggestions(tx, input.weekStart),
      reviewSuggestions: await readReviewSuggestions(tx, input.weekStart),
    };
  });
}

/** Remove a single saved membership and leave the underlying work alone. */
export async function removeWeeklyItem(
  input: WeeklyWrite & { item: WeeklyItemRef },
) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    await lockWritableWeek(tx, input.weekStart, input.current);
    const [current] = await tx`
      SELECT version FROM weekly_weeks
      WHERE owner_key=${OWNER} AND week_start=${input.weekStart}
      FOR UPDATE
    `;
    if (Number(current?.version ?? 0) !== input.expectedVersion)
      return readWriteResult(tx, input.weekStart, true);

    const { kind, id } = input.item;
    const removed = await tx`
      DELETE FROM weekly_quest_memberships
      WHERE owner_key=${OWNER} AND week_start=${input.weekStart}
        AND ${
          kind === "task"
            ? tx`quest_id=${id}`
            : kind === "quest"
              ? tx`quest_group_id=${id}`
              : tx`review_item_id=${id}`
        }
      RETURNING position
    `;
    if (removed.length)
      await tx`
        UPDATE weekly_weeks SET version=version+1
        WHERE owner_key=${OWNER} AND week_start=${input.weekStart}
      `;
    return readWriteResult(tx, input.weekStart, false);
  });
}

/** Append a review decision; never overwrite the prior outcome on requeue. */
export async function recordWeeklyReviewOutcome(input: {
  reviewItemId: string;
  weekStart: string;
  position: number;
  reviewEnrollmentId: string;
  outcome: "complete" | "defer" | "skip" | "requeue";
  requestId: string;
  reason?: string | null;
  current?: boolean;
}) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    await lockWritableWeek(tx, input.weekStart, input.current);
    const membership = await tx`
      SELECT m.review_enrollment_id
      FROM weekly_quest_memberships m
      WHERE m.owner_key=${OWNER} AND m.week_start=${input.weekStart}
        AND m.position=${input.position} AND m.review_item_id=${input.reviewItemId}
        AND NOT EXISTS (
          SELECT 1 FROM weekly_rollover_receipts processed
          WHERE processed.owner_key=m.owner_key AND processed.previous_week_start=m.week_start
        )
        AND NOT EXISTS (
          SELECT 1 FROM weekly_quest_memberships newer
          WHERE newer.owner_key=m.owner_key AND newer.review_item_id=m.review_item_id
            AND newer.review_enrollment_id=m.review_enrollment_id
            AND newer.week_start > m.week_start
        )
      FOR UPDATE OF m
    `;
    if (
      !membership[0] ||
      String(membership[0].review_enrollment_id) !== input.reviewEnrollmentId
    )
      throw new WorkspaceError("This weekly review is no longer current.", 409);
    const rows = await tx`
      INSERT INTO note_review_outcomes
        (id, owner_key, review_item_id, review_enrollment_id, week_start, position, outcome, reason, request_id)
      VALUES
        (${crypto.randomUUID()}, ${OWNER}, ${input.reviewItemId}, ${input.reviewEnrollmentId}, ${input.weekStart}, ${input.position}, ${input.outcome}, ${input.reason ?? null}, ${input.requestId})
      ON CONFLICT (request_id) DO NOTHING
      RETURNING id, review_item_id, outcome, reason, occurred_at
    `;
    if (rows[0]) {
      const nextState =
        input.outcome === "complete"
          ? "completed"
          : input.outcome === "defer"
            ? "deferred"
            : input.outcome === "skip"
              ? "skipped"
              : "pending";
      await tx`
        UPDATE note_features
        SET review_state=${nextState},
            pending_token=CASE
              WHEN ${input.outcome} IN ('complete','skip') THEN NULL
              WHEN ${input.outcome}='requeue' THEN ${input.reviewEnrollmentId}
              ELSE pending_token
            END,
            version=version+1, updated_at=now()
        WHERE owner_key=${OWNER} AND content_item_id=${input.reviewItemId}
          AND pending_token=${input.reviewEnrollmentId}
      `;
      await syncMovementReviewStateInTransaction(tx, {
        contentItemId: input.reviewItemId,
        state:
          input.outcome === "complete"
            ? "kept"
            : input.outcome === "requeue"
              ? "pending"
              : "deferred",
      });
      return rows[0];
    }
    const existing = await tx`
      SELECT id, review_item_id, outcome, reason, occurred_at
      FROM note_review_outcomes WHERE owner_key=${OWNER} AND request_id=${input.requestId}
    `;
    return existing[0] ?? null;
  });
}
