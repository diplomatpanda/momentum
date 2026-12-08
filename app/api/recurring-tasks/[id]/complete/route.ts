import { completeRecurringTask } from "../../../../../lib/db/recurring-tasks";
import { isItemId, readJsonBody } from "../../../../../lib/db/http";
import { guardWrite, taskError } from "../../http";

export const dynamic = "force-dynamic";
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const denied = await guardWrite(request);
  if (denied) return denied;
  const body = await readJsonBody(request);
  if (body instanceof Response) return body;
  if (!body || !isItemId(body.requestId) || !isItemId(body.occurrenceId) ||
      !Number.isSafeInteger(body.version) || Number(body.version) < 1 ||
      !Number.isSafeInteger(body.occurrenceVersion) || Number(body.occurrenceVersion) < 1)
    return Response.json({ error: "Provide the recurring task and due item versions." }, { status: 400 });
  try {
    const { id } = await context.params;
    return Response.json(await completeRecurringTask({
      requestId: body.requestId, id, version: Number(body.version),
      occurrenceId: body.occurrenceId, occurrenceVersion: Number(body.occurrenceVersion),
    }));
  } catch (error) { return taskError(error); }
}
