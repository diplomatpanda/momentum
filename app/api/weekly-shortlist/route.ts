import { createHash } from "node:crypto";
import {
  addWeeklyItem,
  getWeeklyShortlist,
  recordWeeklyReviewOutcome,
  removeWeeklyItem,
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
  parseCivilDate,
  resolveWeeklyRequest,
  type WeeklyItemRef,
} from "../../../lib/weekly-shortlist";

export const dynamic = "force-dynamic";

function isWeeklyItem(item: unknown): item is WeeklyItemRef {
  if (!item || typeof item !== "object") return false;
  const { kind, id } = item as Record<string, unknown>;
  return (
    (kind === "task" || kind === "quest" || kind === "review") && isItemId(id)
  );
}

function isWeekVersion(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function invalid(error: string) {
  return Response.json({ error }, { status: 400 });
}

function savedWeek(result: Awaited<ReturnType<typeof saveWeeklyShortlist>>) {
  const { conflict, ...snapshot } = result;
  return Response.json(
    conflict
      ? {
          error: "This week changed. Review the saved list before retrying.",
          ...snapshot,
        }
      : snapshot,
    { status: conflict ? 409 : 200 },
  );
}

async function staleWeek(weekStart: string) {
  return Response.json(
    {
      error: "A new week has started. Review the current list before retrying.",
      ...(await getWeeklyShortlist(weekStart)),
    },
    { status: 409 },
  );
}

export async function GET(request: Request) {
  const { weekStart } = resolveWeeklyRequest(request);
  if (!weekStart) return invalid("Provide a valid civil date as YYYY-MM-DD.");
  try {
    const snapshot = await getWeeklyShortlist(weekStart);
    const fingerprint = createHash("sha256")
      .update(JSON.stringify(snapshot))
      .digest("hex")
      .slice(0, 32);
    const etag = `W/\"${snapshot.week.weekStart}-${fingerprint}\"`;
    if (request.headers.get("if-none-match") === etag)
      return new Response(null, {
        status: 304,
        headers: { ETag: etag, "Cache-Control": "no-store" },
      });
    return Response.json(snapshot, {
      headers: { ETag: etag, "Cache-Control": "no-store" },
    });
  } catch {
    return workspaceUnavailable();
  }
}

export async function PUT(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { weekStart, current } = resolveWeeklyRequest(request);
  const payload = await readJsonBody(request, 8 * 1024 * 1024);
  if (payload instanceof Response) return payload;
  const rawItems = payload?.items;
  const questIds = payload?.questIds;
  const items =
    Array.isArray(rawItems) && rawItems.every(isWeeklyItem) ? rawItems : null;
  const validQuestIds =
    Array.isArray(questIds) &&
    questIds.every((id: unknown) => isItemId(id)) &&
    new Set(questIds).size === questIds.length;
  if (
    !weekStart ||
    !payload ||
    !isWeekVersion(payload.expectedVersion) ||
    (current && !parseCivilDate(payload.weekStart)) ||
    (!validQuestIds && !items)
  )
    return invalid("Provide a civil date, version, and unique weekly items.");

  try {
    if (current && payload.weekStart !== weekStart)
      return await staleWeek(weekStart);
    return savedWeek(
      await saveWeeklyShortlist({
        weekStart,
        current,
        expectedVersion: payload.expectedVersion,
        ...(items ? { items } : { questIds }),
      }),
    );
  } catch (error) {
    return mutationError(error, "workspace");
  }
}

/** Edit one membership or record a Review outcome. */
export async function POST(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { weekStart, current } = resolveWeeklyRequest(request);
  const payload = await readJsonBody(request, 8 * 1024 * 1024);
  if (payload instanceof Response) return payload;
  if (payload?.action === "outcome") {
    const { reviewItemId, requestId, position, reviewEnrollmentId, outcome } =
      payload;
    const outcomeWeek = parseCivilDate(payload.weekStart);
    if (
      !isItemId(reviewItemId) ||
      !isItemId(requestId) ||
      !outcomeWeek ||
      !Number.isInteger(position) ||
      position < 0 ||
      !isItemId(reviewEnrollmentId) ||
      !["complete", "defer", "skip", "requeue"].includes(outcome)
    )
      return invalid("Provide a review, outcome, and request ID.");

    try {
      if (current && weekStart && outcomeWeek !== weekStart)
        return await staleWeek(weekStart);
      const result = await recordWeeklyReviewOutcome({
        reviewItemId,
        weekStart: outcomeWeek,
        current,
        position,
        reviewEnrollmentId,
        requestId,
        outcome: outcome as "complete" | "defer" | "skip" | "requeue",
        reason:
          typeof payload.reason === "string"
            ? payload.reason.slice(0, 500)
            : null,
      });
      return Response.json({ outcome: result });
    } catch (error) {
      return mutationError(error, "workspace");
    }
  }
  if (
    !weekStart ||
    !payload ||
    (payload.action !== "add" && (payload.action !== "remove" || !current)) ||
    !isWeekVersion(payload.expectedVersion) ||
    (current && !parseCivilDate(payload.weekStart)) ||
    !isWeeklyItem(payload.item)
  )
    return invalid("Provide an item, civil date, and saved weekly version.");

  try {
    if (current && payload.weekStart !== weekStart)
      return await staleWeek(weekStart);
    const write =
      payload.action === "remove" ? removeWeeklyItem : addWeeklyItem;
    return savedWeek(
      await write({
        weekStart,
        current,
        expectedVersion: payload.expectedVersion,
        item: payload.item,
      }),
    );
  } catch (error) {
    return mutationError(error, "workspace");
  }
}
