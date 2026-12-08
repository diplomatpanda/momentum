import { createHabit, listHabits } from "../../../lib/db/habits";
import {
  isItemId,
  mutationError,
  readJsonBody,
  rejectCrossOriginWrite,
  workspaceUnavailable,
} from "../../../lib/db/http";
import { getDb } from "../../../lib/db/client";
import {
  restoreGenerationMismatch,
  restoreRequiredResponse,
} from "../../../lib/db/restore-boundary";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const includeArchived =
      new URL(request.url).searchParams.get("archived") === "true";
    return Response.json(await listHabits({ includeArchived }), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return workspaceUnavailable();
  }
}

export async function POST(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  try {
    const { sql } = getDb();
    if (await restoreGenerationMismatch(sql, request))
      return restoreRequiredResponse();
  } catch {
    return workspaceUnavailable();
  }
  const body = await readJsonBody(request);
  if (body instanceof Response) return body;
  if (
    !body ||
    !isItemId(body.requestId) ||
    typeof body.title !== "string" ||
    !body.title.trim() ||
    body.title.length > 160 ||
    (body.weekdays !== undefined &&
      (!Array.isArray(body.weekdays) ||
        body.weekdays.some((day: unknown) => typeof day !== "string")))
  )
    return Response.json(
      { error: "Provide a request ID, habit name and valid scheduled days." },
      { status: 400 },
    );
  try {
    const result = await createHabit({
      requestId: body.requestId,
      title: body.title,
      ...(body.weekdays !== undefined
        ? { weekdays: body.weekdays as string[] }
        : {}),
    });
    return Response.json(
      { habit: result.habit },
      { status: result.created ? 201 : 200 },
    );
  } catch (error) {
    return mutationError(error, "workspace");
  }
}
