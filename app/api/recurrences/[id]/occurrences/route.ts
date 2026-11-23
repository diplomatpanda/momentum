import {
  getRecurrenceHistory,
  materializeRecurrenceOccurrence,
} from "@/lib/db/recurrence";
import { isItemId, readJsonBody, rejectCrossOriginWrite } from "@/lib/db/http";
import { isFingerprint, isPositiveVersion, recurrenceError } from "../../http";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!isItemId(id))
    return Response.json({ error: "Recurrence not found." }, { status: 404 });
  try {
    const history = await getRecurrenceHistory(id);
    return Response.json(
      {
        recurrence: history.recurrence,
        occurrences: history.occurrences,
        events: history.events,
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
  const payload = await readJsonBody(request);
  if (
    !isItemId(id) ||
    !payload ||
    !isItemId(payload.requestId) ||
    typeof payload.occurrenceKey !== "string" ||
    !isPositiveVersion(payload.recurrenceVersion) ||
    !isPositiveVersion(payload.occurrenceVersion) ||
    !isFingerprint(payload.previewFingerprint)
  )
    return Response.json(
      { error: "Provide a reviewed materialization request." },
      { status: 400 },
    );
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
