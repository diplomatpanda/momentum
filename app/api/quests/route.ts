import { readJsonBody } from "../../../lib/db/http";
import { createQuest, getWorkspace } from "../../../lib/db/workspace";
import {
  isItemId,
  workspaceMutationError,
  workspaceUnavailable,
  rejectCrossOriginWrite,
} from "../../../lib/db/http";
import { isPriority, isTargetWindow } from "../../../lib/portfolio";
const validEstimate = (v: unknown) =>
  v === undefined ||
  v === null ||
  (Number.isInteger(v) && Number(v) > 0 && Number(v) <= 2147483647);
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    const workspace = await getWorkspace();
    return Response.json(
      { quests: workspace.quests, projects: workspace.projects },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return workspaceUnavailable();
  }
}
export async function POST(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const payload = await readJsonBody(request);
  if (payload instanceof Response) return payload;
  if (
    !payload ||
    !isItemId(payload.requestId) ||
    typeof payload.title !== "string" ||
    !payload.title.trim() ||
    !validEstimate(payload.estimateMinutes) ||
    (payload.notes !== undefined && typeof payload.notes !== "string") ||
    (payload.projectId !== undefined &&
      payload.projectId !== null &&
      !isItemId(payload.projectId)) ||
    (payload.blockedReason !== undefined &&
      payload.blockedReason !== null &&
      typeof payload.blockedReason !== "string") ||
    (payload.parentQuestId !== undefined &&
      payload.parentQuestId !== null &&
      !isItemId(payload.parentQuestId)) ||
    (payload.milestoneId !== undefined &&
      payload.milestoneId !== null &&
      !isItemId(payload.milestoneId)) ||
    (payload.priority !== undefined && !isPriority(payload.priority)) ||
    (payload.targetWindow !== undefined &&
      !isTargetWindow(payload.targetWindow))
  )
    return Response.json(
      { error: "Provide a request ID, quest title and valid optional fields." },
      { status: 400 },
    );
  try {
    const quest = await createQuest({
      requestId: payload.requestId,
      title: payload.title.trim(),
      notes: payload.notes ?? "",
      projectId: payload.projectId ?? null,
      estimateMinutes: payload.estimateMinutes ?? null,
      blockedReason: payload.blockedReason ?? null,
      parentQuestId: payload.parentQuestId ?? null,
      milestoneId: payload.milestoneId ?? null,
      priority: payload.priority,
      targetWindow: payload.targetWindow,
    });
    return Response.json({ quest }, { status: 201 });
  } catch (error) {
    return workspaceMutationError(error);
  }
}
