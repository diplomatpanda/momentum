import { skipRecurrenceOccurrence } from "@/lib/db/recurrence";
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
    typeof payload.reason !== "string" ||
    !payload.reason.trim() ||
    payload.reason.length > 2000
  )
    return Response.json(
      { error: "Provide a reviewed skip request." },
      { status: 400 },
    );
  try {
    return Response.json(
      await skipRecurrenceOccurrence({
        requestId: payload.requestId,
        recurrenceId: id,
        recurrenceVersion: payload.recurrenceVersion,
        occurrenceKey: key,
        occurrenceVersion: payload.occurrenceVersion,
        previewFingerprint: payload.previewFingerprint,
        reason: payload.reason,
      }),
    );
  } catch (error) {
    return recurrenceError(error);
  }
}
