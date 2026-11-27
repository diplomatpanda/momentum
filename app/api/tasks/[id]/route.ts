import {
  GET as getLegacyTask,
  PATCH as patchLegacyTask,
} from "../../quests/[id]/route";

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
  return taskResponse(await patchLegacyTask(request, context));
}
