import { searchContentItems } from "./db/library";
import { getDb } from "./db/client";
import type { LibraryContentKind } from "./library-kinds";
import type { LibraryNoteSubtype } from "./library-note";
import { searchExcerpt } from "./search-excerpt";

export type SearchType =
  "all" | Lowercase<LibraryContentKind> | "project" | "quest" | "task";

export type LibrarySearchResult = {
  id: string;
  title: string;
  kind: LibraryContentKind;
  noteSubtype?: LibraryNoteSubtype;
  status: "active" | "archived";
  tags: string[];
  updatedAt: string;
  source?: string;
  searchSnippet?: string;
};

export type UnifiedSearchResponse = {
  library: LibrarySearchResult[];
  projects: WorkspaceSearchResult[];
  quests: WorkspaceSearchResult[];
  tasks: WorkspaceSearchResult[];
  libraryUnavailable: boolean;
  workspaceUnavailable: boolean;
  limited: boolean;
};

export type WorkspaceSearchResult = {
  id: string;
  title: string;
  status: string;
  searchSnippet?: string;
  parentPath?: string;
};

export async function searchWorkspace({
  query,
  type,
  includeArchived,
  projectId,
}: {
  query: string;
  type: SearchType;
  includeArchived: boolean;
  projectId?: string;
}): Promise<Pick<UnifiedSearchResponse, "projects" | "quests" | "tasks">> {
  const { sql } = getDb();
  const term = query.toLowerCase();
  const [projects, tasks, quests] = await Promise.all([
    type !== "all" && type !== "project"
      ? []
      : sql<WorkspaceSearchResult[]>`
      SELECT p.id, p.name AS title, p.state AS status,
        concat_ws(' / ', a.name, parent.name) AS "parentPath",
        CASE WHEN strpos(lower(p.description), ${term}) > 0
          THEN substr(p.description, GREATEST(strpos(lower(p.description), ${term}) - 40, 1), 128)
        END AS "searchSnippet"
      FROM projects p
      LEFT JOIN project_areas a ON a.owner_key=p.owner_key AND a.id=p.area_id
      LEFT JOIN projects parent ON parent.owner_key=p.owner_key AND parent.id=p.parent_project_id
      WHERE p.owner_key = 'local' AND (${includeArchived} OR p.state != 'archived')
        AND (${projectId ?? null}::uuid IS NULL OR p.id=${projectId ?? null}::uuid)
        AND (strpos(lower(p.name), ${term}) > 0 OR strpos(lower(p.description), ${term}) > 0)
      ORDER BY CASE WHEN lower(p.name) = ${term} THEN 0
                    WHEN strpos(lower(p.name), ${term}) > 0 THEN 1 ELSE 2 END, p.id
      LIMIT 10
    `,
    type !== "all" && type !== "task"
      ? []
      : sql<WorkspaceSearchResult[]>`
      SELECT q.id, q.title, CASE
        WHEN q.archived_at IS NOT NULL OR p.state = 'archived' THEN 'archived'
        ELSE q.status END AS status,
        CASE WHEN strpos(lower(q.notes), ${term}) > 0
          THEN substr(q.notes, GREATEST(strpos(lower(q.notes), ${term}) - 40, 1), 128)
          WHEN strpos(lower(p.name), ${term}) > 0 THEN left(p.name, 128)
        END AS "searchSnippet",
        concat_ws(' / ', p.name, g.title) AS "parentPath"
      FROM quests q LEFT JOIN projects p ON p.owner_key = q.owner_key AND p.id = q.project_id
        LEFT JOIN quest_groups g ON g.owner_key=q.owner_key AND g.id=q.quest_group_id
      WHERE q.owner_key = 'local'
        AND (${includeArchived} OR (q.archived_at IS NULL AND p.state IS DISTINCT FROM 'archived'))
        AND (strpos(lower(q.title), ${term}) > 0 OR strpos(lower(q.notes), ${term}) > 0
             OR strpos(lower(p.name), ${term}) > 0)
        AND (${projectId ?? null}::uuid IS NULL OR q.project_id=${projectId ?? null}::uuid OR g.project_id=${projectId ?? null}::uuid)
      ORDER BY CASE WHEN lower(q.title) = ${term} THEN 0
                    WHEN strpos(lower(q.title), ${term}) > 0 THEN 1 ELSE 2 END, q.id
      LIMIT 10
    `,
    type !== "all" && type !== "quest"
      ? []
      : sql<WorkspaceSearchResult[]>`
      SELECT g.id, g.title, CASE
        WHEN p.state = 'archived' THEN 'archived'
        WHEN count(t.id) FILTER (WHERE t.archived_at IS NULL) > 0
          AND bool_and(t.status = 'done') FILTER (WHERE t.archived_at IS NULL) THEN 'done'
        ELSE 'open' END AS status,
        CASE WHEN strpos(lower(g.notes), ${term}) > 0
          THEN substr(g.notes, GREATEST(strpos(lower(g.notes), ${term}) - 40, 1), 128)
          WHEN strpos(lower(p.name), ${term}) > 0 THEN left(p.name, 128)
        END AS "searchSnippet",
        p.name AS "parentPath"
      FROM quest_groups g
      LEFT JOIN projects p ON p.owner_key = g.owner_key AND p.id = g.project_id
      LEFT JOIN quests t ON t.owner_key = g.owner_key AND t.quest_group_id = g.id
      WHERE g.owner_key = 'local' AND (${includeArchived} OR p.state IS DISTINCT FROM 'archived')
        AND (strpos(lower(g.title), ${term}) > 0 OR strpos(lower(g.notes), ${term}) > 0
             OR strpos(lower(p.name), ${term}) > 0)
        AND (${projectId ?? null}::uuid IS NULL OR g.project_id=${projectId ?? null}::uuid)
      GROUP BY g.id, p.id
      ORDER BY CASE WHEN lower(g.title) = ${term} THEN 0
                    WHEN strpos(lower(g.title), ${term}) > 0 THEN 1 ELSE 2 END, g.id
      LIMIT 10
    `,
  ]);
  return { projects, tasks, quests };
}

export async function searchLibrary(options: {
  query?: string;
  type?: SearchType;
  tag?: string;
  includeArchived?: boolean;
  limit?: number;
}): Promise<Pick<UnifiedSearchResponse, "library" | "limited">> {
  const query = options.query?.trim() ?? "";
  const status = options.includeArchived ? "all" : "active";
  const kind =
    options.type === "note"
      ? "Note"
      : options.type === "link"
        ? "Link"
        : options.type === "review"
          ? "Review"
          : undefined;
  const limit = options.limit ?? 10;
  const rows = await searchContentItems({
    query,
    statusFilter: status,
    kind,
    tag: options.tag,
    limit: limit + 1,
  });
  const selected = rows.slice(0, limit).map((item) => ({
    id: item.id,
    title: item.title,
    kind: item.kind as LibraryContentKind,
    noteSubtype: item.noteSubtype,
    status: item.status as "active" | "archived",
    tags: item.tags,
    updatedAt: item.updatedAt.toISOString(),
    ...(item.originalUrl ? { source: item.originalUrl } : {}),
    searchSnippet:
      searchExcerpt(item.body, query) ?? searchExcerpt(item.userComment, query),
  }));
  return { library: selected, limited: rows.length > selected.length };
}
