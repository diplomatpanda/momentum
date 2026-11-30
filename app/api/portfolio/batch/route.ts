import {
  applyPortfolioBatch,
  PortfolioBatchError,
} from "../../../../lib/db/portfolio-batch";
import {
  isItemId,
  mutationError,
  readJsonBody,
  rejectCrossOriginWrite,
} from "../../../../lib/db/http";
import { isPriority, isTargetWindow } from "../../../../lib/portfolio";
import { QUEST_STATUSES } from "../../../../lib/workspace";

export const dynamic = "force-dynamic";

function validPatch(kind: unknown, patch: unknown) {
  if (!patch || typeof patch !== "object") return false;
  const value = patch as Record<string, unknown>;
  const keys = Object.keys(value);
  if (
    !keys.length ||
    keys.some((key) => !["status", "priority", "targetWindow"].includes(key))
  )
    return false;
  if (kind === "project" && value.status !== undefined) return false;
  if (
    value.status !== undefined &&
    !QUEST_STATUSES.includes(value.status as (typeof QUEST_STATUSES)[number])
  )
    return false;
  if (value.priority !== undefined && !isPriority(value.priority)) return false;
  if (value.targetWindow !== undefined && !isTargetWindow(value.targetWindow))
    return false;
  return true;
}

function validPayload(
  value: unknown,
): value is { requestId: string; operations: Array<Record<string, unknown>> } {
  if (!value || typeof value !== "object") return false;
  const payload = value as Record<string, unknown>;
  if (
    !isItemId(payload.requestId) ||
    !Array.isArray(payload.operations) ||
    payload.operations.length === 0
  )
    return false;
  const targets = new Set<string>();
  return payload.operations.every((operation) => {
    if (!operation || typeof operation !== "object") return false;
    const row = operation as Record<string, unknown>;
    const targetKey = `${String(row.kind)}:${String(row.id)}`;
    if (targets.has(targetKey)) return false;
    targets.add(targetKey);
    return (
      (row.kind === "project" || row.kind === "quest") &&
      isItemId(row.id) &&
      Number.isInteger(row.version) &&
      Number(row.version) > 0 &&
      validPatch(row.kind, row.patch)
    );
  });
}

export async function POST(request: Request) {
  const denied = rejectCrossOriginWrite(request);
  if (denied) return denied;
  const payload = await readJsonBody(request, 8 * 1024 * 1024);
  if (payload instanceof Response) return payload;
  if (!validPayload(payload))
    return Response.json(
      {
        error:
          "Provide a non-empty portfolio batch with valid versions and fields.",
      },
      { status: 400 },
    );
  const operations = payload.operations.map((operation) => ({
    kind: operation.kind as "project" | "quest",
    id: String(operation.id),
    version: Number(operation.version),
    patch: operation.patch as {
      status?: never;
      priority?: 0 | 1 | 2 | 3 | 4;
      targetWindow?: { start: string | null; end: string | null };
    },
  }));
  try {
    const result = await applyPortfolioBatch({
      requestId: payload.requestId,
      operations,
    });
    return Response.json(result.result, { status: result.status });
  } catch (error) {
    if (
      error instanceof PortfolioBatchError &&
      error.reason === "request_reuse_mismatch"
    )
      return Response.json(
        { error: error.message, reason: error.reason },
        { status: 409 },
      );
    if (error instanceof PortfolioBatchError)
      return Response.json({ error: error.message }, { status: error.status });
    return mutationError(error, "workspace");
  }
}
