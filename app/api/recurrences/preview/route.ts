import { previewRecurrence } from "@/lib/db/recurrence";
import { isItemId, readJsonBody } from "@/lib/db/http";
import { recurrenceError } from "../http";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const payload = await readJsonBody(request);
  if (
    !payload ||
    (payload.mode !== "project" && payload.mode !== "quest") ||
    !isItemId(payload.templateId) ||
    !Number.isSafeInteger(payload.templateVersion) ||
    payload.templateVersion < 1 ||
    typeof payload.evaluationDate !== "string" ||
    !payload.schedule ||
    typeof payload.schedule !== "object" ||
    (payload.targetProjectId !== undefined &&
      payload.targetProjectId !== null &&
      !isItemId(payload.targetProjectId))
  )
    return Response.json(
      { error: "Provide a valid recurrence preview." },
      { status: 400 },
    );
  try {
    return Response.json(
      await previewRecurrence({
        mode: payload.mode,
        templateId: payload.templateId,
        templateVersion: payload.templateVersion,
        targetProjectId: payload.targetProjectId ?? null,
        targetProjectVersion: payload.targetProjectVersion ?? null,
        schedule: payload.schedule,
        evaluationDate: payload.evaluationDate,
        recurrenceId: payload.recurrenceId,
        count: payload.count,
        horizonDays: payload.horizonDays,
      }),
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return recurrenceError(error);
  }
}
