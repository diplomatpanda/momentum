import { getDb } from "./client";
import type { WeeklyWorkContext } from "../weekly-context";

export async function getWeeklyWorkContext(kind: "task" | "quest", id: string) {
  const { sql } = getDb();
  const work =
    kind === "task"
      ? sql`SELECT project_id, source_item_id FROM quests WHERE owner_key='local' AND id=${id}`
      : sql`SELECT project_id, NULL::uuid AS source_item_id FROM quest_groups WHERE owner_key='local' AND id=${id}`;
  const [context] = await sql<WeeklyWorkContext[]>`
    WITH RECURSIVE work AS (${work}),
    path AS (
      SELECT p.id, p.name, p.area_id, p.parent_project_id, 0 AS depth
      FROM projects p JOIN work w ON w.project_id=p.id WHERE p.owner_key='local'
      UNION ALL
      SELECT p.id, p.name, p.area_id, p.parent_project_id, path.depth+1
      FROM path JOIN projects p ON path.parent_project_id=p.id WHERE p.owner_key='local'
    ),
    note_ids AS (
      SELECT source_item_id AS id, true AS source FROM work WHERE source_item_id IS NOT NULL
      UNION ALL
      SELECT l.item_id, false FROM quest_library_items l
      WHERE ${kind}::text='task' AND l.quest_id=${id}
      UNION ALL
      SELECT l.item_id, false FROM project_library_items l JOIN work ON work.project_id=l.project_id
    ),
    notes AS (
      SELECT c.id, c.title, bool_or(n.source) AS source
      FROM note_ids n JOIN content_items c ON c.id=n.id
      WHERE c.owner_key='local' AND c.status='active'
      GROUP BY c.id,c.title
    )
    SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY depth DESC)
                     FROM path), '[]'::jsonb) AS projects,
           (SELECT jsonb_build_object('id',a.id,'name',a.name) FROM path
            JOIN project_areas a ON path.area_id=a.id AND a.owner_key='local'
            ORDER BY depth LIMIT 1) AS area,
           COALESCE((SELECT jsonb_agg(to_jsonb(notes) ORDER BY source DESC,lower(title),id) FROM notes),
                    '[]'::jsonb) AS notes
    FROM work
  `;
  return context ?? null;
}
