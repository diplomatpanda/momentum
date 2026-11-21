import { searchContentItems } from "./db/library";
import { projects, quests } from "./fixtures";

export type SearchType = "all" | "note" | "link" | "project" | "quest";

export type LibrarySearchResult = {
  id: string;
  title: string;
  kind: "Note" | "Link";
  status: "active" | "archived";
  tags: string[];
  updatedAt: string;
  source?: string;
};

export type UnifiedSearchResponse = {
  library: LibrarySearchResult[];
  projects: SearchSampleResult[];
  quests: SearchSampleResult[];
  libraryUnavailable: boolean;
  limited: boolean;
};

export type SearchSampleResult = {
  id: string;
  title: string;
  kind: "project" | "quest";
  status: string;
  source: "Demo fixture";
  sample: true;
};

function sampleRank(title: string, query: string) {
  const value = title.toLocaleLowerCase();
  const needle = query.toLocaleLowerCase();
  if (value === needle) return 0;
  if (value.includes(needle)) return 1;
  return 2;
}

export function searchSampleContent(options: {
  query: string;
  type: SearchType;
  limit?: number;
}): { projects: SearchSampleResult[]; quests: SearchSampleResult[] } {
  const query = options.query.trim();
  if (!query) return { projects: [], quests: [] };
  const limit = options.limit ?? 10;
  const needle = query.toLocaleLowerCase();
  const projectResults = projects
    .filter(
      (project) =>
        project.name.toLocaleLowerCase().includes(needle) ||
        project.description.toLocaleLowerCase().includes(needle) ||
        project.status.toLocaleLowerCase().includes(needle),
    )
    .sort(
      (a, b) =>
        sampleRank(a.name, query) - sampleRank(b.name, query) ||
        a.id.localeCompare(b.id),
    )
    .slice(0, limit)
    .map((project) => ({
      id: project.id,
      title: project.name,
      kind: "project" as const,
      status: project.status,
      source: "Demo fixture" as const,
      sample: true as const,
    }));
  const questResults = quests
    .filter(
      (quest) =>
        quest.title.toLocaleLowerCase().includes(needle) ||
        quest.description.toLocaleLowerCase().includes(needle) ||
        quest.project.toLocaleLowerCase().includes(needle) ||
        quest.status.toLocaleLowerCase().includes(needle),
    )
    .sort(
      (a, b) =>
        sampleRank(a.title, query) - sampleRank(b.title, query) ||
        a.id.localeCompare(b.id),
    )
    .slice(0, limit)
    .map((quest) => ({
      id: quest.id,
      title: quest.title,
      kind: "quest" as const,
      status: quest.status,
      source: "Demo fixture" as const,
      sample: true as const,
    }));
  return {
    projects:
      options.type === "all" || options.type === "project"
        ? projectResults
        : [],
    quests:
      options.type === "all" || options.type === "quest" ? questResults : [],
  };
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
    kind: item.kind as "Note" | "Link",
    status: item.status as "active" | "archived",
    tags: item.tags,
    updatedAt: item.updatedAt.toISOString(),
    ...(item.originalUrl ? { source: item.originalUrl } : {}),
  }));
  return { library: selected, limited: rows.length > selected.length };
}
