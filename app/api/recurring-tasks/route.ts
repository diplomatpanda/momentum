import { createRecurringTask, listRecurringTasks } from "../../../lib/db/recurring-tasks";
import {
  isItemId, mutationError, readJsonBody, rejectCrossOriginWrite, workspaceUnavailable,
} from "../../../lib/db/http";
import { WorkspaceError } from "../../../lib/workspace";

export const dynamic = "force-dynamic";
function scheduleInput(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const s = value as Record<string, unknown>;
  return typeof s.timezone === "string" && typeof s.startDate === "string" &&
    ["daily", "weekly", "monthly"].includes(String(s.frequency)) &&
    Number.isSafeInteger(s.interval) && Number.isSafeInteger(s.dueOffsetDays);
}
function taskError(error: unknown) {
  if (error instanceof WorkspaceError) return mutationError(error, "workspace");
  if (error && typeof error === "object" && (error as { name?: unknown }).name === "CivilScheduleError")
    return Response.json({ error: (error as { message: string }).message }, { status: 400 });
  return workspaceUnavailable();
}
export async function GET() {
  try {
    return Response.json({ recurringTasks: await listRecurringTasks() }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch { return workspaceUnavailable(); }
}
export async function POST(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const body = await readJsonBody(request);
  if (body instanceof Response) return body;
  if (!body || !isItemId(body.requestId) || typeof body.title !== "string" ||
      (body.projectId !== undefined && body.projectId !== null && !isItemId(body.projectId)) ||
      (body.questGroupId !== undefined && body.questGroupId !== null && !isItemId(body.questGroupId)) ||
      !scheduleInput(body.schedule))
    return Response.json({ error: "Provide a name, schedule, and valid optional project and quest." }, { status: 400 });
  try {
    const result = await createRecurringTask({
      requestId: body.requestId, title: body.title,
      projectId: body.projectId ?? null, questGroupId: body.questGroupId ?? null,
      schedule: body.schedule as never,
    });
    return Response.json({ recurringTask: result.recurringTask }, { status: result.created ? 201 : 200 });
  } catch (error) { return taskError(error); }
}
