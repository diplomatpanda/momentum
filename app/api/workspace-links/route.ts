import { readJsonBody } from "../../../lib/db/http";
import {
  getLibraryDestinations,
  getWorkspaceLibrary,
  recentProjectSources,
  setWorkspaceLink,
} from "../../../lib/db/workspace-library";
import {
  isItemId,
  workspaceMutationError,
  workspaceUnavailable,
  rejectCrossOriginWrite,
} from "../../../lib/db/http";

export const dynamic = "force-dynamic";
function validKind(value: unknown): value is "project" | "quest" {
  return value === "project" || value === "quest";
}
function parse(payload: unknown) {
  return payload &&
    typeof payload === "object" &&
    isItemId((payload as Record<string, unknown>).itemId) &&
    isItemId((payload as Record<string, unknown>).destinationId) &&
    validKind((payload as Record<string, unknown>).kind)
    ? (payload as {
        itemId: string;
        destinationId: string;
        kind: "project" | "quest";
      })
    : null;
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const itemId = params.get("itemId");
  const kind = params.get("kind");
  const destinationId = params.get("destinationId");
  if (validKind(kind) && isItemId(destinationId)) {
    try {
      if (params.get("recent") === "true")
        return Response.json(
          { items: await recentProjectSources(kind, destinationId) },
          { headers: { "Cache-Control": "no-store" } },
        );
      const view = await getWorkspaceLibrary(kind, destinationId);
      return view
        ? Response.json(view, { headers: { "Cache-Control": "no-store" } })
        : Response.json({ error: "Destination not found." }, { status: 404 });
    } catch {
      return workspaceUnavailable();
    }
  }
  if (!isItemId(itemId))
    return Response.json(
      { error: "Provide a valid Library item ID." },
      { status: 400 },
    );
  try {
    const destinations = await getLibraryDestinations(itemId);
    return destinations
      ? Response.json(destinations, {
          headers: { "Cache-Control": "no-store" },
        })
      : Response.json({ error: "Library item not found." }, { status: 404 });
  } catch {
    return workspaceUnavailable();
  }
}
export async function POST(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const json = await readJsonBody(request);
  if (json instanceof Response) return json;
  const payload = parse(json);
  if (!payload)
    return Response.json(
      { error: "Provide a valid link payload." },
      { status: 400 },
    );
  try {
    await setWorkspaceLink({ ...payload, linked: true });
    return Response.json({ linked: true });
  } catch (error) {
    return workspaceMutationError(error);
  }
}
export async function DELETE(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const json = await readJsonBody(request);
  if (json instanceof Response) return json;
  const payload = parse(json);
  if (!payload)
    return Response.json(
      { error: "Provide a valid link payload." },
      { status: 400 },
    );
  try {
    await setWorkspaceLink({ ...payload, linked: false });
    return Response.json({ linked: false });
  } catch (error) {
    return workspaceMutationError(error);
  }
}
