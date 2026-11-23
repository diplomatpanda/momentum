import { getRecurrenceHistory } from "@/lib/db/recurrence";
import { isItemId } from "@/lib/db/http";
import { recurrenceError } from "../http";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!isItemId(id))
    return Response.json({ error: "Recurrence not found." }, { status: 404 });
  try {
    return Response.json(await getRecurrenceHistory(id), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return recurrenceError(error);
  }
}
