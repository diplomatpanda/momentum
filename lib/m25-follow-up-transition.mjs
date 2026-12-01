import { createHash } from "node:crypto";

export const M25_FOLLOW_UP_ACTIONS = Object.freeze([
  "snooze",
  "complete",
  "reschedule",
]);
export const M25_FOLLOW_UP_STATUSES = Object.freeze([
  "none",
  "pending",
  "snoozed",
  "completed",
]);
export const M25_FOLLOW_UP_LIST_LIMIT = 25;
export const M25_FOLLOW_UP_LIST_MAX = 50;

const REQUEST_KEYS = new Set([
  "ownerKey",
  "personId",
  "interactionId",
  "requestId",
  "action",
  "expectedVersion",
  "expectedFollowUpOn",
  "expectedSnoozedUntil",
  "requestedFollowUpOn",
  "requestedSnoozedUntil",
  "resultingInteraction",
]);

export class FollowUpTransitionError extends Error {
  constructor(code, message = code) {
    super(message);
    this.name = "FollowUpTransitionError";
    this.code = code;
  }
}

function fail(code, message = code) {
  throw new FollowUpTransitionError(code, message);
}

function object(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail("invalid-input", `${label} must be an object`);
  return value;
}

function requiredText(value, label) {
  if (typeof value !== "string" || value.length === 0)
    fail("invalid-input", `${label} is required`);
  return value;
}

function civilDate(value, label) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    fail("invalid-date", `${label} must be YYYY-MM-DD`);
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  )
    fail("invalid-date", `${label} must be a real civil date`);
  return value;
}

function nullableDate(value, label) {
  return value === null ? null : civilDate(value, label);
}

function timestamp(value, label) {
  if (typeof value !== "string" || !value.trim())
    fail("invalid-input", `${label} is required`);
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()))
    fail("invalid-input", `${label} must be a valid timestamp`);
  return parsed.toISOString();
}

function positiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 1)
    fail("invalid-input", `${label} must be a positive integer`);
  return value;
}

function resultingInteraction(value) {
  if (value === undefined || value === null) return null;
  const result = object(value, "resulting interaction");
  if (
    Object.keys(result).some(
      (key) => !["occurredAt", "summary", "channel"].includes(key),
    )
  )
    fail("invalid-input", "resulting interaction has unsupported fields");
  const occurredAt = timestamp(
    result.occurredAt,
    "resultingInteraction.occurredAt",
  );
  const summary = requiredText(result.summary, "resultingInteraction.summary");
  const channel = requiredText(result.channel, "resultingInteraction.channel");
  if (summary.length > 10000 || channel.length > 80)
    fail("invalid-input", "resulting interaction is too long");
  return { occurredAt, summary, channel };
}

function stableJson(value) {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail("invalid-input", "non-finite number");
    return JSON.stringify(value);
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(",")}}`;
  fail("invalid-input", "unsupported JSON value");
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function checksumText(value) {
  if (value === null) return "-1:";
  return `${Buffer.byteLength(value, "utf8")}:${value}`;
}

function requestShape(input) {
  const value = object(input, "action request");
  if (Object.keys(value).some((key) => !REQUEST_KEYS.has(key)))
    fail("invalid-input", "action request has unsupported fields");
  const action = requiredText(value.action, "action");
  if (!M25_FOLLOW_UP_ACTIONS.includes(action))
    fail("invalid-action", "unsupported follow-up action");
  const result = {
    ownerKey: value.ownerKey ?? "local",
    personId: requiredText(value.personId, "personId"),
    interactionId: requiredText(value.interactionId, "interactionId"),
    requestId: requiredText(value.requestId, "requestId"),
    action,
    expectedVersion: positiveInteger(value.expectedVersion, "expectedVersion"),
    expectedFollowUpOn: nullableDate(
      value.expectedFollowUpOn,
      "expectedFollowUpOn",
    ),
    expectedSnoozedUntil: nullableDate(
      value.expectedSnoozedUntil,
      "expectedSnoozedUntil",
    ),
    requestedFollowUpOn: nullableDate(
      value.requestedFollowUpOn,
      "requestedFollowUpOn",
    ),
    requestedSnoozedUntil: nullableDate(
      value.requestedSnoozedUntil,
      "requestedSnoozedUntil",
    ),
  };
  const linked = resultingInteraction(value.resultingInteraction);
  if (linked !== null) result.resultingInteraction = linked;
  if (result.ownerKey !== "local")
    fail("owner-conflict", "follow-ups are local-owner only");
  if (
    action === "snooze" &&
    (result.requestedSnoozedUntil === null ||
      result.requestedFollowUpOn !== null)
  )
    fail("invalid-action", "snooze requires only requestedSnoozedUntil");
  if (
    action === "reschedule" &&
    (result.requestedFollowUpOn === null ||
      result.requestedSnoozedUntil !== null)
  )
    fail("invalid-action", "reschedule requires only requestedFollowUpOn");
  if (
    action === "complete" &&
    (result.requestedFollowUpOn !== null ||
      result.requestedSnoozedUntil !== null)
  )
    fail("invalid-action", "complete does not accept requested dates");
  if (action !== "complete" && result.resultingInteraction !== undefined)
    fail("invalid-action", "only complete accepts a resulting interaction");
  return result;
}

export function normalizeFollowUpActionRequest(input) {
  return requestShape(input);
}

export function followUpActionPayloadHash(input) {
  return sha256(stableJson(requestShape(input)));
}

function interactionShape(input) {
  const value = object(input, "interaction");
  if (value.ownerKey !== undefined && value.ownerKey !== "local")
    fail("owner-conflict", "follow-ups are local-owner only");
  const status = requiredText(value.followUpStatus, "followUpStatus");
  if (!M25_FOLLOW_UP_STATUSES.includes(status))
    fail("invalid-state", "unsupported follow-up status");
  const interaction = {
    ...value,
    id: requiredText(value.id, "interaction.id"),
    personId: requiredText(value.personId, "interaction.personId"),
    version: positiveInteger(value.version, "interaction.version"),
    followUpStatus: status,
    followUpOn: nullableDate(value.followUpOn, "interaction.followUpOn"),
    followUpSnoozedUntil: nullableDate(
      value.followUpSnoozedUntil,
      "interaction.followUpSnoozedUntil",
    ),
    followUpCompletedAt:
      value.followUpCompletedAt === null
        ? null
        : timestamp(
            value.followUpCompletedAt,
            "interaction.followUpCompletedAt",
          ),
  };
  if (status === "none") {
    if (
      interaction.followUpOn !== null ||
      interaction.followUpSnoozedUntil !== null ||
      interaction.followUpCompletedAt !== null
    )
      fail("invalid-state", "none cannot retain follow-up state");
  } else if (interaction.followUpOn === null) {
    fail("invalid-state", `${status} requires followUpOn`);
  } else if (status === "pending") {
    if (
      interaction.followUpSnoozedUntil !== null ||
      interaction.followUpCompletedAt !== null
    )
      fail("invalid-state", "pending cannot retain snooze or completion state");
  } else if (status === "snoozed") {
    if (
      interaction.followUpSnoozedUntil === null ||
      interaction.followUpCompletedAt !== null
    )
      fail("invalid-state", "snoozed requires only a snooze date");
  } else if (
    interaction.followUpSnoozedUntil !== null ||
    interaction.followUpCompletedAt === null
  ) {
    fail("invalid-state", "completed requires only completion state");
  }
  return interaction;
}

function assertExpectedDates(current, request) {
  if (
    current.followUpOn !== request.expectedFollowUpOn ||
    current.followUpSnoozedUntil !== request.expectedSnoozedUntil
  )
    fail("version-conflict", "follow-up dates changed");
}

export function transitionFollowUp(input) {
  const value = object(input, "transition input");
  const {
    current: rawCurrent,
    currentDate,
    completedAt,
    ...rawRequest
  } = value;
  const request = requestShape(rawRequest);
  const current = interactionShape(rawCurrent);
  if (
    current.personId !== request.personId ||
    current.id !== request.interactionId
  )
    fail("target-conflict", "request target does not match interaction");
  if (current.version !== request.expectedVersion)
    fail("version-conflict", "interaction version changed");
  assertExpectedDates(current, request);
  const today = civilDate(currentDate, "currentDate");
  if (request.action === "complete" && completedAt == null)
    fail("invalid-input", "complete requires completedAt");
  const completion =
    completedAt == null ? null : timestamp(completedAt, "completedAt");
  let next;
  if (request.action === "snooze") {
    if (["none", "completed"].includes(current.followUpStatus))
      fail("not-eligible", "only pending or snoozed follow-ups can be snoozed");
    if (request.requestedSnoozedUntil <= today)
      fail("invalid-date", "snooze date must be after current date");
    next = {
      ...current,
      version: current.version + 1,
      followUpStatus: "snoozed",
      followUpSnoozedUntil: request.requestedSnoozedUntil,
      followUpCompletedAt: null,
    };
  } else if (request.action === "complete") {
    if (["none", "completed"].includes(current.followUpStatus))
      fail(
        "not-eligible",
        "only pending or snoozed follow-ups can be completed",
      );
    next = {
      ...current,
      version: current.version + 1,
      followUpStatus: "completed",
      followUpSnoozedUntil: null,
      followUpCompletedAt: completion,
    };
  } else {
    if (request.requestedFollowUpOn < today)
      fail("invalid-date", "reschedule date cannot be before current date");
    next = {
      ...current,
      version: current.version + 1,
      followUpStatus: "pending",
      followUpOn: request.requestedFollowUpOn,
      followUpSnoozedUntil: null,
      followUpCompletedAt: null,
    };
  }
  return {
    request,
    current,
    next,
    payloadHash: followUpActionPayloadHash(request),
    resultChecksum: followUpResultChecksum(next),
  };
}

export function followUpResultChecksum(input) {
  const value = interactionShape(input);
  const fields = {
    channel: value.channel ?? null,
    followUpCompletedAt: value.followUpCompletedAt,
    followUpOn: value.followUpOn,
    followUpSnoozedUntil: value.followUpSnoozedUntil,
    followUpStatus: value.followUpStatus,
    id: value.id,
    occurredAt:
      value.occurredAt == null
        ? null
        : timestamp(value.occurredAt, "interaction.occurredAt"),
    ownerKey: value.ownerKey ?? "local",
    personId: value.personId,
    sourceItemId: value.sourceItemId ?? null,
    sourceItemVersion:
      value.sourceItemVersion === undefined || value.sourceItemVersion === null
        ? null
        : String(value.sourceItemVersion),
    summary: value.summary ?? null,
    version: String(value.version),
  };
  return sha256(
    Object.keys(fields)
      .sort()
      .map((key) => `${key}=${checksumText(fields[key])}`)
      .join("|"),
  );
}

export function replayFollowUpAction({ record, request, resultSnapshot }) {
  const stored = object(record, "action record");
  const normalized = requestShape(request);
  const payloadHash = followUpActionPayloadHash(normalized);
  if (
    stored.requestId !== normalized.requestId ||
    stored.payloadHash !== payloadHash ||
    stored.personId !== normalized.personId ||
    stored.interactionId !== normalized.interactionId ||
    (stored.ownerKey !== undefined && stored.ownerKey !== normalized.ownerKey)
  )
    fail("request-conflict", "request ID belongs to another action");
  const result = interactionShape(resultSnapshot);
  if (
    result.id !== normalized.interactionId ||
    result.personId !== normalized.personId ||
    (result.ownerKey !== undefined && result.ownerKey !== normalized.ownerKey)
  )
    fail("integrity-failure", "stored follow-up result targets another row");
  if (
    stored.resultingVersion !== result.version ||
    stored.resultChecksum !== followUpResultChecksum(result)
  )
    fail("integrity-failure", "stored follow-up result does not verify");
  return { replayed: true, result, record: stored };
}

function bucket(row, today) {
  if (row.followUpOn < today) return "overdue";
  if (row.followUpOn === today) return "today";
  return "upcoming";
}

function actionSafe(row, rowBucket) {
  return {
    id: row.id,
    personId: row.personId,
    version: row.version,
    followUpStatus: row.followUpStatus,
    followUpOn: row.followUpOn,
    followUpSnoozedUntil: row.followUpSnoozedUntil,
    followUpCompletedAt: row.followUpCompletedAt,
    bucket: rowBucket,
  };
}

export function listFollowUps(
  rows,
  { view = "all", currentDate, limit = M25_FOLLOW_UP_LIST_LIMIT } = {},
) {
  if (!Array.isArray(rows))
    fail("invalid-input", "follow-up rows must be an array");
  if (!["all", "overdue", "today", "upcoming"].includes(view))
    fail("invalid-input", "unsupported follow-up view");
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > M25_FOLLOW_UP_LIST_MAX
  )
    fail("invalid-input", "follow-up limit is outside its bound");
  const today = civilDate(currentDate, "currentDate");
  return rows
    .map((row) => {
      const normalized = interactionShape(row);
      if ((normalized.ownerKey ?? "local") !== "local")
        fail("owner-conflict", "follow-ups are local-owner only");
      return normalized;
    })
    .filter((row) => {
      if (["none", "completed"].includes(row.followUpStatus)) return false;
      if (row.followUpStatus === "snoozed" && row.followUpSnoozedUntil > today)
        return false;
      return view === "all" || bucket(row, today) === view;
    })
    .map((row) => ({ row, bucket: bucket(row, today) }))
    .sort(
      (left, right) =>
        ["overdue", "today", "upcoming"].indexOf(left.bucket) -
          ["overdue", "today", "upcoming"].indexOf(right.bucket) ||
        left.row.followUpOn.localeCompare(right.row.followUpOn) ||
        left.row.personId.localeCompare(right.row.personId) ||
        left.row.id.localeCompare(right.row.id),
    )
    .slice(0, limit)
    .map(({ row, bucket: rowBucket }) => actionSafe(row, rowBucket));
}
