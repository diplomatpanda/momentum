import {
  getWorkflowPrompt,
  restoreWorkflowPrompt,
  updateWorkflowPrompt,
  getQuestAssignmentPrompt,
  resetQuestAssignmentPrompt,
  updateQuestAssignmentPrompt,
} from "../../../../lib/db/prompts";
import {
  readBoundedJson,
  rejectCrossOriginWrite,
  workspaceMutationError,
} from "../../../../lib/db/http";

const PROMPT_REQUEST_MAX_BYTES = 16_384;

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const rawCompanionId = new URL(request.url).searchParams.get("companionId");
    const companionId =
      rawCompanionId && /^[0-9a-f-]{36}$/i.test(rawCompanionId)
        ? rawCompanionId
        : null;
    return Response.json(
      {
        prompt: companionId
          ? await getWorkflowPrompt("quest-assignment", companionId)
          : await getQuestAssignmentPrompt(),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json(
      { error: "Prompts are unavailable." },
      { status: 503 },
    );
  }
}

export async function PATCH(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { payload, tooLarge } = await readBoundedJson(
    request,
    PROMPT_REQUEST_MAX_BYTES,
  );
  const body = payload as Record<string, unknown> | null;
  if (tooLarge)
    return Response.json({ error: "Prompt is too large." }, { status: 413 });
  if (
    !body ||
    typeof body.version !== "number" ||
    !Number.isSafeInteger(body.version) ||
    body.version < 1
  )
    return Response.json(
      { error: "Provide the current prompt version." },
      { status: 400 },
    );
  try {
    const companionId =
      typeof body.companionId === "string" ? body.companionId : null;
    if (companionId) {
      const prompt =
        body.reset === true
          ? await resetWorkflowPromptCompat(companionId, body.version)
          : await updateWorkflowPromptCompat(
              companionId,
              body.body as string,
              body.version,
            );
      return Response.json({ prompt });
    }
    const prompt =
      body.reset === true
        ? await resetQuestAssignmentPrompt({ version: body.version })
        : await updateQuestAssignmentPrompt({
            body: body.body as string,
            version: body.version,
          });
    return Response.json({ prompt });
  } catch (error) {
    return workspaceMutationError(error);
  }
}

async function updateWorkflowPromptCompat(
  companionId: string,
  body: string,
  version: number,
) {
  return updateWorkflowPrompt({
    key: "quest-assignment",
    body,
    version,
    companionId,
  });
}

async function resetWorkflowPromptCompat(companionId: string, version: number) {
  return restoreWorkflowPrompt({
    key: "quest-assignment",
    version,
    companionId,
    historyVersion: 0,
  });
}
