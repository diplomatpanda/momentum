import { createHash } from "node:crypto";
import { withOfflineTransaction } from "./client";
import { getOfflineRecord } from "./offline-feed";
import { isItemId } from "./http";
import { dispatchOfflineCommand } from "./offline-command-routes";
import {
  isFields,
  normalizedJson,
  offlineConflict,
  type OfflineCommand,
  type OfflineResult,
  type OperationRecord,
} from "../offline-operation";
import { WorkspaceError } from "../workspace";
import { rebaseLegacyWeeklyKey } from "../weekly-shortlist";

const domains: Record<string, string> = {
  project_area: "area",
  project: "project",
  quest_group: "quest",
  quest: "task",
  library: "library",
  person: "person",
  review_collection: "collection",
  weekly_week: "week",
  prompt: "prompt",
  product_workflow: "workflow",
  habit: "habit",
  habit_check_in: "habit_check_in",
  recurring_task: "recurring_task",
  recurring_task_occurrence: "recurring_task_occurrence",
};
const actions = new Set([
  "create",
  "update",
  "archive",
  "restore",
  "reorder",
  "convert",
  "add",
  "remove",
  "start",
  "complete",
]);
export function readOfflineCommand(input: unknown): OfflineCommand | null {
  if (
    !isFields(input) ||
    !isItemId(input.requestId) ||
    typeof input.kind !== "string" ||
    !Object.hasOwn(domains, input.kind) ||
    typeof input.action !== "string" ||
    !actions.has(input.action) ||
    typeof input.id !== "string" ||
    !(input.kind === "weekly_week"
      ? /^\d{4}-\d{2}-\d{2}$/.test(input.id)
      : input.kind === "prompt"
        ? /^[a-zA-Z0-9:_-]{1,150}$/.test(input.id)
        : isItemId(input.id)) ||
    !Number.isSafeInteger(input.baseVersion) ||
    Number(input.baseVersion) < 0 ||
    (input.action === "create" &&
      (input.baseVersion !== 0 || !isItemId(input.id))) ||
    (input.base != null && !isFields(input.base)) ||
    (input.changes != null && !isFields(input.changes)) ||
    (input.dependencies !== undefined &&
      (!Array.isArray(input.dependencies) ||
        input.dependencies.length > 128 ||
        !input.dependencies.every(isItemId) ||
        input.dependencies.includes(input.requestId))) ||
    (input.restoreGeneration !== undefined &&
      !isItemId(input.restoreGeneration))
  )
    return null;
  const base = isFields(input.base) ? input.base : {};
  return {
    requestId: input.requestId,
    kind: input.kind,
    id: input.id,
    action: input.action,
    baseVersion: Number(input.baseVersion),
    base,
    changes: isFields(input.changes) ? input.changes : {},
    dependencies: (input.dependencies ?? []) as string[],
    ...(typeof input.restoreGeneration === "string"
      ? { restoreGeneration: input.restoreGeneration }
      : {}),
  };
}

class CommandError extends Error {
  constructor(
    readonly status: OfflineResult["status"],
    message: string,
    readonly record?: OperationRecord,
  ) {
    super(message);
  }
}

export class OfflineEpochChanged extends Error {}
export class OfflineRestoreGenerationChanged extends Error {}

export async function applyOfflineCommand(
  op: OfflineCommand,
  epoch: string,
): Promise<OfflineResult> {
  const { restoreGeneration: queuedGeneration, ...operation } = op;
  const { requestId } = operation;
  const effectiveOperation =
    operation.kind === "weekly_week"
      ? {
          ...operation,
          id: rebaseLegacyWeeklyKey(operation.id),
          base: rebaseWeeklyFields(operation.base),
          changes: rebaseWeeklyFields(operation.changes),
        }
      : operation;
  const digest = createHash("sha256")
    .update(normalizedJson(operation))
    .digest("hex");
  const domain = domains[op.kind];
  try {
    return await withOfflineTransaction(
      op.action === "create"
        ? { kind: domain, id: op.id, requestId }
        : undefined,
      async (sql) => {
        const [state] = await sql`
          SELECT epoch, restore_generation
          FROM offline_sync_state
          WHERE id=TRUE`;
        if (state?.epoch !== epoch) throw new OfflineEpochChanged();
        const restoreGeneration = state?.restore_generation
          ? String(state.restore_generation)
          : null;
        if (restoreGeneration && queuedGeneration !== restoreGeneration)
          throw new OfflineRestoreGenerationChanged();
        await sql`SELECT pg_advisory_xact_lock(hashtextextended(${"offline:" + requestId},0))`;
        const [receipt] =
          await sql`SELECT operation_hash,result FROM offline_operation_receipts WHERE owner_key='local' AND request_id=${requestId}`;
        if (receipt && receipt.operation_hash !== digest)
          throw new CommandError(
            "blocked",
            "This request ID was already used for a different change.",
          );
        async function readRecord(): Promise<OperationRecord | null> {
          const row = await getOfflineRecord(
            sql,
            effectiveOperation.kind,
            effectiveOperation.id,
          );
          return row?.data ? { ...row, data: row.data } : null;
        }
        const current = await readRecord();
        if (receipt)
          return {
            requestId,
            status: "applied",
            ...(current && { record: current }),
            ...(receipt.result.runId && { runId: receipt.result.runId }),
          };
        if (op.dependencies?.length) {
          const rows =
            await sql`SELECT request_id FROM offline_operation_receipts WHERE owner_key='local' AND request_id IN ${sql(op.dependencies)}`;
          if (rows.length !== new Set(op.dependencies).size)
            throw new CommandError(
              "retry",
              "Waiting for a related change to sync.",
            );
        }
        if (op.action === "create" && current)
          throw new CommandError(
            "conflict",
            "Another record already uses this ID.",
            current,
          );
        if (
          op.action !== "create" &&
          !current &&
          !(
            domain === "week" &&
            op.action === "reorder" &&
            op.baseVersion === 0
          )
        )
          throw new CommandError(
            "conflict",
            "This record was removed or is no longer available.",
          );
        if (op.action === "start")
          throw new CommandError(
            "conflict",
            "Open the task online to review its Generalist assignment.",
            current ?? undefined,
          );
        if (current && offlineConflict(effectiveOperation, current))
          throw new CommandError(
            "conflict",
            "The same item changed on another device.",
            current,
          );
        const response = await dispatchOfflineCommand(
          { ...effectiveOperation, kind: domain },
          current,
        );
        if (!response.ok) {
          const body = await response.json().catch(() => null);
          throw new CommandError(
            response.status === 409 || response.status === 404
              ? "conflict"
              : response.status >= 500 || response.status === 429
                ? "retry"
                : "blocked",
            typeof body?.error === "string"
              ? body.error
              : "The workspace could not apply this change.",
            current ?? undefined,
          );
        }
        const record = await readRecord();
        if (!record && op.action === "create")
          throw new CommandError(
            "blocked",
            "The create request did not produce the expected canonical ID.",
          );
        await sql`INSERT INTO offline_operation_receipts (owner_key,request_id,operation_hash,result)
        VALUES ('local',${requestId},${digest},'{}'::jsonb)`;
        return {
          requestId,
          status: "applied",
          ...(record && { record }),
        };
      },
    );
  } catch (error) {
    if (
      error instanceof OfflineEpochChanged ||
      error instanceof OfflineRestoreGenerationChanged
    )
      throw error;
    if (error instanceof CommandError)
      return {
        requestId,
        status: error.status,
        message: error.message,
        ...(error.record && { record: error.record }),
      };
    if (error instanceof WorkspaceError)
      return {
        requestId,
        status:
          error.status === 429
            ? "retry"
            : error.status === 409
              ? "conflict"
              : "blocked",
        message: error.message,
      };
    return {
      requestId,
      status: "retry",
      message: "The change is still on this device. Sync will retry.",
    };
  }
}

function rebaseWeeklyFields(fields: OfflineCommand["base"]) {
  return typeof fields.weekStart === "string"
    ? { ...fields, weekStart: rebaseLegacyWeeklyKey(fields.weekStart) }
    : fields;
}
