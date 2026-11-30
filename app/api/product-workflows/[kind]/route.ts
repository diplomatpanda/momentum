import {
  digestData,
  createVerifiedBackupReceipt,
  handoffChoices,
  isWorkflowKind,
  listActivity,
  listWorkflows,
  outcomeSummary,
  recordActivity,
  saveWorkflow,
  sourceImpactChoices,
  verifiedBackups,
  weeklyCloseoutData,
  workSessionChoices,
} from "../../../../lib/db/product-workflows";
import { createContentItem } from "../../../../lib/db/library";
import { createTask } from "../../../../lib/db/tasks";
import {
  isItemId,
  readBoundedJson,
  rejectCrossOriginWrite,
} from "../../../../lib/db/http";

export const dynamic = "force-dynamic";

function paramsKind(params: { kind: string }) {
  return decodeURIComponent(params.kind);
}

export async function GET(
  request: Request,
  context: { params: Promise<{ kind: string }> },
) {
  const kind = paramsKind(await context.params);
  try {
    if (kind === "activity") return Response.json({ events: await listActivity() });
    if (kind === "recovery") return Response.json({ backups: await verifiedBackups() });
    if (!isWorkflowKind(kind)) return Response.json({ error: "Unknown workflow." }, { status: 404 });
    const url = new URL(request.url);
    let data: Record<string, unknown> = {};
    if (kind === "weekly-closeout") data = await weeklyCloseoutData(url.searchParams.get("weekStart") ?? undefined);
    if (kind === "work-session") data = { weekStart: url.searchParams.get("weekStart"), choices: await workSessionChoices(url.searchParams.get("weekStart") ?? undefined) };
    if (kind === "handoff") data = { projects: await handoffChoices() };
    if (kind === "source-impact") data = { choices: await sourceImpactChoices(url.searchParams.get("itemId") ?? undefined) };
    if (kind === "outcomes") data = { summary: await outcomeSummary() };
    if (kind === "review-digest") data = await digestData();
    return Response.json({ workflows: await listWorkflows(kind), ...data }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Workflow data is unavailable. Try again shortly." }, { status: 503 });
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ kind: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const kind = paramsKind(await context.params);
  if (kind === "recovery") {
    const body = await readBoundedJson(request, 64 * 1024);
    const value = body.payload as Record<string, unknown> | null;
    const checksum = typeof value?.checksum === "string" ? value.checksum : "";
    if (body.tooLarge || !value || value.verified !== true || !isItemId(value.requestId) ||
      typeof value.backupLabel !== "string" || value.backupLabel.trim().length === 0 ||
      !/^[0-9a-f]{64}$/i.test(checksum) || typeof value.capturedAt !== "string" ||
      typeof value.verifier !== "string" || value.verifier.trim().length === 0)
      return Response.json({ error: "Only a verified receipt with a SHA-256 checksum can be recorded." }, { status: 400 });
    try {
      const receipt = await createVerifiedBackupReceipt({
        requestId: value.requestId,
        backupLabel: value.backupLabel.trim().slice(0, 200),
        checksum,
        capturedAt: value.capturedAt,
        restoredAt: typeof value.restoredAt === "string" ? value.restoredAt : null,
        included: value.included && typeof value.included === "object" ? value.included as Record<string, unknown> : {},
        verifier: value.verifier.trim().slice(0, 120),
      });
      return Response.json({ receipt }, { status: 201 });
    } catch {
      return Response.json({ error: "The verified receipt could not be saved." }, { status: 503 });
    }
  }
  if (!isWorkflowKind(kind)) return Response.json({ error: "Unknown workflow." }, { status: 404 });
  const body = await readBoundedJson(request, 256 * 1024);
  if (body.tooLarge || !body.payload || typeof body.payload !== "object")
    return Response.json({ error: "Send a bounded JSON workflow update." }, { status: 400 });
  const value = body.payload as Record<string, unknown>;
  if (!isItemId(value.requestId) || !value.payload || typeof value.payload !== "object")
    return Response.json({ error: "Provide a request ID and workflow payload." }, { status: 400 });
  try {
    const workflowPayload = value.payload as Record<string, unknown>;
    if (kind === "getting-started" && value.status === "complete") {
      if (typeof workflowPayload.thought !== "string" || !workflowPayload.thought.trim() ||
        !isItemId(workflowPayload.captureRequestId) || !isItemId(workflowPayload.taskRequestId))
        return Response.json({ error: "Finish the guide with a thought and durable capture IDs." }, { status: 400 });
      await createContentItem({ text: workflowPayload.thought.trim(), context: "Created from the first workflow guide.", requestId: workflowPayload.captureRequestId });
      await createTask({ requestId: workflowPayload.taskRequestId, title: workflowPayload.thought.trim().split(/\r?\n/, 1)[0].slice(0, 120), notes: "Created from the first workflow guide.", addToThisWeek: true });
    }
    const result = await saveWorkflow({
      kind,
      requestId: value.requestId,
      payload: workflowPayload,
      status: typeof value.status === "string" ? value.status.slice(0, 32) : "draft",
      expectedVersion: typeof value.expectedVersion === "number" ? value.expectedVersion : undefined,
    });
    await recordActivity({
      eventKind: `${kind}.updated`,
      subjectType: "workflow",
      subjectId: result.workflow.id,
      summary: `${kind.replaceAll("-", " ")} updated`,
      metadata: { status: result.workflow.status },
    });
    return Response.json(result, { status: result.created ? 201 : 200 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Workflow update failed.";
    return Response.json({ error: message }, { status: message.includes("changed") ? 409 : 503 });
  }
}
