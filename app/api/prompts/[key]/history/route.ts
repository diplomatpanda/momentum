import { listWorkflowPromptHistory } from "../../../../../lib/db/prompts";
import { isWorkflowPromptKey } from "../../../../../lib/prompt-template";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ key: string }> },
) {
  const { key } = await params;
  if (!isWorkflowPromptKey(key))
    return Response.json(
      { error: "Unknown workflow prompt." },
      { status: 404 },
    );
  const raw = new URL(request.url).searchParams.get("companionId");
  const companionId = raw && /^[0-9a-f-]{36}$/i.test(raw) ? raw : null;
  try {
    return Response.json(
      { history: await listWorkflowPromptHistory(key, companionId) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json(
      { error: "Prompt history is unavailable." },
      { status: 503 },
    );
  }
}
