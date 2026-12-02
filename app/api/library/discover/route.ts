import { readJsonBody } from "../../../../lib/db/http";
import {
  decideDiscoverItem,
  undoDiscoverSkip,
} from "../../../../lib/db/discover";
import { getCurrentDiscoverItem } from "../../../../lib/db/hideout";
import {
  isItemId,
  libraryUnavailable,
  rejectCrossOriginWrite,
  workspaceMutationError,
} from "../../../../lib/db/http";
import {
  getContentItem,
  setContentItemStatus,
} from "../../../../lib/db/library";
import {
  convertLibraryItemToQuest,
  getLibraryProjectOptions,
  getLibraryAreaOptions,
} from "../../../../lib/db/workspace-library";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const requestedProject = params.get("projectId");
    const requestedArea = params.get("areaId");
    if (
      (requestedProject !== null && !isItemId(requestedProject)) ||
      (requestedArea !== null && !isItemId(requestedArea)) ||
      (requestedProject !== null && requestedArea !== null)
    )
      return Response.json(
        { error: "Choose a valid project or area." },
        { status: 400 },
      );
    const [item, projects, areas] = await Promise.all([
      getCurrentDiscoverItem(
        requestedProject ?? undefined,
        requestedArea ?? undefined,
        { excludeScratch: true },
      ),
      getLibraryProjectOptions(),
      getLibraryAreaOptions(),
    ]);
    return Response.json(
      { item, projects, areas },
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
  const payload = await readJsonBody(request);
  if (payload instanceof Response) return payload;
  if (
    !payload ||
    !isItemId(payload.itemId) ||
    (payload.version !== undefined &&
      (!Number.isSafeInteger(payload.version) || payload.version < 1))
  )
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
      if (
        payload.version !== undefined &&
        Number(current.version) !== payload.version
      )
        return Response.json(
          {
            error: "This Library item changed. Reload Discover before acting.",
          },
          { status: 409 },
        );
      const skippedUntil = await decideDiscoverItem(payload.itemId, action);
      return Response.json({
        item: await getCurrentDiscoverItem(undefined, undefined, {
          excludeScratch: true,
        }),
        ...(skippedUntil ? { skippedUntil } : {}),
      });
    }
    if (action === "undo-skipped") {
      if (payload.version === undefined)
        return Response.json(
          { error: "Reload Discover before undoing this skip." },
          { status: 409 },
        );
      const restored = await undoDiscoverSkip(payload.itemId, payload.version);
      if (!restored)
        return Response.json(
          { error: "This skip is no longer available to undo." },
          { status: 409 },
        );
      return Response.json({ restored: true });
    }
    if (action === "archive") {
      if (payload.version === undefined)
        return Response.json(
          { error: "Reload Discover before archiving this item." },
          { status: 409 },
        );
      const archived = await setContentItemStatus(
        payload.itemId,
        payload.version,
        "archived",
      );
      if (!archived)
        return Response.json(
          { error: "Library item not found" },
          { status: 404 },
        );
      if (archived.conflict)
        return Response.json(
          {
            error: archived.reason ?? "This Library item changed.",
            item: archived.item,
          },
          { status: 409 },
        );
      return Response.json({
        item: await getCurrentDiscoverItem(undefined, undefined, {
          excludeScratch: true,
        }),
      });
    }
    if (action === "quest") {
      const { quest, created } = await convertLibraryItemToQuest({
        itemId: payload.itemId,
        title: current.title.slice(0, 200),
        expectedVersion:
          payload.version === undefined ? undefined : payload.version,
        markDiscoverKept: true,
      });
      return Response.json(
        {
          quest,
          item: await getCurrentDiscoverItem(undefined, undefined, {
            excludeScratch: true,
          }),
        },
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
