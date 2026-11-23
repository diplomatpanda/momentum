import {
  createRecurrence,
  listRecurrences,
  type RecurrenceMode,
} from "@/lib/db/recurrence";
import { isItemId, readJsonBody, rejectCrossOriginWrite } from "@/lib/db/http";
import { recurrenceError, isFingerprint } from "./http";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(
      { recurrences: await listRecurrences() },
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
  const payload = await readJsonBody(request);
  if (
    !payload ||
    !isItemId(payload.requestId) ||
    (payload.mode !== "project" && payload.mode !== "quest") ||
    !isItemId(payload.templateId) ||
    !Number.isSafeInteger(payload.templateVersion) ||
    payload.templateVersion < 1 ||
    !payload.schedule ||
    typeof payload.schedule !== "object" ||
    !isFingerprint(payload.previewFingerprint) ||
    (payload.targetProjectId !== undefined &&
      payload.targetProjectId !== null &&
      !isItemId(payload.targetProjectId)) ||
    (payload.targetProjectVersion !== undefined &&
      payload.targetProjectVersion !== null &&
      (!Number.isSafeInteger(payload.targetProjectVersion) ||
        payload.targetProjectVersion < 1))
  )
    return Response.json(
      { error: "Provide a reviewed recurrence create request." },
      { status: 400 },
    );
  try {
    const result = await createRecurrence({
      requestId: payload.requestId,
      mode: payload.mode as RecurrenceMode,
      templateId: payload.templateId,
      templateVersion: payload.templateVersion,
      targetProjectId: payload.targetProjectId ?? null,
      targetProjectVersion: payload.targetProjectVersion ?? null,
      schedule: payload.schedule,
      previewFingerprint: payload.previewFingerprint,
    });
    return Response.json(result, { status: result.replayed ? 200 : 201 });
  } catch (error) {
    return recurrenceError(error);
  }
}
