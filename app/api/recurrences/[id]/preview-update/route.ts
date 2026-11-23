import { previewRecurrenceSeriesUpdate } from "@/lib/db/recurrence-series";
import { isItemId, rejectCrossOriginWrite } from "@/lib/db/http";
import {
  isPositiveVersion,
  isRecord,
  isScheduleInput,
  oversizedRecurrenceBody,
  readRecurrenceBody,
  recurrenceError,
  recurrenceUnavailable,
} from "../../http";

export const dynamic = "force-dynamic";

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
    !isPositiveVersion(payload.recurrenceVersion) ||
    !isItemId(payload.templateId) ||
    !isPositiveVersion(payload.templateVersion) ||
    !isScheduleInput(payload.schedule) ||
    typeof payload.effectiveFrom !== "string" ||
    (payload.targetProjectId !== undefined &&
      payload.targetProjectId !== null &&
      !isItemId(payload.targetProjectId)) ||
    (payload.targetProjectVersion !== undefined &&
      payload.targetProjectVersion !== null &&
      !isPositiveVersion(payload.targetProjectVersion))
  )
    return Response.json(
      { error: "Provide a reviewed recurrence update." },
      { status: 400 },
    );
  const unavailable = await recurrenceUnavailable();
  if (unavailable) return unavailable;
  try {
    return Response.json(
      await previewRecurrenceSeriesUpdate({
        recurrenceId: id,
        recurrenceVersion: payload.recurrenceVersion,
        templateId: payload.templateId,
        templateVersion: payload.templateVersion,
        targetProjectId: payload.targetProjectId as string | null | undefined,
        targetProjectVersion: payload.targetProjectVersion as
          number | null | undefined,
        schedule: payload.schedule,
        effectiveFrom: payload.effectiveFrom,
      }),
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return recurrenceError(error);
  }
}
