import {
  createContentItem,
  listContentItems,
  type ContentItemStatus,
} from "../../../lib/db/library";
import {
  isItemId,
  libraryUnavailable,
  rejectCrossOriginWrite,
} from "../../../lib/db/http";
import { withServerTiming } from "../../../lib/server-timing";

export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const query = params.get("q") ?? undefined;
    const requestedStatus = params.get("status") ?? "active";
    if (requestedStatus !== "active" && requestedStatus !== "archived")
      return Response.json(
        { error: "Status must be active or archived." },
        { status: 400 },
      );
    return Response.json(
      {
        items: await listContentItems(
          query,
          requestedStatus as ContentItemStatus,
        ),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return libraryUnavailable();
  }
}

export async function POST(request: Request) {
  return withServerTiming("capture", () => capture(request));
}

async function capture(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  if (
    request.headers.get("content-type")?.split(";")[0].trim() !==
    "application/json"
  )
    return Response.json({ error: "Send a JSON capture." }, { status: 415 });
  const payload = await request.json().catch(() => null);
  if (
    !payload ||
    !isItemId(payload.requestId) ||
    typeof payload.text !== "string" ||
    !payload.text.trim() ||
    (payload.context !== undefined && typeof payload.context !== "string") ||
    payload.text.includes("\0") ||
    payload.context?.includes("\0")
  )
    return Response.json(
      {
        error: "Provide a request ID, capture text and optional text context.",
      },
      { status: 400 },
    );
  try {
    const saved = await createContentItem({
      text: payload.text,
      context: payload.context,
      requestId: payload.requestId,
    });
    if (!saved)
      return Response.json(
        {
          error:
            "This request ID was already used for a different or undone capture.",
        },
        { status: 409 },
      );
    return Response.json(
      { item: saved.item },
      { status: saved.created ? 201 : 200 },
    );
  } catch {
    return libraryUnavailable();
  }
}
