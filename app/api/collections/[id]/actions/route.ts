import { notFound } from "next/navigation";
import {
  isItemId,
  readBoundedJson,
  rejectCrossOriginWrite,
  workspaceMutationError,
} from "../../../../../lib/db/http";
import { mutateReviewCollection } from "../../../../../lib/db/review-collections";
import type { ReviewCollectionDecision } from "../../../../../lib/collections";

export const dynamic = "force-dynamic";
const MAX_BODY_BYTES = 128 * 1024;

const actions = [
  "add",
  "remove",
  "reorder",
  "decision",
  "archive",
  "restore",
] as const;
type Action = (typeof actions)[number];
const decisions = ["pending", "accepted", "deferred", "dismissed"] as const;

function isAction(value: unknown): value is Action {
  return typeof value === "string" && actions.includes(value as Action);
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const { id } = await params;
  if (!isItemId(id)) notFound();
  const body = await readBoundedJson(request, MAX_BODY_BYTES);
  if (body.tooLarge)
    return Response.json(
      { error: "Collection action request is too large." },
      { status: 413 },
    );
  const payload = body.payload as Record<string, unknown> | null;
  if (
    !payload ||
    !isItemId(payload.requestId) ||
    !isAction(payload.action) ||
    !Number.isSafeInteger(payload.collectionVersion)
  )
    return Response.json(
      { error: "Provide a request ID, action, and collection version." },
      { status: 400 },
    );
  if (
    payload.action === "add" ||
    payload.action === "remove" ||
    payload.action === "decision"
      ? !isItemId(payload.itemId)
      : false
  )
    return Response.json(
      { error: "Provide a valid Library item ID." },
      { status: 400 },
    );
  if (
    payload.action === "reorder" &&
    (!Array.isArray(payload.orderedItemIds) ||
      !payload.orderedItemIds.every(isItemId))
  )
    return Response.json(
      { error: "Provide the complete collection order." },
      { status: 400 },
    );
  if (
    payload.action === "decision" &&
    (!decisions.includes(payload.decision as (typeof decisions)[number]) ||
      !Number.isSafeInteger(payload.memberVersion) ||
      !Number.isSafeInteger(payload.itemVersion))
  )
    return Response.json(
      { error: "Provide the decision and current versions." },
      { status: 400 },
    );
  if (payload.action === "add" && !Number.isSafeInteger(payload.itemVersion))
    return Response.json(
      { error: "Provide the current Library item version." },
      { status: 400 },
    );
  if (
    payload.action === "remove" &&
    !Number.isSafeInteger(payload.memberVersion)
  )
    return Response.json(
      { error: "Provide the current member version." },
      { status: 400 },
    );
  try {
    const result = await mutateReviewCollection({
      collectionId: id,
      requestId: payload.requestId as string,
      action: payload.action,
      collectionVersion: payload.collectionVersion as number,
      itemId: payload.itemId as string | undefined,
      itemVersion: payload.itemVersion as number | undefined,
      memberVersion: payload.memberVersion as number | undefined,
      position: payload.position as number | undefined,
      orderedItemIds: payload.orderedItemIds as string[] | undefined,
      decision: payload.decision as ReviewCollectionDecision | undefined,
    });
    return Response.json(result);
  } catch (error) {
    return workspaceMutationError(error);
  }
}
