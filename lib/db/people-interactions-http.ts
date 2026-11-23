import {
  InteractionConflictError,
  InteractionInputError,
  type CreateInteractionInput,
  type CreateRelationshipInput,
  type InteractionProvenanceInput,
  type RelationshipTargetKind,
  type UpdateInteractionInput,
} from "./people-interactions";
import { isItemId, mutationError } from "./http";

const PROVENANCE_FIELDS = new Set([
  "occurred_at",
  "summary",
  "channel",
  "follow_up_on",
  "source_item_id",
]);
const TARGET_KINDS = new Set<RelationshipTargetKind>([
  "library",
  "project",
  "quest",
]);

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function provenance(value: unknown): InteractionProvenanceInput[] | null {
  if (!Array.isArray(value)) return null;
  const result: InteractionProvenanceInput[] = [];
  for (const item of value) {
    const source = record(item);
    if (
      !source ||
      typeof source.fieldName !== "string" ||
      !PROVENANCE_FIELDS.has(source.fieldName) ||
      !isItemId(source.sourceItemId) ||
      !Number.isInteger(source.sourceItemVersion) ||
      Number(source.sourceItemVersion) < 1 ||
      (source.fieldKey !== undefined &&
        source.fieldKey !== null &&
        typeof source.fieldKey !== "string") ||
      (source.sourceLocator !== undefined &&
        source.sourceLocator !== null &&
        typeof source.sourceLocator !== "string") ||
      (source.importBatchKey !== undefined &&
        source.importBatchKey !== null &&
        typeof source.importBatchKey !== "string")
    )
      return null;
    result.push({
      fieldName: source.fieldName as InteractionProvenanceInput["fieldName"],
      sourceItemId: source.sourceItemId,
      sourceItemVersion: Number(source.sourceItemVersion),
      ...(source.fieldKey === undefined
        ? {}
        : { fieldKey: source.fieldKey as string | null }),
      ...(source.sourceLocator === undefined
        ? {}
        : { sourceLocator: source.sourceLocator as string | undefined }),
      ...(source.importBatchKey === undefined
        ? {}
        : { importBatchKey: source.importBatchKey as string | null }),
    });
  }
  return result;
}

function sourceFields(value: Record<string, unknown>) {
  const hasId = Object.hasOwn(value, "sourceItemId");
  const hasVersion = Object.hasOwn(value, "sourceItemVersion");
  if (!hasId && !hasVersion) return {};
  if (hasId !== hasVersion) return null;
  if (
    (value.sourceItemId !== null && !isItemId(value.sourceItemId)) ||
    (value.sourceItemVersion !== null &&
      (!Number.isInteger(value.sourceItemVersion) ||
        Number(value.sourceItemVersion) < 1))
  )
    return null;
  return {
    sourceItemId: value.sourceItemId as string | null,
    sourceItemVersion: value.sourceItemVersion as number | null,
  };
}

function optionalText(value: unknown) {
  return value === undefined || value === null || typeof value === "string";
}

export function parseCreateInteraction(
  value: unknown,
): Omit<CreateInteractionInput, "personId"> | null {
  const payload = record(value);
  if (
    !payload ||
    !isItemId(payload.requestId) ||
    typeof payload.occurredAt !== "string" ||
    typeof payload.summary !== "string" ||
    !payload.summary.trim() ||
    typeof payload.channel !== "string" ||
    !payload.channel.trim() ||
    (payload.followUpOn !== undefined &&
      payload.followUpOn !== null &&
      typeof payload.followUpOn !== "string") ||
    !optionalText(payload.followUpOn)
  )
    return null;
  const source = sourceFields(payload);
  if (source === null) return null;
  let sources: InteractionProvenanceInput[] | undefined;
  if (payload.provenance !== undefined) {
    const parsed = provenance(payload.provenance);
    if (parsed === null) return null;
    sources = parsed;
  }
  return {
    requestId: payload.requestId,
    occurredAt: payload.occurredAt,
    summary: payload.summary,
    channel: payload.channel,
    ...(payload.followUpOn === undefined
      ? {}
      : { followUpOn: payload.followUpOn as string | null }),
    ...source,
    ...(sources === undefined ? {} : { provenance: sources }),
  };
}

export function parseUpdateInteraction(
  value: unknown,
): UpdateInteractionInput | null {
  const payload = record(value);
  if (
    !payload ||
    !Number.isInteger(payload.version) ||
    Number(payload.version) < 1
  )
    return null;
  for (const key of ["occurredAt", "summary", "channel"]) {
    if (payload[key] !== undefined && typeof payload[key] !== "string")
      return null;
  }
  if (payload.summary !== undefined && !String(payload.summary).trim())
    return null;
  if (
    (payload.followUpOn !== undefined &&
      payload.followUpOn !== null &&
      typeof payload.followUpOn !== "string") ||
    !optionalText(payload.followUpOn)
  )
    return null;
  const source = sourceFields(payload);
  if (source === null) return null;
  let sources: InteractionProvenanceInput[] | undefined;
  if (payload.provenance !== undefined) {
    const parsed = provenance(payload.provenance);
    if (parsed === null) return null;
    sources = parsed;
  }
  return {
    version: Number(payload.version),
    ...(payload.occurredAt === undefined
      ? {}
      : { occurredAt: payload.occurredAt as string }),
    ...(payload.summary === undefined
      ? {}
      : { summary: payload.summary as string }),
    ...(payload.channel === undefined
      ? {}
      : { channel: payload.channel as string }),
    ...(payload.followUpOn === undefined
      ? {}
      : { followUpOn: payload.followUpOn as string | null }),
    ...source,
    ...(sources === undefined ? {} : { provenance: sources }),
  };
}

export function parseCreateRelationship(
  value: unknown,
): Omit<CreateRelationshipInput, "personId"> | null {
  const payload = record(value);
  if (
    !payload ||
    !isItemId(payload.requestId) ||
    typeof payload.targetKind !== "string" ||
    !TARGET_KINDS.has(payload.targetKind as RelationshipTargetKind) ||
    !isItemId(payload.targetId)
  )
    return null;
  return {
    requestId: payload.requestId,
    targetKind: payload.targetKind as RelationshipTargetKind,
    targetId: payload.targetId,
  };
}

export function parseRemoveRelationship(value: unknown) {
  const payload = record(value);
  if (
    !payload ||
    !isItemId(payload.requestId) ||
    !Number.isInteger(payload.version) ||
    Number(payload.version) < 1
  )
    return null;
  return { requestId: payload.requestId, version: Number(payload.version) };
}

export function interactionError(error: unknown) {
  if (
    error instanceof InteractionInputError ||
    error instanceof InteractionConflictError
  )
    return Response.json({ error: error.message }, { status: error.status });
  return mutationError(error, "library");
}
