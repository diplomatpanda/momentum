import { updateHabit } from "../../../../lib/db/habits";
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

export async function PATCH(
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
  if (!isItemId(id))
    return Response.json({ error: "Habit not found." }, { status: 404 });
  const body = await readJsonBody(request);
  if (body instanceof Response) return body;
  if (
    !body ||
    !Number.isSafeInteger(body.version) ||
    Number(body.version) < 1 ||
    (body.title !== undefined &&
      (typeof body.title !== "string" ||
        !body.title.trim() ||
        body.title.length > 160)) ||
    (body.weekdays !== undefined &&
      (!Array.isArray(body.weekdays) ||
        body.weekdays.some((day: unknown) => typeof day !== "string"))) ||
    (body.action !== undefined &&
      body.action !== "archive" &&
      body.action !== "restore") ||
    (body.title === undefined &&
      body.weekdays === undefined &&
      body.action === undefined)
  )
    return Response.json(
      { error: "Provide a current version and a valid habit change." },
      { status: 400 },
    );
  try {
    const result = await updateHabit(id, {
      version: Number(body.version),
      ...(body.title !== undefined ? { title: body.title } : {}),
      ...(body.weekdays !== undefined
        ? { weekdays: body.weekdays as string[] }
        : {}),
      ...(body.action !== undefined
        ? { action: body.action as "archive" | "restore" }
        : {}),
    });
    if (!result)
      return Response.json({ error: "Habit not found." }, { status: 404 });
    if (result.conflict)
      return Response.json(
        {
          error: "This habit changed. Review it before saving again.",
          habit: result.habit,
        },
        { status: 409 },
      );
    return Response.json({ habit: result.habit });
  } catch (error) {
    return mutationError(error, "workspace");
  }
}
