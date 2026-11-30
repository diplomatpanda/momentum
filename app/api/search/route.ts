import {
  searchLibrary,
  searchWorkspace,
  type SearchType,
} from "../../../lib/search";
import { normalizeTags, TagValidationError } from "../../../lib/tags";
import { withServerTiming } from "../../../lib/server-timing";
import { isItemId } from "../../../lib/db/http";

export const dynamic = "force-dynamic";

const types = new Set<SearchType>([
  "all",
  "note",
  "link",
  "review",
  "project",
  "quest",
  "task",
]);

export async function GET(request: Request) {
  return withServerTiming("search", () => search(request));
}

async function search(request: Request) {
  const params = new URL(request.url).searchParams;
  const query = (params.get("q") ?? "").trim();
  const type = (params.get("type") ?? "all").toLowerCase() as SearchType;
  if (!types.has(type))
    return Response.json(
      { error: "Choose all, note, link, review, project, task, or quest." },
      { status: 400 },
    );
  let tag: string | undefined;
  if (params.has("tag")) {
    try {
      tag = normalizeTags([params.get("tag")])[0];
    } catch (error) {
      if (error instanceof TagValidationError)
        return Response.json({ error: error.message }, { status: 400 });
      throw error;
    }
    if (!tag)
      return Response.json(
        { error: "Tag must not be empty." },
        { status: 400 },
      );
  }
  const includeArchived = params.get("includeArchived") === "true";
  const projectId = params.get("projectId") ?? undefined;
  if (projectId && !isItemId(projectId))
    return Response.json(
      { error: "Project scope is invalid." },
      { status: 400 },
    );
  const workspaceType =
    type === "project" || type === "quest" || type === "task";
  const [library, workspace] = await Promise.allSettled([
    !workspaceType && (query || tag || type === "review")
      ? searchLibrary({ query, type, tag, includeArchived })
      : { library: [], limited: false },
    (workspaceType || type === "all") && query && !tag
      ? searchWorkspace({ query, type, includeArchived, projectId })
      : { projects: [], quests: [], tasks: [] },
  ]);
  return Response.json(
    {
      ...(library.status === "fulfilled"
        ? library.value
        : { library: [], limited: false }),
      ...(workspace.status === "fulfilled"
        ? workspace.value
        : { projects: [], quests: [], tasks: [] }),
      libraryUnavailable: library.status === "rejected",
      workspaceUnavailable: workspace.status === "rejected",
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
