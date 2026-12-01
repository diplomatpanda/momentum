import { NextResponse, type NextRequest } from "next/server";
import { workspaceMaintenanceActive } from "./lib/workspace-maintenance";

export async function proxy(request: NextRequest) {
  const root = process.env.MOMENTUM_BACKUP_SPOOL_ROOT;
  if (!root) return NextResponse.next();
  const path = request.nextUrl.pathname;
  const safeRead = request.method === "GET" || request.method === "HEAD";
  if (
    (safeRead &&
      ["/health", "/ready", "/settings", "/api/settings/backups"].includes(
        path,
      )) ||
    !(await workspaceMaintenanceActive(root))
  )
    return NextResponse.next();

  return NextResponse.json(
    {
      error: "Momentum is completing workspace maintenance. Try again shortly.",
    },
    {
      status: 503,
      headers: { "Cache-Control": "no-store", "Retry-After": "15" },
    },
  );
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|service-worker.js|manifest.webmanifest).*)",
  ],
};
