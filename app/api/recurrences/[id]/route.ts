import { getRecurrenceHistory } from "@/lib/db/recurrence";
import { isItemId } from "@/lib/db/http";
import {
  parsePageLimit,
  recurrenceError,
  recurrenceUnavailable,
} from "../http";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!isItemId(id))
    return Response.json({ error: "Recurrence not found." }, { status: 404 });
  const unavailable = await recurrenceUnavailable();
  if (unavailable) return unavailable;
  try {
    const url = new URL(_request.url);
    return Response.json(
      await getRecurrenceHistory(id, {
        limit: parsePageLimit(url.searchParams.get("limit")),
        cursor: url.searchParams.get("cursor"),
      }),
      {
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch (error) {
    return recurrenceError(error);
  }
}
