import {
  digestData,
  collectDigest,
  handoffChoices,
  isWorkflowKind,
  listActivity,
  listWorkflows,
  outcomeSummary,
  presentationData,
  recordActivity,
  saveWorkflow,
  sourceImpactChoices,
  verifiedBackups,
  weeklyCloseoutData,
  workSessionChoices,
} from "../../../../lib/db/product-workflows";
import { createContentItem } from "../../../../lib/db/library";
import {getDb} from "../../../../lib/db/client";
import {convertScratchItem} from "../../../../lib/db/scratch";
import {addWeeklyItem,getWeeklyShortlist} from "../../../../lib/db/weekly-shortlist";
import {currentWorkspaceWeek} from "../../../../lib/weekly-shortlist";
import {scratchTag} from "../../../../lib/library-kinds";
import {WorkspaceError} from "../../../../lib/workspace";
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
    if (kind === "activity")
      return Response.json({ events: await listActivity() });
    if (kind === "recovery")
      return Response.json({ backups: await verifiedBackups() });
    if (!isWorkflowKind(kind))
      return Response.json({ error: "Unknown workflow." }, { status: 404 });
    const url = new URL(request.url);
    let data: Record<string, unknown> = {};
    if (kind === "weekly-closeout")
      data = await weeklyCloseoutData(
        url.searchParams.get("weekStart") ?? undefined,
      );
    if (kind === "work-session")
      data = {
        weekStart: url.searchParams.get("weekStart"),
        choices: await workSessionChoices(
          url.searchParams.get("weekStart") ?? undefined,
        ),
      };
    if (kind === "handoff") data = { projects: await handoffChoices() };
    if (kind === "source-impact")
      data = {
        choices: await sourceImpactChoices(
          url.searchParams.get("itemId") ?? undefined,
        ),
      };
    if (kind === "outcomes") data = { summary: await outcomeSummary() };
    if (kind === "review-digest") data = await digestData();
    if (kind === "presentation") data = await presentationData();
    return Response.json(
      { workflows: await listWorkflows(kind), ...data },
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
  if (kind === "recovery") {
    const body = await readBoundedJson(request, 64 * 1024);
    const value = body.payload as Record<string, unknown> | null;
    const checksum = typeof value?.checksum === "string" ? value.checksum : "";
    if (
      body.tooLarge ||
      !value ||
      value.verified !== true ||
      !isItemId(value.requestId) ||
      typeof value.backupLabel !== "string" ||
      value.backupLabel.trim().length === 0 ||
      !/^[0-9a-f]{64}$/i.test(checksum) ||
      typeof value.capturedAt !== "string" ||
      typeof value.verifier !== "string" ||
      value.verifier.trim().length === 0
    )
      return Response.json(
        {
          error:
            "Only a verified receipt with a SHA-256 checksum can be recorded.",
        },
        { status: 400 },
      );
    try {
      const receipt = await createVerifiedBackupReceipt({
        requestId: value.requestId,
        backupLabel: value.backupLabel.trim().slice(0, 200),
        checksum,
        capturedAt: value.capturedAt,
        restoredAt:
          typeof value.restoredAt === "string" ? value.restoredAt : null,
        included:
          value.included && typeof value.included === "object"
            ? (value.included as Record<string, unknown>)
            : {},
        verifier: value.verifier.trim().slice(0, 120),
      });
      return Response.json({ receipt }, { status: 201 });
    } catch {
      return Response.json(
        { error: "The verified receipt could not be saved." },
        { status: 503 },
      );
    }
  }
  if (!isWorkflowKind(kind))
    return Response.json({ error: "Unknown workflow." }, { status: 404 });
  const body = await readBoundedJson(request, 256 * 1024);
  if (body.tooLarge || !body.payload || typeof body.payload !== "object")
    return Response.json(
      { error: "Send a bounded JSON workflow update." },
      { status: 400 },
    );
  const value = body.payload as Record<string, unknown>;
  if (
    !isItemId(value.requestId) ||
    !value.payload ||
    typeof value.payload !== "object"
  )
    return Response.json(
      { error: "Provide a request ID and workflow payload." },
      { status: 400 },
    );
  try {
    const workflowPayload = value.payload as Record<string, unknown>;
    if (kind === "review-digest" && value.status === "collected") {
      const schedule = workflowPayload.schedule;
      const dueKey = workflowPayload.dueKey;
      if (
        !schedule ||
        typeof schedule !== "object" ||
        typeof (schedule as Record<string, unknown>).enabled !== "boolean" ||
        typeof (schedule as Record<string, unknown>).time !== "string" ||
        typeof dueKey !== "string"
      )
        return Response.json(
          { error: "Provide a schedule and due key to collect the digest." },
          { status: 400 },
        );
      const result = await collectDigest({
        requestId: value.requestId,
        dueKey,
        schedule: {
          enabled: (schedule as Record<string, unknown>).enabled as boolean,
          time: (schedule as Record<string, unknown>).time as string,
        },
      });
      if (result.collected)
        await recordActivity({
          eventKind: "review-digest.collected",
          subjectType: "workflow",
          subjectId: result.workflow.id,
          summary: `review digest collected for ${dueKey}`,
          metadata: { dueKey },
        });
      return Response.json(result, { status: result.collected ? 201 : 200 });
    }
    if (kind === "getting-started" && value.status !== "dismissed") {
      const { thought, captureRequestId, step } = workflowPayload;
      const stepNumber = Number(step);
      if (
        typeof thought !== "string" ||
        !thought.trim() ||
        !isItemId(captureRequestId) ||
        (workflowPayload.sourceId !== undefined &&
          !isItemId(workflowPayload.sourceId)) ||
        (workflowPayload.taskId !== undefined &&
          !isItemId(workflowPayload.taskId)) ||
        ![1, 2, 3].includes(stepNumber)
      )
        return Response.json(
          { error: "Enter a thought and a valid guide step." },
          { status: 400 },
        );

      if (stepNumber > 1) {
        let sourceId =
          typeof workflowPayload.sourceId === "string"
            ? workflowPayload.sourceId
            : "";
        if (!sourceId) {
          const captured = await createContentItem({
            text: thought.trim(),
            requestId: captureRequestId,
            context: "Created from the first workflow guide.",
            tags: [scratchTag],
          });
          if (!captured)
            throw new WorkspaceError(
              "This capture ID already belongs to another thought.",
              409,
            );
          sourceId = captured.item.id;
          workflowPayload.sourceId = sourceId;
        }

        if (stepNumber === 3) {
          const { sql } = getDb();
          let taskId =
            typeof workflowPayload.taskId === "string"
              ? workflowPayload.taskId
              : "";
          if (!taskId) {
            const [existing] = await sql`
              SELECT id FROM quests
              WHERE owner_key='local' AND source_item_id=${sourceId}
              LIMIT 1
            `;
            if (existing) {
              taskId = String(existing.id);
            } else {
              const [source] = await sql`
                SELECT version, tags, status FROM content_items
                WHERE owner_key='local' AND id=${sourceId}
              `;
              if (
                !source ||
                source.status !== "active" ||
                !(source.tags as string[]).includes(scratchTag)
              )
                throw new WorkspaceError(
                  "This capture changed before it could become a task.",
                  409,
                );
              taskId = (
                await convertScratchItem({
                  itemId: sourceId,
                  version: Number(source.version),
                  target: "task",
                })
              ).id;
            }
            workflowPayload.taskId = taskId;
          }
          if (value.status === "complete") {
            const weekStart = currentWorkspaceWeek();
            const { week } = await getWeeklyShortlist(weekStart);
            const added = await addWeeklyItem({
              item: { kind: "task", id: taskId },
              weekStart,
              current: true,
              expectedVersion: week.version,
            });
            if (added.conflict)
              throw new WorkspaceError(
                "This Week changed. Try adding the task again.",
                409,
              );
          }
        }
      }
    }
    const result = await saveWorkflow({
      kind,
      requestId: value.requestId,
      payload: workflowPayload,
      status:
        typeof value.status === "string" ? value.status.slice(0, 32) : "draft",
      expectedVersion:
        typeof value.expectedVersion === "number"
          ? value.expectedVersion
          : undefined,
    });
    if (result.changed !== false)
      await recordActivity({
        eventKind: `${kind}.updated`,
        subjectType: "workflow",
        subjectId: result.workflow.id,
        summary: `${kind.replaceAll("-", " ")} updated`,
        metadata: { status: result.workflow.status },
      });
    return Response.json(result, { status: result.created ? 201 : 200 });
  } catch (error) {
    if(error instanceof WorkspaceError)return Response.json({error:error.message},{status:error.status});
    return Response.json({error:"The workflow could not be saved. Retry with your current selection."},{status:503});
  }
}
