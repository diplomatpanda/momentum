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
  const directOrigin = new URL(request.url).protocol + "//" + host;
  const proxyOrigin = process.env.MOMENTUM_HTTPS_ORIGIN;
  // Next can observe the HTTP connection from the TLS proxy. Accept its
  // configured public origin only for the matching Host and HTTPS forwarding.
  const fromHttpsProxy =
    proxyOrigin?.startsWith("https://") &&
    proxyOrigin === origin &&
    proxyOrigin === "https://" + host &&
    request.headers.get("x-forwarded-proto") === "https";
  if (
    request.headers.get("sec-fetch-site") === "cross-site" ||
    (origin !== null && origin !== directOrigin && !fromHttpsProxy)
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
    return Response.json(
      { error: error.message },
      {
        status: error.status,
        ...(error.status === 429 ? { headers: { "Retry-After": "2" } } : {}),
      },
    );
  return workspaceUnavailable();
}
