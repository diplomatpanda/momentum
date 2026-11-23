import { rescheduleRecurrenceOccurrence } from "@/lib/db/recurrence";
import { isItemId, rejectCrossOriginWrite } from "@/lib/db/http";
import {
  isFingerprint,
  isOccurrenceKey,
  isOccurrenceVersion,
  isPositiveVersion,
  isRecord,
  oversizedRecurrenceBody,
  readRecurrenceBody,
  recurrenceError,
  recurrenceUnavailable,
} from "../../../../http";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string; key: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id, key } = await context.params;
  const body = await readRecurrenceBody(request);
  if (body.tooLarge) return oversizedRecurrenceBody();
  const payload = body.payload;
  if (
    !isItemId(id) ||
    !isOccurrenceKey(key) ||
    !isRecord(payload) ||
    !isItemId(payload.requestId) ||
    !isPositiveVersion(payload.recurrenceVersion) ||
    !isOccurrenceVersion(payload.occurrenceVersion) ||
    !isFingerprint(payload.previewFingerprint) ||
    typeof payload.effectiveScheduledOn !== "string" ||
    (payload.instanceVersion !== undefined &&
      payload.instanceVersion !== null &&
      !isPositiveVersion(payload.instanceVersion))
  )
    return Response.json(
      { error: "Provide a reviewed reschedule request." },
      { status: 400 },
    );
  const unavailable = await recurrenceUnavailable();
  if (unavailable) return unavailable;
  try {
    return Response.json(
      await rescheduleRecurrenceOccurrence({
        requestId: payload.requestId,
        recurrenceId: id,
        recurrenceVersion: payload.recurrenceVersion,
        occurrenceKey: key,
        occurrenceVersion: payload.occurrenceVersion,
        previewFingerprint: payload.previewFingerprint,
        effectiveScheduledOn: payload.effectiveScheduledOn,
        instanceVersion: payload.instanceVersion ?? null,
      }),
    );
  } catch (error) {
    return recurrenceError(error);
  }
}
