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

function companionIdFrom(request: Request) {
  const raw = new URL(request.url).searchParams.get("companionId");
  return raw && /^[0-9a-f-]{36}$/i.test(raw) ? raw : null;
}

export async function GET(request: Request) {
  try {
    return Response.json(
      { prompts: await getWorkflowPromptCatalog(companionIdFrom(request)) },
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
  const companionId =
    typeof body.companionId === "string" &&
    /^[0-9a-f-]{36}$/i.test(body.companionId)
      ? body.companionId
      : null;
  try {
    const prompt =
      body.inherit === true
        ? await restoreWorkflowPrompt({
            key: body.key,
            version: body.version,
            companionId,
            inherit: true,
          })
        : body.reset === true
          ? await restoreWorkflowPrompt({
              key: body.key,
              version: body.version,
              companionId,
              historyVersion: 0,
            })
          : typeof body.body === "string"
            ? await updateWorkflowPrompt({
                key: body.key,
                body: body.body,
                version: body.version,
                companionId,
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
