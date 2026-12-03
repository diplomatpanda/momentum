import {
  isItemId,
  readJsonBody,
  rejectCrossOriginWrite,
  workspaceMutationError,
} from "../../../lib/db/http";
import {
  applyAssistantTurn,
  assistantPath,
  getAssistantTurn,
  queueAssistantTurn,
  readAssistantContext,
} from "../../../lib/db/workspace-assistant";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

function invalid(message: string) {
  return Response.json({ error: message }, { status: 400, headers: noStore });
}

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const id = query.get("id");
  const path = query.get("path");
  try {
    if (isItemId(id))
      return Response.json(
        { turn: await getAssistantTurn(id) },
        { headers: noStore },
      );
    if (!assistantPath(path)) return invalid("Choose a Momentum page.");
    const { label, canCreateTasks } = await readAssistantContext(path);
    return Response.json(
      { context: { label, canCreateTasks } },
      { headers: noStore },
    );
  } catch (error) {
    return workspaceMutationError(error);
  }
}

export async function POST(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  if (!request.headers.has("origin"))
    return Response.json(
      { error: "Open the assistant in Momentum." },
      { status: 403 },
    );
  const body = await readJsonBody(request, 32 * 1024);
  if (body instanceof Response) return body;
  if (!body || typeof body !== "object" || Array.isArray(body))
    return invalid("Choose an assistant action.");

  const {
    action,
    id,
    requestId,
    path,
    message,
    history = [],
  } = body as Record<string, unknown>;
  try {
    if (action === "apply" && isItemId(id))
      return Response.json(
        { turn: await applyAssistantTurn(id) },
        { headers: noStore },
      );
    if (
      action !== "send" ||
      !isItemId(requestId) ||
      !assistantPath(path) ||
      typeof message !== "string" ||
      !message.trim() ||
      message.length > 1800 ||
      message.includes("\0") ||
      !Array.isArray(history) ||
      history.length > 6
    )
      return invalid("Provide a page and a message up to 1,800 characters.");

    const transcript: { role: "user" | "assistant"; text: string }[] = [];
    for (const entry of history) {
      if (
        !entry ||
        !["user", "assistant"].includes(entry.role) ||
        typeof entry.text !== "string" ||
        entry.text.length > 800 ||
        entry.text.includes("\0")
      )
        return invalid("The recent conversation is too large.");
      transcript.push({ role: entry.role, text: entry.text });
    }
    const turn = await queueAssistantTurn({
      requestId,
      path,
      message: message.trim(),
      history: transcript,
    });
    return Response.json({ turn }, { status: 202, headers: noStore });
  } catch (error) {
    return workspaceMutationError(error);
  }
}
