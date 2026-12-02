import {
  getWorkflowPromptCatalog,
  restoreWorkflowPrompt,
  updateWorkflowPrompt,
} from "../../../lib/db/prompts";
import { isWorkflowPromptKey } from "../../../lib/prompt-template";
import {
  readBoundedJson,
  rejectCrossOriginWrite,
  workspaceMutationError,
} from "../../../lib/db/http";

export const dynamic = "force-dynamic";
const MAX_BYTES = 16_384;

export async function GET() {
  try {
    return Response.json(
      { prompts: await getWorkflowPromptCatalog() },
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
  const { payload, tooLarge } = await readBoundedJson(request, MAX_BYTES);
  if (tooLarge)
    return Response.json({ error: "Prompt is too large." }, { status: 413 });
  const body = payload as Record<string, unknown> | null;
  if (
    !body ||
    !isWorkflowPromptKey(body.key) ||
    typeof body.version !== "number" ||
    !Number.isSafeInteger(body.version) ||
    body.version < 1
  )
    return Response.json(
      { error: "Provide the workflow prompt and current version." },
      { status: 400 },
    );
  try {
    const prompt =
      body.inherit === true
        ? await restoreWorkflowPrompt({
            key: body.key,
            version: body.version,
            companionId: null,
            inherit: true,
          })
        : body.reset === true
          ? await restoreWorkflowPrompt({
              key: body.key,
              version: body.version,
              companionId: null,
              historyVersion: 0,
            })
          : typeof body.body === "string"
            ? await updateWorkflowPrompt({
                key: body.key,
                body: body.body,
                version: body.version,
                companionId: null,
              })
            : null;
    if (!prompt)
      return Response.json(
        { error: "Provide prompt body or a restore action." },
        { status: 400 },
      );
    return Response.json({ prompt });
  } catch (error) {
    return workspaceMutationError(error);
  }
}
