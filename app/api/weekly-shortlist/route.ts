import {
  getWeeklyShortlist,
  saveWeeklyShortlist,
} from "../../../lib/db/weekly-shortlist";
import {
  isItemId,
  mutationError,
  readJsonBody,
  rejectCrossOriginWrite,
  workspaceUnavailable,
} from "../../../lib/db/http";
import {
  mondayForCivilDate,
  parseCivilDate,
} from "../../../lib/weekly-shortlist";

export const dynamic = "force-dynamic";

function weekFromRequest(request: Request) {
  const date = parseCivilDate(new URL(request.url).searchParams.get("date"));
  return date ? mondayForCivilDate(date) : null;
}

export async function GET(request: Request) {
  const weekStart = weekFromRequest(request);
  if (!weekStart)
    return Response.json(
      { error: "Provide a valid civil date as YYYY-MM-DD." },
      { status: 400 },
    );
  try {
    const week = await getWeeklyShortlist(weekStart);
    return Response.json(week, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return workspaceUnavailable();
  }
}

export async function PUT(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const weekStart = weekFromRequest(request);
  const payload = await readJsonBody(request);
  const questIds = payload?.questIds;
  const rawItems = payload?.items;
  const items =
    Array.isArray(rawItems) &&
    rawItems.length <= 25 &&
    rawItems.every(
      (item: unknown) =>
        item &&
        typeof item === "object" &&
        ((item as Record<string, unknown>).kind === "task" ||
          (item as Record<string, unknown>).kind === "quest") &&
        isItemId((item as Record<string, unknown>).id),
    )
      ? (rawItems as { kind: "task" | "quest"; id: string }[])
      : null;
  const validQuestIds =
    Array.isArray(questIds) &&
    questIds.length <= 25 &&
    questIds.every((id: unknown) => isItemId(id)) &&
    new Set(questIds).size === questIds.length;
  if (
    !weekStart ||
    !payload ||
    !Number.isInteger(payload.expectedVersion) ||
    payload.expectedVersion < 0 ||
    (!validQuestIds && !items)
  )
    return Response.json(
      {
        error:
          "Provide a civil date, version, and up to 25 unique weekly items.",
      },
      { status: 400 },
    );
  try {
    const result = await saveWeeklyShortlist({
      weekStart,
      expectedVersion: payload.expectedVersion,
      ...(items ? { items } : { questIds }),
    });
    return result.conflict
      ? Response.json(
          {
            error: "This week changed. Review the saved list before retrying.",
            week: result.week,
            suggestions: result.suggestions,
          },
          { status: 409 },
        )
      : Response.json({ week: result.week, suggestions: result.suggestions });
  } catch (error) {
    return mutationError(error, "workspace");
  }
}
