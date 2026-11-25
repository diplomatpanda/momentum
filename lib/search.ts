import { searchContentItems } from "./db/library";
import { getDb } from "./db/client";
import type { LibraryContentKind } from "./library-kinds";

export type SearchType =
  "all" | Lowercase<LibraryContentKind> | "project" | "quest";

export type LibrarySearchResult = {
  id: string;
  title: string;
  kind: LibraryContentKind;
  status: "active" | "archived";
  tags: string[];
  updatedAt: string;
  source?: string;
};

export type UnifiedSearchResponse = {
  library: LibrarySearchResult[];
  projects: WorkspaceSearchResult[];
  quests: WorkspaceSearchResult[];
  libraryUnavailable: boolean;
  workspaceUnavailable: boolean;
  limited: boolean;
};

export type WorkspaceSearchResult = {
  id: string;
  title: string;
  status: string;
};

export async function searchWorkspace({
  query,
  type,
  includeArchived,
}: {
  query: string;
  type: SearchType;
  includeArchived: boolean;
}): Promise<Pick<UnifiedSearchResponse, "projects" | "quests">> {
  const { sql } = getDb();
  const term = query.toLowerCase();
  const [projects, quests] = await Promise.all([
    type === "quest"
      ? []
      : sql<WorkspaceSearchResult[]>`
      SELECT id, name AS title, state AS status
      FROM projects
      WHERE (${includeArchived} OR state != 'archived')
        AND (strpos(lower(name), ${term}) > 0 OR strpos(lower(description), ${term}) > 0)
      ORDER BY CASE WHEN lower(name) = ${term} THEN 0
                    WHEN strpos(lower(name), ${term}) > 0 THEN 1 ELSE 2 END, id
      LIMIT 10
    `,
    type === "project"
      ? []
      : sql<WorkspaceSearchResult[]>`
      SELECT q.id, q.title, CASE WHEN p.state = 'archived' THEN 'archived' ELSE q.status END AS status
      FROM quests q LEFT JOIN projects p ON p.id = q.project_id
      WHERE (${includeArchived} OR p.state IS DISTINCT FROM 'archived')
        AND (strpos(lower(q.title), ${term}) > 0 OR strpos(lower(q.notes), ${term}) > 0
             OR strpos(lower(p.name), ${term}) > 0)
      ORDER BY CASE WHEN lower(q.title) = ${term} THEN 0
                    WHEN strpos(lower(q.title), ${term}) > 0 THEN 1 ELSE 2 END, q.id
      LIMIT 10
    `,
  ]);
  return { projects, quests };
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
    status: item.status as "active" | "archived",
    tags: item.tags,
    updatedAt: item.updatedAt.toISOString(),
    ...(item.originalUrl ? { source: item.originalUrl } : {}),
  }));
  return { library: selected, limited: rows.length > selected.length };
}
