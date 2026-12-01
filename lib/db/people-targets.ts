import { getDb } from "./client";
import { isItemId } from "./http";

export const PEOPLE_TARGET_KINDS = ["library", "project", "quest"] as const;
export type PeopleTargetKind = (typeof PEOPLE_TARGET_KINDS)[number];

export type PeopleTarget = {
  id: string;
  kind: PeopleTargetKind;
  title: string;
  status: string;
  version: number;
  updatedAt: string;
  excerpt?: string;
  unavailableReason?: string;
};

function date(value: unknown) {
  return value instanceof Date ? value.toISOString() : String(value);
}

function mapRow(
  row: Record<string, unknown>,
  kind: PeopleTargetKind,
): PeopleTarget {
  const status = String(row.status ?? row.state ?? "active");
  return {
    id: String(row.id),
    kind,
    title: String(row.title ?? row.name ?? "Untitled"),
    status,
    version: Number(row.version ?? 1),
    updatedAt: date(row.updated_at),
    ...(row.excerpt ? { excerpt: String(row.excerpt) } : {}),
    ...(status === "archived" || row.archived_at
      ? { unavailableReason: "Archived" }
      : {}),
  };
}

export async function lookupPeopleTargets({
  kind,
  query = "",
  ids = [],
  limit = 30,
  notesOnly = false,
}: {
  kind: PeopleTargetKind;
  query?: string;
  ids?: string[];
  limit?: number;
  notesOnly?: boolean;
}): Promise<PeopleTarget[]> {
  const sql = getDb().sql;
  const needle = query.trim();
  const pattern = `%${needle}%`;
  const selectedIds = ids.filter(isItemId);
  const boundedLimit = Math.min(Math.max(Math.trunc(limit), 1), 50);

  if (kind === "library") {
    const rows = await sql`
      SELECT id, kind, title, status, version, updated_at,
        left(coalesce(nullif(trim(user_comment), ''), nullif(trim(body), ''), ''), 240) AS excerpt
      FROM content_items
      WHERE owner_key='local'
        AND (${!notesOnly} OR kind='Note')
        AND (
          ${selectedIds.length ? sql`id = ANY(${sql.array(selectedIds, 2950)}::uuid[])` : sql`false`}
          OR ${
            needle
              ? sql`(
            id::text ILIKE ${pattern}
            OR title ILIKE ${pattern}
            OR coalesce(original_url, '') ILIKE ${pattern}
          )`
              : selectedIds.length
                ? sql`false`
                : sql`true`
          }
        )
      ORDER BY CASE WHEN status='active' THEN 0 ELSE 1 END, updated_at DESC, id
      LIMIT ${boundedLimit}
    `;
    return rows.map((row) => mapRow(row, kind));
  }

  if (kind === "project") {
    const rows = await sql`
      SELECT id, name, state, version, updated_at
      FROM projects
      WHERE owner_key='local'
        AND (
          ${selectedIds.length ? sql`id = ANY(${sql.array(selectedIds, 2950)}::uuid[])` : sql`false`}
          OR ${
            needle
              ? sql`(
            id::text ILIKE ${pattern}
            OR name ILIKE ${pattern}
            OR description ILIKE ${pattern}
          )`
              : selectedIds.length
                ? sql`false`
                : sql`true`
          }
        )
      ORDER BY CASE WHEN state='archived' THEN 1 ELSE 0 END, updated_at DESC, id
      LIMIT ${boundedLimit}
    `;
    return rows.map((row) => mapRow(row, kind));
  }

  const rows = await sql`
    SELECT q.id, q.title, q.status, q.version, q.updated_at,
      q.archived_at, left(coalesce(nullif(trim(q.notes), ''), ''), 240) AS excerpt,
      p.state AS project_state
    FROM quests q
    LEFT JOIN projects p ON p.id=q.project_id AND p.owner_key=q.owner_key
    WHERE q.owner_key='local'
      AND (
        ${selectedIds.length ? sql`q.id = ANY(${sql.array(selectedIds, 2950)}::uuid[])` : sql`false`}
        OR ${
          needle
            ? sql`(
          q.id::text ILIKE ${pattern}
          OR q.title ILIKE ${pattern}
          OR q.notes ILIKE ${pattern}
        )`
            : selectedIds.length
              ? sql`false`
              : sql`true`
        }
      )
    ORDER BY CASE WHEN q.archived_at IS NOT NULL OR p.state='archived' THEN 1 ELSE 0 END,
      q.updated_at DESC, q.id
    LIMIT ${boundedLimit}
  `;
  return rows.map((row) =>
    mapRow(
      {
        ...row,
        status:
          row.archived_at || row.project_state === "archived"
            ? "archived"
            : row.status,
      },
      kind,
    ),
  );
}
