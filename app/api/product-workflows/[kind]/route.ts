import {
  isWorkflowKind,
  listActivity,
  listWorkflows,
  RETIRED_WORKFLOW_MESSAGE,
  verifiedBackups,
} from "../../../../lib/db/product-workflows";
import { rejectCrossOriginWrite } from "../../../../lib/db/http";

export const dynamic = "force-dynamic";

function paramsKind(params: { kind: string }) {
  return decodeURIComponent(params.kind);
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ kind: string }> },
) {
  const kind = paramsKind(await context.params);
  try {
    if (kind === "activity")
      return Response.json({ events: await listActivity() });
    if (kind === "recovery")
      return Response.json({ backups: await verifiedBackups() });
    if (!isWorkflowKind(kind))
      return Response.json({ error: "Unknown workflow." }, { status: 404 });
    return Response.json(
      { workflows: await listWorkflows(kind) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json(
      { error: "Workflow data is unavailable. Try again shortly." },
      { status: 503 },
    );
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ kind: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const kind = paramsKind(await context.params);
  if (kind === "recovery")
    return Response.json(
      { error: "Backup receipts are recorded by the local bundle verifier." },
      { status: 405, headers: { Allow: "GET" } },
    );
  if (!isWorkflowKind(kind))
    return Response.json({ error: "Unknown workflow." }, { status: 404 });
  return Response.json(
    { error: RETIRED_WORKFLOW_MESSAGE },
    { status: 410, headers: { Allow: "GET", "Cache-Control": "no-store" } },
  );
}
