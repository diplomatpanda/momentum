import {
  lookupPeopleTargets,
  PEOPLE_TARGET_KINDS,
  type PeopleTargetKind,
} from "../../../../lib/db/people-targets";
import { isItemId } from "../../../../lib/db/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const rawKind = params.get("kind") ?? "library";
  if (!PEOPLE_TARGET_KINDS.includes(rawKind as PeopleTargetKind))
    return Response.json(
      { error: "Unsupported target kind." },
      { status: 400 },
    );

  const query = params.get("q")?.trim() ?? "";
  if (query.length > 200)
    return Response.json(
      { error: "Target search is too long." },
      { status: 400 },
    );

  const rawIds = params.get("ids")?.split(",").filter(Boolean) ?? [];
  if (rawIds.length > 30 || rawIds.some((id) => !isItemId(id)))
    return Response.json({ error: "Target IDs are invalid." }, { status: 400 });

  const rawLimit = params.get("limit");
  const limit = rawLimit ? Number(rawLimit) : 30;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50)
    return Response.json(
      { error: "Target limit is invalid." },
      { status: 400 },
    );

  try {
    const targets = await lookupPeopleTargets({
      kind: rawKind as PeopleTargetKind,
      notesOnly: params.get("notesOnly") === "1",
      query,
      ids: rawIds,
      limit,
    });
    return Response.json(
      { targets },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json(
      { error: "Canonical targets could not be loaded." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
