import { setHabitCheckIn } from "../../../../lib/db/habits";
import {
  isItemId,
  mutationError,
  readJsonBody,
  rejectCrossOriginWrite,
  workspaceUnavailable,
} from "../../../../lib/db/http";
import { getDb } from "../../../../lib/db/client";
import {
  restoreGenerationMismatch,
  restoreRequiredResponse,
} from "../../../../lib/db/restore-boundary";

export const dynamic = "force-dynamic";

export async function PUT(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  try {
    const { sql } = getDb();
    if (await restoreGenerationMismatch(sql, request))
      return restoreRequiredResponse();
  } catch {
    return workspaceUnavailable();
  }
  const { id } = await context.params;
  const body = await readJsonBody(request);
  if (body instanceof Response) return body;
  if (
    !isItemId(id) ||
    !body ||
    !isItemId(body.habitId) ||
    typeof body.checkInDate !== "string" ||
    typeof body.completed !== "boolean" ||
    !Number.isSafeInteger(body.version) ||
    Number(body.version) < 0
  )
    return Response.json(
      { error: "Provide a check-in ID, habit, date, state and version." },
      { status: 400 },
    );
  try {
    const result = await setHabitCheckIn({
      id,
      habitId: body.habitId,
      checkInDate: body.checkInDate,
      completed: body.completed,
      version: Number(body.version),
    });
    if (result.conflict)
      return Response.json(
        {
          error: "This day's check-in changed on another device.",
          checkIn: result.checkIn,
        },
        { status: 409 },
      );
    return Response.json({ checkIn: result.checkIn });
  } catch (error) {
    return mutationError(error, "workspace");
  }
}
