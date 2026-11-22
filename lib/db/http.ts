import { WorkspaceError } from "../workspace";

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

type MutationDomain = "library" | "workspace";

/** Read a JSON request body without allowing parser failures to escape a route. */
export function readJsonBody(request: Request) {
  return request.json().catch(() => null);
}

export function mutationNotFound(message: string) {
  return Response.json({ error: message }, { status: 404 });
}

/** Return the common 200/409 envelope used by optimistic mutation routes. */
export function mutationEntityResponse<T>(options: {
  key: string;
  value: T;
  conflict: boolean;
  conflictMessage: string;
  reason?: string;
}) {
  const entity = { [options.key]: options.value };
  return options.conflict
    ? Response.json(
        {
          error: options.reason ?? options.conflictMessage,
          ...entity,
        },
        { status: 409 },
      )
    : Response.json(entity);
}

export function libraryUnavailable() {
  return Response.json(
    { error: "Library unavailable. Try again in a moment." },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}

export function workspaceUnavailable() {
  return Response.json(
    { error: "Workspace unavailable. Try again in a moment." },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}

export function mutationError(error: unknown, domain: MutationDomain) {
  if (domain === "workspace" && error instanceof WorkspaceError)
    return Response.json(
      { error: error.message },
      {
        status: error.status,
        ...(error.status === 429 ? { headers: { "Retry-After": "2" } } : {}),
      },
    );
  return domain === "library" ? libraryUnavailable() : workspaceUnavailable();
}

/** Compatibility wrapper for routes outside M27-03's mutation boundary. */
export function workspaceMutationError(error: unknown) {
  return mutationError(error, "workspace");
}
