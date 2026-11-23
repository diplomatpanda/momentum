import {
  previewRecurrenceMaterialization,
  previewRecurrenceOccurrenceAction,
} from "@/lib/db/recurrence";
import { isItemId, readJsonBody } from "@/lib/db/http";
import { recurrenceError } from "../../../../http";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string; key: string }> },
) {
  const { id, key } = await context.params;
  if (!isItemId(id))
    return Response.json({ error: "Recurrence not found." }, { status: 404 });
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
  const payload = await readJsonBody(request);
  if (
    !isItemId(id) ||
    !payload ||
    (payload.action !== "skip" && payload.action !== "reschedule")
  )
    return Response.json(
      { error: "Provide a valid recurrence action preview." },
      { status: 400 },
    );
  try {
    return Response.json(
      await previewRecurrenceOccurrenceAction({
        action: payload.action,
        recurrenceId: id,
        occurrenceKey: key,
        reason: payload.reason,
        effectiveScheduledOn: payload.effectiveScheduledOn,
        instanceVersion: payload.instanceVersion ?? null,
      }),
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return recurrenceError(error);
  }
}
