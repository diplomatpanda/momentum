import { updateRecurringTask } from "../../../../lib/db/recurring-tasks";
import { isItemId, mutationError, readJsonBody, workspaceUnavailable } from "../../../../lib/db/http";
import { guardWrite, taskError } from "../http";

export const dynamic = "force-dynamic";
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const denied = await guardWrite(request);
  if (denied) return denied;
  const body = await readJsonBody(request);
  if (body instanceof Response) return body;
  if (!body || !isItemId(body.requestId) || !Number.isSafeInteger(body.version) ||
      Number(body.version) < 1 || typeof body.title !== "string" ||
      (body.projectId !== undefined && body.projectId !== null && !isItemId(body.projectId)) ||
      (body.questGroupId !== undefined && body.questGroupId !== null && !isItemId(body.questGroupId)) ||
      !body.schedule || typeof body.schedule !== "object" || Array.isArray(body.schedule))
    return Response.json({ error: "Provide a recurring task version, name, schedule, and valid optional project and quest." }, { status: 400 });
  try {
    const { id } = await context.params;
    const result = await updateRecurringTask(id, {
      requestId: body.requestId, version: Number(body.version), title: body.title,
      projectId: body.projectId ?? null, questGroupId: body.questGroupId ?? null,
      schedule: body.schedule as never,
    });
    return Response.json({ recurringTask: result.recurringTask });
  } catch (error) { return taskError(error); }
}
