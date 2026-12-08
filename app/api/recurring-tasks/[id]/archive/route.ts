import { archiveRecurringTask } from "../../../../../lib/db/recurring-tasks";
import { isItemId, readJsonBody } from "../../../../../lib/db/http";
import { guardWrite, taskError } from "../../http";

export const dynamic = "force-dynamic";
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const denied = await guardWrite(request);
  if (denied) return denied;
  const body = await readJsonBody(request);
  if (body instanceof Response) return body;
  if (!body || !isItemId(body.requestId) || !Number.isSafeInteger(body.version) || Number(body.version) < 1)
    return Response.json({ error: "Provide a request ID and the current recurring task version." }, { status: 400 });
  try {
    const { id } = await context.params;
    return Response.json(await archiveRecurringTask(id, body.requestId, Number(body.version)));
  } catch (error) { return taskError(error); }
}
