import {
  GET as getLegacyTask,
  PATCH as patchLegacyTask,
} from "../../quests/[id]/route";
import { archiveTask, restoreTask } from "../../../../lib/db/workspace";
import {
  isItemId,
  mutationEntityResponse,
  mutationError,
  mutationNotFound,
  rejectCrossOriginWrite,
} from "../../../../lib/db/http";
import { validateTimeZone } from "../../../../lib/weekly-shortlist";

type Context = { params: Promise<{ id: string }> };

export const dynamic = "force-dynamic";

async function taskResponse(response: Response) {
  const { quest, error, ...rest } = await response.json();
  return Response.json(
    { ...rest, ...(quest && { task: quest }), ...(error && { error }) },
    { status: response.status, headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET(request: Request, context: Context) {
  return taskResponse(await getLegacyTask(request, context));
}

export async function PATCH(request: Request, context: Context) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const payload = (await request
    .clone()
    .json()
    .catch(() => null)) as Record<string, unknown> | null;
  const { id } = await context.params;
  if (payload?.action === "archive" || payload?.action === "restore") {
    if (
      !isItemId(id) ||
      !Number.isInteger(payload.version) ||
      Number(payload.version) < 1
    )
      return Response.json(
        { error: "Provide a valid task and version." },
        { status: 400 },
      );
    if (payload.action === "archive") {
      if (typeof payload.timeZone !== "string")
        return Response.json(
          { error: "Provide the browser's IANA time zone." },
          { status: 400 },
        );
      let timeZone: string;
      try {
        timeZone = validateTimeZone(payload.timeZone);
      } catch {
        return Response.json(
          { error: "Provide a valid IANA time zone." },
          { status: 400 },
        );
      }
      try {
        const result = await archiveTask(id, {
          version: Number(payload.version),
          timeZone,
        });
        if (!result) return mutationNotFound("Task not found.");
        return mutationEntityResponse({
          key: "task",
          value: result.task,
          conflict: result.conflict,
          conflictMessage: "This task changed. Review the current version.",
        });
      } catch (error) {
        return mutationError(error, "workspace");
      }
    }
    try {
      const result = await restoreTask(id, {
        version: Number(payload.version),
      });
      if (!result) return mutationNotFound("Task not found.");
      return mutationEntityResponse({
        key: "task",
        value: result.task,
        conflict: result.conflict,
        conflictMessage: "This task changed. Review the current version.",
      });
    } catch (error) {
      return mutationError(error, "workspace");
    }
  }
  return taskResponse(await patchLegacyTask(request, context));
}
