import {
  previewRecurrenceMaterialization,
  previewRecurrenceOccurrenceAction,
} from "@/lib/db/recurrence";
import { isItemId } from "@/lib/db/http";
import {
  isOccurrenceKey,
  isRecord,
  oversizedRecurrenceBody,
  readRecurrenceBody,
  recurrenceError,
  recurrenceUnavailable,
} from "../../../../http";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string; key: string }> },
) {
  const { id, key } = await context.params;
  if (!isItemId(id) || !isOccurrenceKey(key))
    return Response.json({ error: "Recurrence not found." }, { status: 404 });
  const unavailable = await recurrenceUnavailable();
  if (unavailable) return unavailable;
  try {
    return Response.json(
      await previewRecurrenceMaterialization({
        recurrenceId: id,
        occurrenceKey: key,
      }),
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return recurrenceError(error);
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string; key: string }> },
) {
  const { id, key } = await context.params;
  const body = await readRecurrenceBody(request);
  if (body.tooLarge) return oversizedRecurrenceBody();
  const payload = body.payload;
  if (
    !isItemId(id) ||
    !isOccurrenceKey(key) ||
    !isRecord(payload) ||
    (payload.action !== "skip" && payload.action !== "reschedule")
  )
    return Response.json(
      { error: "Provide a valid recurrence action preview." },
      { status: 400 },
    );
  const unavailable = await recurrenceUnavailable();
  if (unavailable) return unavailable;
  try {
    return Response.json(
      await previewRecurrenceOccurrenceAction({
        action: payload.action,
        recurrenceId: id,
        occurrenceKey: key,
        reason: payload.reason as string | undefined,
        effectiveScheduledOn: payload.effectiveScheduledOn as
          string | undefined,
        instanceVersion: payload.instanceVersion as number | null | undefined,
      }),
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return recurrenceError(error);
  }
}
