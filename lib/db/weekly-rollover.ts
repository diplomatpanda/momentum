import type { Sql } from "postgres";
import { previousMondayForWeekStart } from "../weekly-shortlist";
import { lockWeeklyWrite } from "./weekly-lock";

const OWNER = "local" as const;

function civilDate(value: unknown): string {
  return value instanceof Date
    ? value.toISOString().slice(0, 10)
    : String(value);
}

function nextMonday(value: string): string {
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + 7));
  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, "0"),
    String(date.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

function compareCivilDates(left: string, right: string) {
  return left.localeCompare(right);
}

export type WeeklyRolloverResult = {
  weekStart: string;
  previousWeekStart: string;
  processed: boolean;
  carriedCount: number;
  processedCutoff: string | null;
  processedWeeks?: string[];
};

async function rolloverSingleInTransaction(
  tx: Sql,
  weekStart: string,
): Promise<WeeklyRolloverResult> {
  const previousWeekStart = previousMondayForWeekStart(weekStart);
  const existingReceipt = await tx`
    SELECT previous_week_start, carried_count, processed_cutoff
    FROM weekly_rollover_receipts
    WHERE owner_key=${OWNER} AND week_start=${weekStart}
    FOR SHARE
  `;
  if (existingReceipt[0])
    return {
      weekStart,
      previousWeekStart: civilDate(existingReceipt[0].previous_week_start),
      processed: false,
      carriedCount: Number(existingReceipt[0].carried_count),
      processedCutoff: new Date(
        existingReceipt[0].processed_cutoff as string,
      ).toISOString(),
    };

  // Source and destination are locked in chronological order. The owner
  // schedule lock in rolloverInTransaction serializes different dates.
  await lockWeeklyWrite(tx, previousWeekStart);
  await tx`
    SELECT version FROM weekly_weeks
    WHERE owner_key=${OWNER} AND week_start=${previousWeekStart}
    FOR SHARE
  `;
  const candidates = await tx`
    SELECT m.quest_id, m.quest_group_id, m.review_item_id,
           m.review_enrollment_id, m.position
    FROM weekly_quest_memberships m
    LEFT JOIN quests q
      ON q.owner_key=m.owner_key AND q.id=m.quest_id
    LEFT JOIN projects task_project
      ON task_project.owner_key=q.owner_key AND task_project.id=q.project_id
    LEFT JOIN quest_groups g
      ON g.owner_key=m.owner_key AND g.id=m.quest_group_id
    LEFT JOIN projects group_project
      ON group_project.owner_key=g.owner_key AND group_project.id=g.project_id
    LEFT JOIN content_items c
      ON c.owner_key=m.owner_key AND c.id=m.review_item_id
    LEFT JOIN note_features nf
      ON nf.owner_key=m.owner_key AND nf.content_item_id=m.review_item_id
    WHERE m.owner_key=${OWNER} AND m.week_start=${previousWeekStart}
      AND (
        (m.quest_id IS NOT NULL AND q.archived_at IS NULL
          AND (q.project_id IS NULL OR task_project.state <> 'archived')
          AND q.status NOT IN ('done','skipped'))
        OR (m.quest_group_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM quests member
          WHERE member.owner_key=g.owner_key
            AND member.quest_group_id=g.id
            AND member.archived_at IS NULL
            AND member.status NOT IN ('done','skipped')
        ) AND (g.project_id IS NULL OR group_project.state <> 'archived'))
        OR (m.review_item_id IS NOT NULL AND c.status='active'
          AND COALESCE(nf.review_state, 'pending') NOT IN ('completed','skipped'))
      )
    ORDER BY m.position, m.quest_id NULLS LAST, m.quest_group_id NULLS LAST,
      m.review_item_id NULLS LAST
  `;

  await lockWeeklyWrite(tx, weekStart);
  const destination = await tx`
    SELECT version FROM weekly_weeks
    WHERE owner_key=${OWNER} AND week_start=${weekStart}
    FOR UPDATE
  `;
  const destinationExisted = Boolean(destination[0]);
  let currentRows = await tx`
    SELECT quest_id, quest_group_id, review_item_id, position
    FROM weekly_quest_memberships
    WHERE owner_key=${OWNER} AND week_start=${weekStart}
    FOR UPDATE
  `;
  if (candidates.length && currentRows.length === 0) {
    await tx`
      INSERT INTO weekly_weeks (owner_key, week_start, version)
      VALUES (${OWNER}, ${weekStart}, 1)
      ON CONFLICT (owner_key, week_start) DO NOTHING
    `;
    currentRows = await tx`
      SELECT quest_id, quest_group_id, review_item_id, position
      FROM weekly_quest_memberships
      WHERE owner_key=${OWNER} AND week_start=${weekStart}
      FOR UPDATE
    `;
  }
  const key = (row: Record<string, unknown>) =>
    row.quest_id != null
      ? `task:${row.quest_id}`
      : row.quest_group_id != null
        ? `quest:${row.quest_group_id}`
        : `review:${row.review_item_id}`;
  const seen = new Set(currentRows.map(key));
  let nextPosition = currentRows.reduce(
    (max, row) => Math.max(max, Number(row.position) + 1),
    0,
  );
  let carriedCount = 0;
  for (const row of candidates) {
    if (seen.has(key(row))) continue;
    await tx`
      INSERT INTO weekly_quest_memberships
        (owner_key, week_start, quest_id, quest_group_id, review_item_id,
         review_enrollment_id, position)
      VALUES (
        ${OWNER}, ${weekStart}, ${row.quest_id ?? null},
        ${row.quest_group_id ?? null}, ${row.review_item_id ?? null},
        ${row.review_enrollment_id ?? null}, ${nextPosition}
      )
    `;
    seen.add(key(row));
    nextPosition += 1;
    carriedCount += 1;
  }
  if (carriedCount > 0 && destinationExisted)
    await tx`
      UPDATE weekly_weeks SET version=version+1
      WHERE owner_key=${OWNER} AND week_start=${weekStart}
    `;

  const [receipt] = await tx`
    INSERT INTO weekly_rollover_receipts
      (owner_key, week_start, previous_week_start, processed_cutoff, carried_count)
    VALUES (${OWNER}, ${weekStart}, ${previousWeekStart}, clock_timestamp(), ${carriedCount})
    RETURNING processed_cutoff
  `;
  return {
    weekStart,
    previousWeekStart,
    processed: true,
    carriedCount,
    processedCutoff: new Date(receipt.processed_cutoff as string).toISOString(),
  };
}

/** Process the immediate prior week, then any missed weeks in order. */
export async function rolloverInTransaction(
  tx: Sql,
  currentWeekStart: string,
): Promise<WeeklyRolloverResult> {
  await tx`
    SELECT pg_advisory_xact_lock(
      hashtextextended(${`weekly-rollover:${OWNER}`}, 0)
    )
  `;
  const latest = await tx`
    SELECT max(week_start) AS week_start
    FROM weekly_rollover_receipts
    WHERE owner_key=${OWNER}
  `;
  const latestWeek = latest[0]?.week_start
    ? civilDate(latest[0].week_start)
    : null;
  if (latestWeek && compareCivilDates(latestWeek, currentWeekStart) >= 0)
    return {
      weekStart: currentWeekStart,
      previousWeekStart: previousMondayForWeekStart(currentWeekStart),
      processed: false,
      carriedCount: 0,
      processedCutoff: null,
      processedWeeks: [],
    };
  let weekStart = latestWeek
    ? nextMonday(civilDate(latest[0].week_start))
    : currentWeekStart;
  const processedWeeks: string[] = [];
  let carriedCount = 0;
  let last: WeeklyRolloverResult | null = null;
  while (compareCivilDates(weekStart, currentWeekStart) <= 0) {
    const result = await rolloverSingleInTransaction(tx, weekStart);
    if (result.processed) {
      processedWeeks.push(weekStart);
      carriedCount += result.carriedCount;
      last = result;
    }
    weekStart = nextMonday(weekStart);
  }
  if (!last)
    return {
      weekStart: currentWeekStart,
      previousWeekStart: previousMondayForWeekStart(currentWeekStart),
      processed: false,
      carriedCount: 0,
      processedCutoff: null,
      processedWeeks,
    };
  return { ...last, carriedCount, processedWeeks };
}
