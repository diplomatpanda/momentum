export function isItemId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

export function rejectCrossOriginWrite(request: Request) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (
    request.headers.get("sec-fetch-site") === "cross-site" ||
    (origin !== null && origin !== new URL(request.url).protocol + "//" + host)
  ) {
    return Response.json(
      { error: "Cross-origin writes are not allowed." },
      { status: 403 },
    );
  }
}

export function libraryUnavailable() {
  return Response.json(
    { error: "Library unavailable. Try again in a moment." },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}
import { WorkspaceError } from "../workspace";

export function workspaceUnavailable() {
  return Response.json(
    { error: "Workspace unavailable. Try again in a moment." },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}

export function workspaceMutationError(error: unknown) {
  if (error instanceof WorkspaceError)
    return Response.json({ error: error.message }, { status: error.status });
  return workspaceUnavailable();
}
