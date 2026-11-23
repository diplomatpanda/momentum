import { rescheduleRecurrenceOccurrence } from "@/lib/db/recurrence";
import { isItemId, readJsonBody, rejectCrossOriginWrite } from "@/lib/db/http";
import {
  isFingerprint,
  isPositiveVersion,
  recurrenceError,
} from "../../../../http";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string; key: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id, key } = await context.params;
  const payload = await readJsonBody(request);
  if (
    !isItemId(id) ||
    !payload ||
    !isItemId(payload.requestId) ||
    !isPositiveVersion(payload.recurrenceVersion) ||
    !isPositiveVersion(payload.occurrenceVersion) ||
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
