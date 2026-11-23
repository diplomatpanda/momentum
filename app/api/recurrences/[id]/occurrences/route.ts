import {
  getRecurrenceHistory,
  materializeRecurrenceOccurrence,
} from "@/lib/db/recurrence";
import { isItemId, rejectCrossOriginWrite } from "@/lib/db/http";
import {
  isFingerprint,
  isOccurrenceKey,
  isOccurrenceVersion,
  isPositiveVersion,
  isRecord,
  oversizedRecurrenceBody,
  parsePageLimit,
  readRecurrenceBody,
  recurrenceError,
  recurrenceUnavailable,
} from "../../http";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!isItemId(id))
    return Response.json({ error: "Recurrence not found." }, { status: 404 });
  const unavailable = await recurrenceUnavailable();
  if (unavailable) return unavailable;
  try {
    const url = new URL(_request.url);
    const history = await getRecurrenceHistory(id, {
      limit: parsePageLimit(url.searchParams.get("limit")),
      cursor: url.searchParams.get("cursor"),
    });
    return Response.json(
      {
        recurrence: history.recurrence,
        occurrences: history.occurrences,
        events: history.events,
        continuation: history.continuation,
      },
      {
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch (error) {
    return recurrenceError(error);
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id } = await context.params;
  const body = await readRecurrenceBody(request);
  if (body.tooLarge) return oversizedRecurrenceBody();
  const payload = body.payload;
  if (
    !isItemId(id) ||
    !isRecord(payload) ||
    !isItemId(payload.requestId) ||
    !isOccurrenceKey(payload.occurrenceKey) ||
    !isPositiveVersion(payload.recurrenceVersion) ||
    !isOccurrenceVersion(payload.occurrenceVersion) ||
    !isFingerprint(payload.previewFingerprint)
  )
    return Response.json(
      { error: "Provide a reviewed materialization request." },
      { status: 400 },
    );
  const unavailable = await recurrenceUnavailable();
  if (unavailable) return unavailable;
  try {
    const result = await materializeRecurrenceOccurrence({
      requestId: payload.requestId,
      recurrenceId: id,
      recurrenceVersion: payload.recurrenceVersion,
      occurrenceKey: payload.occurrenceKey,
      occurrenceVersion: payload.occurrenceVersion,
      previewFingerprint: payload.previewFingerprint,
    });
    return Response.json(result, { status: result.replayed ? 200 : 201 });
  } catch (error) {
    return recurrenceError(error);
  }
}
