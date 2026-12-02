import { getDb } from "./client";

export type DiscoverReason = "linked" | "recent";
export type DiscoverItem = {
  id: string;
  version: number;
  title: string;
  kind: string;
  body: string;
  originalUrl: string | null;
  userComment: string | null;
  previewExcerpt: string | null;
  reason: DiscoverReason;
};

type SqlExecutor = ReturnType<typeof getDb>["sql"];

function mapDiscover(
  row: Record<string, unknown>,
  reason: DiscoverReason,
): DiscoverItem {
  return {
    id: String(row.id),
    version: Number(row.version),
    title: String(row.title),
    kind: String(row.kind),
    body: String(row.body),
    originalUrl: row.original_url ? String(row.original_url) : null,
    userComment: row.user_comment ? String(row.user_comment) : null,
    previewExcerpt: row.excerpt ? String(row.excerpt) : null,
    reason,
  };
}

async function selectDiscoverItem(
  tx: SqlExecutor,
  projectId: string | null,
  areaId: string | null = null,
  options: { excludeScratch?: boolean } = {},
) {
  const scratchFilter = options.excludeScratch
    ? tx`AND NOT EXISTS (
        SELECT 1 FROM unnest(c.tags) AS scratch_tag(tag)
        WHERE lower(trim(scratch_tag.tag)) = 'scratch'
      )`
    : tx``;
  const linked =
    projectId || areaId
      ? await tx`SELECT c.id, c.version, c.title, c.kind, c.body, c.original_url, c.user_comment, v.excerpt
      FROM content_items c LEFT JOIN library_item_previews v ON v.item_id=c.id
      WHERE c.owner_key='local' AND c.status = 'active'
        AND (EXISTS (
          SELECT 1 FROM project_library_items pl
          JOIN projects p ON p.id=pl.project_id AND p.owner_key='local'
          WHERE pl.item_id = c.id
            AND (${projectId}::uuid IS NOT NULL AND pl.project_id = ${projectId}
              OR ${areaId}::uuid IS NOT NULL AND EXISTS (
                SELECT 1 FROM projects scoped WHERE scoped.owner_key='local'
                  AND scoped.id=pl.project_id AND scoped.area_id=${areaId}
              ))
        )
          OR EXISTS (
            SELECT 1 FROM quest_library_items ql
            JOIN quests q ON q.id = ql.quest_id AND q.owner_key='local'
            JOIN projects p ON p.id=q.project_id AND p.owner_key='local'
            WHERE ql.item_id = c.id
              AND (${projectId}::uuid IS NOT NULL AND q.project_id = ${projectId}
                OR ${areaId}::uuid IS NOT NULL AND EXISTS (
                  SELECT 1 FROM projects scoped WHERE scoped.owner_key='local'
                    AND scoped.id=q.project_id AND scoped.area_id=${areaId}
                ))
          )
          OR EXISTS (
            SELECT 1 FROM quests q
            JOIN projects p ON p.id=q.project_id AND p.owner_key='local'
            WHERE q.owner_key='local' AND q.source_item_id = c.id
              AND (${projectId}::uuid IS NOT NULL AND q.project_id = ${projectId}
                OR ${areaId}::uuid IS NOT NULL AND EXISTS (
                  SELECT 1 FROM projects scoped WHERE scoped.owner_key='local'
                    AND scoped.id=q.project_id AND scoped.area_id=${areaId}
                ))
          ))
        AND NOT EXISTS (SELECT 1 FROM library_discover_decisions d WHERE d.item_id = c.id AND (d.decision = 'kept' OR (d.decision = 'skipped' AND d.skipped_until > now())))
        ${scratchFilter}
      ORDER BY c.captured_at DESC, c.id DESC LIMIT 1`
      : [];
  if (linked[0]) return mapDiscover(linked[0], "linked");
  const recent =
    await tx`SELECT c.id, c.version, c.title, c.kind, c.body, c.original_url, c.user_comment, v.excerpt
    FROM content_items c LEFT JOIN library_item_previews v ON v.item_id=c.id
    WHERE c.owner_key='local' AND c.status = 'active'
      AND NOT EXISTS (
        SELECT 1 FROM project_library_items pl
        JOIN projects p ON p.id=pl.project_id
        WHERE pl.item_id = c.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM quest_library_items ql
        JOIN quests q ON q.id=ql.quest_id
        WHERE ql.item_id = c.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM quests q
        WHERE q.source_item_id = c.id
      )
      AND NOT EXISTS (SELECT 1 FROM library_discover_decisions d WHERE d.item_id = c.id AND (d.decision = 'kept' OR (d.decision = 'skipped' AND d.skipped_until > now())))
      ${scratchFilter}
    ORDER BY c.captured_at DESC, c.id DESC LIMIT 1`;
  return recent[0] ? mapDiscover(recent[0], "recent") : null;
}

export async function decideDiscoverItem(
  itemId: string,
  decision: "kept" | "skipped",
  sql: SqlExecutor = getDb().sql,
) {
  const rows = await sql<
    { skipped_until: Date | null }[]
  >`INSERT INTO library_discover_decisions (item_id, decision, skipped_until, updated_at)
    SELECT id,${decision},CASE WHEN ${decision}='skipped' THEN now()+interval '7 days' END,now()
    FROM content_items WHERE id=${itemId} AND status='active'
    ON CONFLICT (item_id) DO UPDATE SET decision = EXCLUDED.decision,
      skipped_until=EXCLUDED.skipped_until,updated_at=now()
    WHERE library_discover_decisions.decision <> 'kept'
      AND (EXCLUDED.decision='kept' OR library_discover_decisions.skipped_until<=now())
    RETURNING skipped_until`;
  return rows[0]?.skipped_until
    ? new Date(String(rows[0].skipped_until)).toISOString()
    : null;
}

/** Remove only the still-active skip created for this exact item version. */
export async function undoDiscoverSkip(
  itemId: string,
  expectedVersion: number,
  sql: SqlExecutor = getDb().sql,
) {
  const rows = await sql`
    DELETE FROM library_discover_decisions d
    USING content_items c
    WHERE d.item_id = ${itemId}
      AND d.item_id = c.id
      AND c.owner_key = 'local'
      AND c.version = ${expectedVersion}
      AND d.decision = 'skipped'
      AND d.skipped_until > now()
    RETURNING d.item_id
  `;
  return rows.length > 0;
}

export { selectDiscoverItem };
