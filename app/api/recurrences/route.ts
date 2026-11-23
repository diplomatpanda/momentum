import {
  createRecurrence,
  listRecurrences,
  type RecurrenceMode,
} from "@/lib/db/recurrence";
import { isItemId, rejectCrossOriginWrite } from "@/lib/db/http";
import {
  isFingerprint,
  isPositiveVersion,
  isRecord,
  isScheduleInput,
  oversizedRecurrenceBody,
  parsePageLimit,
  readRecurrenceBody,
  recurrenceError,
  recurrenceUnavailable,
} from "./http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const unavailable = await recurrenceUnavailable();
  if (unavailable) return unavailable;
  try {
    const url = new URL(request.url);
    const result = await listRecurrences({
      limit: parsePageLimit(url.searchParams.get("limit")),
      cursor: url.searchParams.get("cursor"),
    });
    return Response.json(
      {
        recurrences: result.items,
        continuation: { nextCursor: result.nextCursor },
      },
      {
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch (error) {
    return recurrenceError(error);
  }
}

export async function POST(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const body = await readRecurrenceBody(request);
  if (body.tooLarge) return oversizedRecurrenceBody();
  const payload = body.payload;
  if (
    !isRecord(payload) ||
    !isItemId(payload.requestId) ||
    (payload.mode !== "project" && payload.mode !== "quest") ||
    !isItemId(payload.templateId) ||
    !isPositiveVersion(payload.templateVersion) ||
    !isScheduleInput(payload.schedule) ||
    !isFingerprint(payload.previewFingerprint) ||
    (payload.targetProjectId !== undefined &&
      payload.targetProjectId !== null &&
      !isItemId(payload.targetProjectId)) ||
    (payload.targetProjectVersion !== undefined &&
      payload.targetProjectVersion !== null &&
      !isPositiveVersion(payload.targetProjectVersion))
  )
    return Response.json(
      { error: "Provide a reviewed recurrence create request." },
      { status: 400 },
    );
  const unavailable = await recurrenceUnavailable();
  if (unavailable) return unavailable;
  try {
    const result = await createRecurrence({
      requestId: payload.requestId,
      mode: payload.mode as RecurrenceMode,
      templateId: payload.templateId,
      templateVersion: payload.templateVersion,
      targetProjectId: payload.targetProjectId as string | null | undefined,
      targetProjectVersion: payload.targetProjectVersion as
        number | null | undefined,
      schedule: payload.schedule,
      previewFingerprint: payload.previewFingerprint,
    });
    return Response.json(result, { status: result.replayed ? 200 : 201 });
  } catch (error) {
    return recurrenceError(error);
  }
}
