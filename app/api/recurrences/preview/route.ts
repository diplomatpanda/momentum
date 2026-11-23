import { previewRecurrence } from "@/lib/db/recurrence";
import { isItemId } from "@/lib/db/http";
import {
  isRecord,
  isScheduleInput,
  isPositiveVersion,
  oversizedRecurrenceBody,
  readRecurrenceBody,
  recurrenceError,
  recurrenceUnavailable,
} from "../http";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const body = await readRecurrenceBody(request);
  if (body.tooLarge) return oversizedRecurrenceBody();
  const payload = body.payload;
  if (
    !isRecord(payload) ||
    (payload.mode !== "project" && payload.mode !== "quest") ||
    !isItemId(payload.templateId) ||
    !isPositiveVersion(payload.templateVersion) ||
    typeof payload.evaluationDate !== "string" ||
    !isScheduleInput(payload.schedule) ||
    (payload.targetProjectId !== undefined &&
      payload.targetProjectId !== null &&
      !isItemId(payload.targetProjectId))
  )
    return Response.json(
      { error: "Provide a valid recurrence preview." },
      { status: 400 },
    );
  const unavailable = await recurrenceUnavailable();
  if (unavailable) return unavailable;
  try {
    return Response.json(
      await previewRecurrence({
        mode: payload.mode,
        templateId: payload.templateId,
        templateVersion: payload.templateVersion,
        targetProjectId: payload.targetProjectId as string | null | undefined,
        targetProjectVersion: payload.targetProjectVersion as
          number | null | undefined,
        schedule: payload.schedule,
        evaluationDate: payload.evaluationDate,
        recurrenceId: payload.recurrenceId as string | undefined,
        count: payload.count as number | undefined,
        horizonDays: payload.horizonDays as number | undefined,
      }),
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return recurrenceError(error);
  }
}
