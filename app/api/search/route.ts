import {
  searchLibrary,
  searchSampleContent,
  type SearchType,
} from "../../../lib/search";
import { normalizeTags, TagValidationError } from "../../../lib/tags";

export const dynamic = "force-dynamic";

const types = new Set<SearchType>(["all", "note", "link", "project", "quest"]);

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const query = params.get("q") ?? "";
  const type = (params.get("type") ?? "all").toLowerCase() as SearchType;
  if (!types.has(type))
    return Response.json(
      { error: "Type must be all, note, link, project, or quest." },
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
  const samples = tag
    ? { projects: [], quests: [] }
    : searchSampleContent({ query, type });
  if (!query.trim() && !tag) {
    return Response.json(
      {
        library: [],
        ...samples,
        libraryUnavailable: false,
        limited: false,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  }
  try {
    const result =
      type === "project" || type === "quest"
        ? { library: [], limited: false }
        : await searchLibrary({
            query,
            type,
            tag,
            includeArchived,
          });
    return Response.json(
      {
        ...result,
        ...samples,
        libraryUnavailable: false,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json(
      {
        library: [],
        ...samples,
        libraryUnavailable: true,
        limited: false,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  }
}
