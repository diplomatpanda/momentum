import {
  normalizeMemoryTag,
  parseMemoryDate,
  retrieveMemories,
} from "../../../../lib/db/memory";
import { isItemId, libraryUnavailable } from "../../../../lib/db/http";
import { TagValidationError } from "../../../../lib/tags";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const q = params.get("q")?.trim() ?? "";
  const project = params.get("project")?.trim() ?? "";
  const quest = params.get("quest")?.trim() ?? "";
  const person = params.get("person")?.trim() ?? "";
  const from = params.get("from")?.trim() ?? "";
  const to = params.get("to")?.trim() ?? "";
  if (project && !isItemId(project))
    return Response.json(
      { error: "Project must be a valid ID." },
      { status: 400 },
    );
  if (quest && !isItemId(quest))
    return Response.json(
      { error: "Quest must be a valid ID." },
      { status: 400 },
    );
  if (person && !isItemId(person))
    return Response.json(
      { error: "Person must be a valid ID." },
      { status: 400 },
    );
  if ((from && !parseMemoryDate(from)) || (to && !parseMemoryDate(to)))
    return Response.json(
      { error: "Dates must use a valid YYYY-MM-DD value." },
      { status: 400 },
    );
  if (from && to && from > to)
    return Response.json(
      { error: "The from date must not be after the to date." },
      { status: 400 },
    );
  let tag: string | undefined;
  try {
    tag = normalizeMemoryTag(params.get("tag"));
  } catch (error) {
    if (error instanceof TagValidationError)
      return Response.json({ error: error.message }, { status: 400 });
    throw error;
  }
  try {
    return Response.json(
      {
        ...(await retrieveMemories({
          q,
          tag,
          project,
          quest,
          person,
          from,
          to,
        })),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return libraryUnavailable();
  }
}
