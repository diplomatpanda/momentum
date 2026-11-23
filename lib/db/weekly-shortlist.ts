import { getDb } from "./client";
import { WorkspaceError } from "../workspace";
import type { LibraryReference } from "../workspace-library";
import type { WeeklyQuest, WeeklyWeek } from "../weekly-shortlist";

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

function quest(row: Row): WeeklyQuest {
  return {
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
  };
}

async function readWeek(
  tx: ReturnType<typeof getDb>["sql"],
  weekStart: string,
) {
  const rows = await tx`
    SELECT
      w.version,
      q.id AS quest_id,
      q.title AS quest_title,
      q.status AS quest_status,
      p.id AS project_id,
      p.name AS project_name,
      p.state AS project_state,
      c.id AS source_id,
      c.title AS source_title,
      c.kind AS source_kind,
      c.status AS source_status
    FROM weekly_weeks w
    LEFT JOIN weekly_quest_memberships m
      ON m.owner_key = w.owner_key AND m.week_start = w.week_start
    LEFT JOIN quests q
      ON q.id = m.quest_id AND q.owner_key = w.owner_key
    LEFT JOIN projects p
      ON p.id = q.project_id AND p.owner_key = w.owner_key
    LEFT JOIN content_items c
      ON c.id = q.source_item_id AND c.owner_key = w.owner_key
    WHERE w.owner_key = ${OWNER} AND w.week_start = ${weekStart}
    ORDER BY m.position ASC
  `;
  const version = rows[0]?.version == null ? 0 : Number(rows[0].version);
  return {
    ownerKey: OWNER,
    weekStart,
    version,
    quests: rows.filter((row) => row.quest_id != null).map(quest),
  } satisfies WeeklyWeek;
}

export async function getWeeklyShortlist(weekStart: string) {
  const { sql } = getDb();
  return sql.begin((tx) => readWeek(tx, weekStart));
}

export async function saveWeeklyShortlist(input: {
  weekStart: string;
  expectedVersion: number;
  questIds: string[];
}) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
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
      };
    }

    const questRows = input.questIds.length
      ? await tx`
          SELECT id FROM quests
          WHERE owner_key = ${OWNER} AND id = ANY(${input.questIds}::uuid[])
        `
      : [];
    if (questRows.length !== input.questIds.length)
      throw new WorkspaceError("One or more quests are not available.", 400);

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
        };
    }

    await tx`
      DELETE FROM weekly_quest_memberships
      WHERE owner_key = ${OWNER} AND week_start = ${input.weekStart}
    `;
    for (const [position, questId] of input.questIds.entries()) {
      await tx`
        INSERT INTO weekly_quest_memberships
          (owner_key, week_start, quest_id, position)
        VALUES (${OWNER}, ${input.weekStart}, ${questId}, ${position})
      `;
    }
    return {
      conflict: false as const,
      week: await readWeek(tx, input.weekStart),
    };
  });
}
