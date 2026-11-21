import { decideDiscoverItem } from "../../../../lib/db/discover";
import { getCurrentDiscoverItem } from "../../../../lib/db/hideout";
import {
  isItemId,
  libraryUnavailable,
  rejectCrossOriginWrite,
  workspaceMutationError,
} from "../../../../lib/db/http";
import { archiveContentItem, getContentItem } from "../../../../lib/db/library";
import { convertLibraryItemToQuest } from "../../../../lib/db/workspace-library";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(
      { item: await getCurrentDiscoverItem() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return libraryUnavailable();
  }
}

export async function POST(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  if (
    request.headers.get("content-type")?.split(";")[0].trim() !==
    "application/json"
  )
    return Response.json(
      { error: "Send a JSON Discover decision." },
      { status: 415 },
    );
  const payload = await request.json().catch(() => null);
  if (!payload || !isItemId(payload.itemId))
    return Response.json(
      { error: "Provide an item ID and Discover action." },
      { status: 400 },
    );
  try {
    const action = payload.action;
    const current = await getContentItem(payload.itemId, "all");
    if (!current)
      return Response.json(
        { error: "Library item not found" },
        { status: 404 },
      );
    if (action === "kept" || action === "skipped") {
      await decideDiscoverItem(payload.itemId, action);
      return Response.json({ item: await getCurrentDiscoverItem() });
    }
    if (action === "archive") {
      await archiveContentItem(payload.itemId);
      return Response.json({ item: await getCurrentDiscoverItem() });
    }
    if (action === "quest") {
      const { quest, created } = await convertLibraryItemToQuest({
        itemId: payload.itemId,
        title: current.title.slice(0, 200),
      });
      await decideDiscoverItem(payload.itemId, "kept");
      return Response.json(
        { quest, item: await getCurrentDiscoverItem() },
        { status: created ? 201 : 200 },
      );
    }
    return Response.json(
      { error: "Unknown Discover action." },
      { status: 400 },
    );
  } catch (error) {
    return workspaceMutationError(error);
  }
}
