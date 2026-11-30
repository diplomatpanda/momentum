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
import { normalizeFollowUpActionRequest } from "../m25-follow-up-transition.mjs";

export const MAX_INTERACTION_JSON_BYTES = 64 * 1024;
const CREATE_INTERACTION_KEYS = new Set([
  "requestId",
  "occurredAt",
  "summary",
  "channel",
  "followUpOn",
  "sourceItemId",
  "sourceItemVersion",
  "provenance",
]);
const UPDATE_INTERACTION_KEYS = new Set([
  "version",
  "occurredAt",
  "summary",
  "channel",
  "followUpOn",
  "sourceItemId",
  "sourceItemVersion",
  "provenance",
]);
const CREATE_RELATIONSHIP_KEYS = new Set([
  "requestId",
  "targetKind",
  "targetId",
]);
const REMOVE_RELATIONSHIP_KEYS = new Set(["requestId", "version"]);
const PROVENANCE_KEYS = new Set([
  "fieldName",
  "fieldKey",
  "sourceItemId",
  "sourceItemVersion",
  "sourceLocator",
  "importBatchKey",
]);

export class InteractionJsonTooLargeError extends Error {
  readonly status = 413;
}

export async function readBoundedJsonBody(request: Request): Promise<unknown> {
  const declared = request.headers.get("content-length");
  if (
    declared &&
    Number.isFinite(Number(declared)) &&
    Number(declared) > MAX_INTERACTION_JSON_BYTES
  )
    throw new InteractionJsonTooLargeError("Request body is too large.");
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_INTERACTION_JSON_BYTES) {
        await reader.cancel();
        throw new InteractionJsonTooLargeError("Request body is too large.");
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    return null;
  }
}

const PROVENANCE_FIELDS = new Set([
  "occurred_at",
  "summary",
  "channel",
  "follow_up_on",
  "source_item_id",
]);
const FOLLOW_UP_KEYS = new Set([
  "requestId",
  "action",
  "version",
  "expectedFollowUpOn",
  "expectedSnoozedUntil",
  "until",
  "followUpOn",
  "resultingInteraction",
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

export function parseFollowUpAction(value: unknown) {
  const payload = record(value);
  if (
    !payload ||
    !onlyKeys(payload, FOLLOW_UP_KEYS) ||
    !isItemId(payload.requestId) ||
    !Number.isSafeInteger(payload.version) ||
    Number(payload.version) < 1 ||
    typeof payload.action !== "string" ||
    !Object.hasOwn(payload, "expectedFollowUpOn") ||
    !Object.hasOwn(payload, "expectedSnoozedUntil") ||
    (payload.action !== "reschedule" && payload.followUpOn != null) ||
    (payload.action !== "snooze" && payload.until != null) ||
    (payload.resultingInteraction !== undefined &&
      payload.resultingInteraction !== null &&
      payload.action !== "complete")
  )
    return null;
  try {
    const normalized = normalizeFollowUpActionRequest({
      ownerKey: "local",
      personId: "route-person",
      interactionId: "route-interaction",
      requestId: payload.requestId,
      action: payload.action,
      expectedVersion: Number(payload.version),
      expectedFollowUpOn: payload.expectedFollowUpOn ?? null,
      expectedSnoozedUntil: payload.expectedSnoozedUntil ?? null,
      requestedFollowUpOn:
        payload.action === "reschedule" ? (payload.followUpOn ?? null) : null,
      requestedSnoozedUntil:
        payload.action === "snooze" ? (payload.until ?? null) : null,
      resultingInteraction: payload.resultingInteraction ?? null,
    });
    return {
      requestId: normalized.requestId,
      version: normalized.expectedVersion,
      expectedFollowUpOn: normalized.expectedFollowUpOn,
      expectedSnoozedUntil: normalized.expectedSnoozedUntil,
      action: normalized.action,
      until: normalized.requestedSnoozedUntil,
      followUpOn: normalized.requestedFollowUpOn,
      resultingInteraction: normalized.resultingInteraction,
    };
  } catch {
    return null;
  }
}

function onlyKeys(value: Record<string, unknown>, allowed: Set<string>) {
  return Object.keys(value).every((key) => allowed.has(key));
}

function provenance(value: unknown): InteractionProvenanceInput[] | null {
  if (!Array.isArray(value) || value.length > 100) return null;
  const result: InteractionProvenanceInput[] = [];
  for (const item of value) {
    const source = record(item);
    if (
      !source ||
      !onlyKeys(source, PROVENANCE_KEYS) ||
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
        typeof source.importBatchKey !== "string") ||
      (typeof source.fieldKey === "string" && source.fieldKey.length > 200) ||
      (typeof source.sourceLocator === "string" &&
        source.sourceLocator.length > 500) ||
      (typeof source.importBatchKey === "string" &&
        source.importBatchKey.length > 200)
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
    !onlyKeys(payload, CREATE_INTERACTION_KEYS) ||
    !isItemId(payload.requestId) ||
    typeof payload.occurredAt !== "string" ||
    typeof payload.summary !== "string" ||
    !payload.summary.trim() ||
    payload.summary.length > 10000 ||
    typeof payload.channel !== "string" ||
    !payload.channel.trim() ||
    payload.channel.length > 80 ||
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
    !onlyKeys(payload, UPDATE_INTERACTION_KEYS) ||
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
  if (typeof payload.summary === "string" && payload.summary.length > 10000)
    return null;
  if (typeof payload.channel === "string" && payload.channel.length > 80)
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
    !onlyKeys(payload, CREATE_RELATIONSHIP_KEYS) ||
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
    !onlyKeys(payload, REMOVE_RELATIONSHIP_KEYS) ||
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
    error instanceof InteractionConflictError ||
    error instanceof InteractionJsonTooLargeError
  )
    return Response.json({ error: error.message }, { status: error.status });
  return mutationError(error, "library");
}
