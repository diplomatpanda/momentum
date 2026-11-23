import { createHash } from "node:crypto";
import { generatedRecurrenceRequestId } from "../lib/recurrence-generated-request.mjs";

export const RECURRENCE_PROFILE_FORMAT = "momentum-recurrence-recovery";
export const RECURRENCE_PROFILE_VERSION = 2;
export const RECURRENCE_RECORD_ORDER = [
  "template_root",
  "template_child",
  "template_apply_receipt",
  "recurrence",
  "recurrence_occurrence",
  "recurrence_receipt",
  "recurrence_event",
];

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3,6})?Z$/;
const WEEKDAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
const FREQUENCIES = ["daily", "weekly", "monthly"];
const STATES = ["active", "paused", "archived"];
const OCCURRENCE_STATES = ["pending", "materialized", "skipped"];
const COMMANDS = [
  "create",
  "materialize",
  "skip",
  "reschedule",
  "series_update",
];
const EVENT_TYPES = [
  "created",
  "materialized",
  "skipped",
  "rescheduled",
  "series_updated",
];
export const RECURRENCE_COMMAND_EVENT_TYPES = Object.freeze({
  create: "created",
  materialize: "materialized",
  skip: "skipped",
  reschedule: "rescheduled",
  series_update: "series_updated",
});
const RECORD_FIELDS = {
  template_root: [
    "ownerKey",
    "id",
    "requestId",
    "version",
    "kind",
    "children",
    "payload",
    "createdAt",
    "updatedAt",
  ],
  template_child: [
    "ownerKey",
    "id",
    "requestId",
    "version",
    "rootTemplateId",
    "rootTemplateVersion",
    "kind",
    "position",
    "payload",
    "createdAt",
    "updatedAt",
  ],
  template_apply_receipt: [
    "ownerKey",
    "requestId",
    "mode",
    "projectTemplateId",
    "questTemplateId",
    "templateVersion",
    "payloadHash",
    "normalizedPayload",
    "targetProjectId",
    "targetProjectVersion",
    "projectId",
    "questIds",
    "createdAt",
  ],
  recurrence: [
    "ownerKey",
    "id",
    "requestId",
    "version",
    "mode",
    "templateId",
    "templateVersion",
    "targetProjectId",
    "targetProjectVersion",
    "targetProject",
    "timezone",
    "startDate",
    "endDate",
    "frequency",
    "interval",
    "weekdays",
    "monthDay",
    "dueOffsetDays",
    "state",
    "createdAt",
    "updatedAt",
  ],
  recurrence_occurrence: [
    "ownerKey",
    "id",
    "recurrenceId",
    "occurrenceKey",
    "version",
    "originalScheduledOn",
    "effectiveScheduledOn",
    "effectiveDueOn",
    "state",
    "instanceProjectId",
    "instanceQuestId",
    "generatedProjectRequestId",
    "generatedQuestRequestId",
    "generatedChildRequestIds",
    "workspace",
    "createdAt",
    "updatedAt",
  ],
  recurrence_receipt: [
    "ownerKey",
    "requestId",
    "command",
    "payloadHash",
    "normalizedPayload",
    "result",
    "createdAt",
  ],
  recurrence_event: [
    "ownerKey",
    "id",
    "recurrenceId",
    "occurrenceId",
    "requestId",
    "eventType",
    "recurrenceVersion",
    "occurrenceVersion",
    "instanceVersion",
    "originalScheduledOn",
    "previousEffectiveScheduledOn",
    "effectiveScheduledOn",
    "previousEffectiveDueOn",
    "effectiveDueOn",
    "templateId",
    "templateVersion",
    "payloadHash",
    "details",
    "createdAt",
  ],
};

export class RecurrenceProfileError extends Error {
  constructor(message) {
    super(message);
    this.name = "RecurrenceProfileError";
  }
}

function fail(message) {
  throw new RecurrenceProfileError(message);
}

function object(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail(`${label} must be an object`);
  return value;
}

function exactKeys(value, expected, label) {
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (canonicalJson(actual) !== canonicalJson(wanted))
    fail(`${label} has unexpected or missing fields`);
}

function string(value, label) {
  if (typeof value !== "string" || value.length === 0)
    fail(`${label} must be a non-empty string`);
  return value;
}

function text(value, label) {
  if (typeof value !== "string") fail(`${label} must be a string`);
  return value;
}

function uuid(value, label) {
  if (typeof value !== "string" || !UUID_V4.test(value))
    fail(`${label} must be a UUID v4`);
  return value;
}

function nullableUuid(value, label) {
  if (value !== null) uuid(value, label);
}

function positiveInt(value, label) {
  if (!Number.isSafeInteger(value) || value < 1)
    fail(`${label} must be a positive integer`);
}

function boundedInt(value, label, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    fail(`${label} must be an integer from ${min} through ${max}`);
}

function validDate(value, label) {
  if (typeof value !== "string" || !DATE.test(value))
    fail(`${label} must be a date`);
  const [year, month, day] = value.split("-").map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [
    31,
    leap ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  if (
    year < 1 ||
    year > 9999 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > monthDays[month - 1]
  )
    fail(`${label} must be a valid Gregorian date`);
}

function nullableDate(value, label) {
  if (value !== null) validDate(value, label);
}

function instant(value, label) {
  if (
    typeof value !== "string" ||
    !INSTANT.test(value) ||
    !Number.isFinite(Date.parse(value))
  )
    fail(`${label} must be a UTC instant`);
}

const M20_PROJECT_FIELDS = [
  "id",
  "requestId",
  "name",
  "description",
  "state",
  "archivedFromState",
  "lastDecision",
  "nextAction",
  "checkpointAt",
  "priority",
  "targetStartDate",
  "targetEndDate",
  "createdAt",
  "updatedAt",
  "version",
];
const M20_QUEST_FIELDS = [
  "id",
  "requestId",
  "projectId",
  "title",
  "notes",
  "estimateMinutes",
  "status",
  "blockedReason",
  "sourceItemId",
  "parentQuestId",
  "milestoneId",
  "priority",
  "targetStartDate",
  "targetEndDate",
  "createdAt",
  "updatedAt",
  "version",
];

function nullableString(value, label) {
  if (value !== null && typeof value !== "string")
    fail(`${label} must be a string or null`);
}

function validateM20Project(value, label) {
  object(value, label);
  exactKeys(value, M20_PROJECT_FIELDS, label);
  uuid(value.id, `${label}.id`);
  uuid(value.requestId, `${label}.requestId`);
  text(value.name, `${label}.name`);
  text(value.description, `${label}.description`);
  text(value.state, `${label}.state`);
  nullableString(value.archivedFromState, `${label}.archivedFromState`);
  text(value.lastDecision, `${label}.lastDecision`);
  text(value.nextAction, `${label}.nextAction`);
  if (value.checkpointAt !== null)
    instant(value.checkpointAt, `${label}.checkpointAt`);
  boundedInt(value.priority, `${label}.priority`, 0, 4);
  nullableDate(value.targetStartDate, `${label}.targetStartDate`);
  nullableDate(value.targetEndDate, `${label}.targetEndDate`);
  if (
    value.targetStartDate &&
    value.targetEndDate &&
    value.targetStartDate > value.targetEndDate
  )
    fail(`${label} target window is invalid`);
  instant(value.createdAt, `${label}.createdAt`);
  instant(value.updatedAt, `${label}.updatedAt`);
  positiveInt(value.version, `${label}.version`);
}

function validateM20Quest(value, label) {
  object(value, label);
  exactKeys(value, M20_QUEST_FIELDS, label);
  uuid(value.id, `${label}.id`);
  uuid(value.requestId, `${label}.requestId`);
  nullableUuid(value.projectId, `${label}.projectId`);
  text(value.title, `${label}.title`);
  text(value.notes, `${label}.notes`);
  if (value.estimateMinutes !== null)
    positiveInt(value.estimateMinutes, `${label}.estimateMinutes`);
  text(value.status, `${label}.status`);
  nullableString(value.blockedReason, `${label}.blockedReason`);
  nullableUuid(value.sourceItemId, `${label}.sourceItemId`);
  nullableUuid(value.parentQuestId, `${label}.parentQuestId`);
  nullableUuid(value.milestoneId, `${label}.milestoneId`);
  boundedInt(value.priority, `${label}.priority`, 0, 4);
  nullableDate(value.targetStartDate, `${label}.targetStartDate`);
  nullableDate(value.targetEndDate, `${label}.targetEndDate`);
  if (
    value.targetStartDate &&
    value.targetEndDate &&
    value.targetStartDate > value.targetEndDate
  )
    fail(`${label} target window is invalid`);
  instant(value.createdAt, `${label}.createdAt`);
  instant(value.updatedAt, `${label}.updatedAt`);
  positiveInt(value.version, `${label}.version`);
}

function validateWorkspaceClosure(workspace, label) {
  if (!Array.isArray(workspace.contentItems))
    fail(`${label}.contentItems must be an array`);
  if (!Array.isArray(workspace.projectEvents))
    fail(`${label}.projectEvents must be an array`);
  if (!Array.isArray(workspace.questEvents))
    fail(`${label}.questEvents must be an array`);
  if (!Array.isArray(workspace.sourceLinks))
    fail(`${label}.sourceLinks must be an array`);
  workspace.contentItems.forEach((item, index) => {
    const itemLabel = `${label}.contentItems[${index}]`;
    object(item, itemLabel);
    exactKeys(
      item,
      [
        "id",
        "requestId",
        "kind",
        "title",
        "body",
        "originalUrl",
        "userComment",
        "originalBody",
        "originalUserComment",
        "tags",
        "status",
        "capturedAt",
        "archivedAt",
        "createdAt",
        "updatedAt",
        "version",
      ],
      itemLabel,
    );
    uuid(item.id, `${itemLabel}.id`);
    uuid(item.requestId, `${itemLabel}.requestId`);
    if (!["Note", "Link"].includes(item.kind))
      fail(`${itemLabel}.kind is invalid`);
    text(item.title, `${itemLabel}.title`);
    text(item.body, `${itemLabel}.body`);
    nullableString(item.originalUrl, `${itemLabel}.originalUrl`);
    nullableString(item.userComment, `${itemLabel}.userComment`);
    nullableString(item.originalBody, `${itemLabel}.originalBody`);
    nullableString(
      item.originalUserComment,
      `${itemLabel}.originalUserComment`,
    );
    if (
      !Array.isArray(item.tags) ||
      item.tags.some((tag) => typeof tag !== "string")
    )
      fail(`${itemLabel}.tags must be an array of strings`);
    if (!["active", "archived"].includes(item.status))
      fail(`${itemLabel}.status is invalid`);
    instant(item.capturedAt, `${itemLabel}.capturedAt`);
    if (item.archivedAt !== null)
      instant(item.archivedAt, `${itemLabel}.archivedAt`);
    instant(item.createdAt, `${itemLabel}.createdAt`);
    instant(item.updatedAt, `${itemLabel}.updatedAt`);
    positiveInt(item.version, `${itemLabel}.version`);
  });
  workspace.projectEvents.forEach((event, index) => {
    const eventLabel = `${label}.projectEvents[${index}]`;
    object(event, eventLabel);
    exactKeys(
      event,
      ["id", "projectId", "eventType", "payload", "createdAt"],
      eventLabel,
    );
    uuid(event.id, `${eventLabel}.id`);
    uuid(event.projectId, `${eventLabel}.projectId`);
    text(event.eventType, `${eventLabel}.eventType`);
    object(event.payload, `${eventLabel}.payload`);
    instant(event.createdAt, `${eventLabel}.createdAt`);
  });
  workspace.questEvents.forEach((event, index) => {
    const eventLabel = `${label}.questEvents[${index}]`;
    object(event, eventLabel);
    exactKeys(
      event,
      [
        "id",
        "questId",
        "sequence",
        "eventType",
        "payload",
        "requestId",
        "createdAt",
      ],
      eventLabel,
    );
    uuid(event.id, `${eventLabel}.id`);
    uuid(event.questId, `${eventLabel}.questId`);
    positiveInt(event.sequence, `${eventLabel}.sequence`);
    text(event.eventType, `${eventLabel}.eventType`);
    object(event.payload, `${eventLabel}.payload`);
    nullableUuid(event.requestId, `${eventLabel}.requestId`);
    instant(event.createdAt, `${eventLabel}.createdAt`);
  });
  workspace.sourceLinks.forEach((link, index) => {
    const linkLabel = `${label}.sourceLinks[${index}]`;
    object(link, linkLabel);
    exactKeys(
      link,
      ["id", "targetType", "targetId", "itemId", "createdAt"],
      linkLabel,
    );
    if (typeof link.id !== "string" || link.id.length === 0)
      fail(`${linkLabel}.id must be a non-empty string`);
    if (!["project", "quest"].includes(link.targetType))
      fail(`${linkLabel}.targetType is invalid`);
    uuid(link.targetId, `${linkLabel}.targetId`);
    uuid(link.itemId, `${linkLabel}.itemId`);
    if (link.id !== `${link.targetType}:${link.targetId}:item:${link.itemId}`)
      fail(`${linkLabel}.id is not deterministic`);
    instant(link.createdAt, `${linkLabel}.createdAt`);
  });
  const contentIds = new Set(workspace.contentItems.map((item) => item.id));
  for (const link of workspace.sourceLinks)
    if (!contentIds.has(link.itemId))
      fail(`${label}.source link points outside contentItems`);
  const workspaceQuests = [
    ...(workspace.generatedQuest ? [workspace.generatedQuest] : []),
    ...workspace.generatedChildren,
  ];
  for (const quest of workspaceQuests)
    if (quest.sourceItemId !== null && !contentIds.has(quest.sourceItemId))
      fail(`${label}.quest sourceItemId is missing from contentItems`);
}

function hash(value, label) {
  if (typeof value !== "string" || !HASH.test(value))
    fail(`${label} must be a SHA-256 hash`);
}

function same(left, right, label) {
  if (canonicalJson(left) !== canonicalJson(right))
    fail(`${label} does not match its source`);
}

function ensureOwner(record, ownerKey) {
  string(record.ownerKey, "record.ownerKey");
  same(record.ownerKey, ownerKey, "record owner");
}

function templateKey(id, version) {
  return `${id}:${version}`;
}

function validateTemplateRoot(record, ownerKey, ids) {
  ensureOwner(record, ownerKey);
  uuid(record.id, "template root id");
  uuid(record.requestId, "template root request id");
  positiveInt(record.version, "template root version");
  if (!["project", "quest"].includes(record.kind))
    fail("template root kind is invalid");
  if (!Array.isArray(record.children))
    fail("template root children must be an array");
  if (new Set(record.children).size !== record.children.length)
    fail("template root children repeat an id");
  record.children.forEach((id) => uuid(id, "template child id"));
  object(record.payload, "template root payload");
  instant(record.createdAt, "template root createdAt");
  instant(record.updatedAt, "template root updatedAt");
  ids.templateRoots.set(templateKey(record.id, record.version), record);
}

function validateTemplateChild(record, ownerKey, ids) {
  ensureOwner(record, ownerKey);
  uuid(record.id, "template child id");
  uuid(record.requestId, "template child request id");
  positiveInt(record.version, "template child version");
  uuid(record.rootTemplateId, "template child root id");
  positiveInt(record.rootTemplateVersion, "template child root version");
  if (record.kind !== "quest") fail("template child kind is invalid");
  boundedInt(record.position, "template child position", 0, 2147483647);
  object(record.payload, "template child payload");
  instant(record.createdAt, "template child createdAt");
  instant(record.updatedAt, "template child updatedAt");
  ids.templateChildren.set(
    `${record.rootTemplateId}:${record.rootTemplateVersion}:${record.id}`,
    record,
  );
}

function validateTemplateApplyReceipt(record, ownerKey, ids) {
  ensureOwner(record, ownerKey);
  uuid(record.requestId, "template apply receipt request id");
  if (!["project", "quest"].includes(record.mode))
    fail("template apply receipt mode is invalid");
  nullableUuid(record.projectTemplateId, "template apply project template id");
  nullableUuid(record.questTemplateId, "template apply quest template id");
  if (record.mode === "project") {
    if (record.projectTemplateId === null || record.questTemplateId !== null)
      fail("project template apply source is invalid");
  } else if (
    record.projectTemplateId !== null ||
    record.questTemplateId === null
  ) {
    fail("quest template apply source is invalid");
  }
  positiveInt(record.templateVersion, "template apply template version");
  hash(record.payloadHash, "template apply payloadHash");
  object(record.normalizedPayload, "template apply normalizedPayload");
  same(
    record.payloadHash,
    sha256(canonicalJson(record.normalizedPayload)),
    "template apply payload hash",
  );
  nullableUuid(record.targetProjectId, "template apply target project id");
  if (
    (record.targetProjectId === null) !==
    (record.targetProjectVersion === null)
  )
    fail("template apply target project id/version must be paired");
  if (record.targetProjectVersion !== null)
    positiveInt(
      record.targetProjectVersion,
      "template apply target project version",
    );
  nullableUuid(record.projectId, "template apply project id");
  if (
    !Array.isArray(record.questIds) ||
    record.questIds.some((id) => !UUID_V4.test(id))
  )
    fail("template apply quest ids are invalid");
  instant(record.createdAt, "template apply createdAt");
  ids.templateApplyReceipts.set(record.requestId, record);
}

function validateRecurrence(record, ownerKey, ids) {
  ensureOwner(record, ownerKey);
  uuid(record.id, "recurrence id");
  uuid(record.requestId, "recurrence request id");
  positiveInt(record.version, "recurrence version");
  if (!["project", "quest"].includes(record.mode))
    fail("recurrence mode is invalid");
  uuid(record.templateId, "recurrence template id");
  positiveInt(record.templateVersion, "recurrence template version");
  nullableUuid(record.targetProjectId, "recurrence target project id");
  if (
    (record.targetProjectId === null) !==
    (record.targetProjectVersion === null)
  )
    fail("recurrence target project id/version must be paired");
  if (record.targetProjectVersion !== null)
    positiveInt(
      record.targetProjectVersion,
      "recurrence target project version",
    );
  if (record.targetProjectId === null) {
    if (record.targetProject !== null)
      fail("recurrence target project evidence is unexpected");
  } else if (record.command === "series_update") {
    exactKeys(
      record.result,
      [
        "requestId",
        "recurrenceId",
        "recurrenceVersion",
        "previewFingerprint",
        "effectiveFrom",
        "greatestOriginalScheduledOn",
        "previousTemplateId",
        "previousTemplateVersion",
        "templateId",
        "templateVersion",
        "targetProjectId",
        "targetProjectVersion",
      ],
      "series update receipt result",
    );
    uuid(record.result.requestId, "series update receipt request id");
    uuid(record.result.recurrenceId, "series update receipt recurrence id");
    positiveInt(
      record.result.recurrenceVersion,
      "series update recurrence version",
    );
    hash(record.result.previewFingerprint, "series update preview fingerprint");
    validDate(record.result.effectiveFrom, "series update effectiveFrom");
    nullableDate(
      record.result.greatestOriginalScheduledOn,
      "series update greatest original date",
    );
    uuid(
      record.result.previousTemplateId,
      "series update previous template id",
    );
    positiveInt(
      record.result.previousTemplateVersion,
      "series update previous template version",
    );
    uuid(record.result.templateId, "series update template id");
    positiveInt(
      record.result.templateVersion,
      "series update template version",
    );
    nullableUuid(
      record.result.targetProjectId,
      "series update target project id",
    );
    if (
      (record.result.targetProjectId === null) !==
      (record.result.targetProjectVersion === null)
    )
      fail("series update target project id/version must be paired");
    if (record.result.targetProjectVersion !== null)
      positiveInt(
        record.result.targetProjectVersion,
        "series update target project version",
      );
  } else {
    validateM20Project(record.targetProject, "recurrence target project");
    if (
      record.targetProject.id !== record.targetProjectId ||
      record.targetProject.version < record.targetProjectVersion
    )
      fail("recurrence target project evidence does not match its pin");
  }
  string(record.timezone, "recurrence timezone");
  validDate(record.startDate, "recurrence startDate");
  nullableDate(record.endDate, "recurrence endDate");
  if (record.endDate && record.endDate < record.startDate)
    fail("recurrence endDate precedes startDate");
  if (!FREQUENCIES.includes(record.frequency))
    fail("recurrence frequency is invalid");
  boundedInt(record.interval, "recurrence interval", 1, 365);
  if (!Array.isArray(record.weekdays))
    fail("recurrence weekdays must be an array");
  if (
    new Set(record.weekdays).size !== record.weekdays.length ||
    record.weekdays.some((day) => !WEEKDAYS.includes(day))
  )
    fail("recurrence weekdays are invalid");
  if (record.frequency === "weekly" && record.weekdays.length === 0)
    fail("weekly recurrence needs a weekday");
  if (record.frequency !== "weekly" && record.weekdays.length !== 0)
    fail("only weekly recurrence may have weekdays");
  if (record.frequency === "monthly") {
    if (!(
      record.monthDay === "last" ||
      (Number.isInteger(record.monthDay) &&
        record.monthDay >= 1 &&
        record.monthDay <= 31)
    ))
      fail("monthly recurrence monthDay is invalid");
  } else if (record.monthDay !== null)
    fail("only monthly recurrence may have monthDay");
  boundedInt(record.dueOffsetDays, "recurrence dueOffsetDays", 0, 365);
  if (!STATES.includes(record.state)) fail("recurrence state is invalid");
  instant(record.createdAt, "recurrence createdAt");
  instant(record.updatedAt, "recurrence updatedAt");
  ids.recurrences.set(record.id, record);
}

function deterministicRequestTuple(input) {
  const parts = [
    input.ownerKey,
    input.recurrenceId,
    input.occurrenceId ?? input.occurrenceKey,
    input.processKind,
  ];
  if (input.childTemplateId !== null && input.childTemplateId !== undefined)
    parts.push(
      input.childTemplateId,
      String(input.childTemplateVersion),
      String(input.childPosition),
    );
  else if (input.processKind === "quest")
    parts.push(
      input.templateId,
      String(input.templateVersion),
      String(input.childPosition),
    );
  return parts;
}

export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    .join(",")}}`;
}

export function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function deterministicGeneratedRequestId(input) {
  object(input, "generated request input");
  const tupleInput = {
    ownerKey: string(input.ownerKey, "ownerKey"),
    recurrenceId: uuid(input.recurrenceId, "recurrenceId"),
    occurrenceKey: string(input.occurrenceKey, "occurrenceKey"),
    occurrenceId: input.occurrenceId ?? null,
    processKind: string(input.processKind, "processKind"),
    templateId: uuid(input.templateId, "templateId"),
    templateVersion: input.templateVersion,
    childTemplateId: input.childTemplateId ?? null,
    childTemplateVersion: input.childTemplateVersion ?? null,
    childPosition: input.childPosition ?? null,
  };
  positiveInt(tupleInput.templateVersion, "templateVersion");
  nullableUuid(tupleInput.childTemplateId, "childTemplateId");
  if (
    (tupleInput.childTemplateId === null) !==
    (tupleInput.childTemplateVersion === null)
  )
    fail("child template id/version must be paired");
  if (tupleInput.childTemplateVersion !== null)
    positiveInt(tupleInput.childTemplateVersion, "childTemplateVersion");
  if (tupleInput.childPosition !== null)
    boundedInt(tupleInput.childPosition, "childPosition", 0, 2147483647);
  return generatedRecurrenceRequestId(deterministicRequestTuple(tupleInput));
}

function validateOccurrence(record, ownerKey, ids) {
  ensureOwner(record, ownerKey);
  uuid(record.id, "occurrence id");
  uuid(record.recurrenceId, "occurrence recurrence id");
  positiveInt(record.version, "occurrence version");
  validDate(record.originalScheduledOn, "occurrence originalScheduledOn");
  validDate(record.effectiveScheduledOn, "occurrence effectiveScheduledOn");
  validDate(record.effectiveDueOn, "occurrence effectiveDueOn");
  if (
    typeof record.occurrenceKey !== "string" ||
    record.occurrenceKey !==
      `${record.recurrenceId}:${record.originalScheduledOn}`
  )
    fail("occurrence key is not derived from its immutable original date");
  if (!OCCURRENCE_STATES.includes(record.state))
    fail("occurrence state is invalid");
  nullableUuid(record.instanceProjectId, "occurrence instance project id");
  nullableUuid(record.instanceQuestId, "occurrence instance quest id");
  nullableUuid(
    record.generatedProjectRequestId,
    "occurrence generated project request id",
  );
  nullableUuid(
    record.generatedQuestRequestId,
    "occurrence generated quest request id",
  );
  if (
    !Array.isArray(record.generatedChildRequestIds) ||
    record.generatedChildRequestIds.some((id) => !UUID_V4.test(id))
  )
    fail("occurrence generated child request ids are invalid");
  if (record.effectiveDueOn < record.effectiveScheduledOn)
    fail("occurrence effectiveDueOn precedes effectiveScheduledOn");
  instant(record.createdAt, "occurrence createdAt");
  instant(record.updatedAt, "occurrence updatedAt");
  object(record.workspace, "occurrence workspace");
  exactKeys(
    record.workspace,
    [
      "generatedProject",
      "generatedQuest",
      "generatedChildren",
      "targetProject",
      "contentItems",
      "projectEvents",
      "questEvents",
      "sourceLinks",
    ],
    "occurrence workspace",
  );
  if (
    record.workspace.generatedProject !== null &&
    record.workspace.generatedQuest !== null
  )
    fail("occurrence workspace has multiple generated roots");
  if (!Array.isArray(record.workspace.generatedChildren))
    fail("occurrence workspace generated children must be an array");
  if (record.workspace.generatedProject !== null)
    validateM20Project(
      record.workspace.generatedProject,
      "occurrence workspace generated project",
    );
  if (record.workspace.generatedQuest !== null)
    validateM20Quest(
      record.workspace.generatedQuest,
      "occurrence workspace generated quest",
    );
  record.workspace.generatedChildren.forEach((child, index) =>
    validateM20Quest(
      child,
      `occurrence workspace generated children[${index}]`,
    ),
  );
  if (record.workspace.targetProject !== null)
    validateM20Project(
      record.workspace.targetProject,
      "occurrence workspace target project",
    );
  validateWorkspaceClosure(record.workspace, "occurrence workspace");
  ids.occurrences.set(record.id, record);
}

function validateReceipt(record, ownerKey, ids) {
  ensureOwner(record, ownerKey);
  uuid(record.requestId, "receipt request id");
  if (!COMMANDS.includes(record.command)) fail("receipt command is invalid");
  hash(record.payloadHash, "receipt payloadHash");
  object(record.normalizedPayload, "receipt normalizedPayload");
  same(
    record.payloadHash,
    sha256(canonicalJson(record.normalizedPayload)),
    "receipt payload hash",
  );
  object(record.result, "receipt result");
  if (record.command === "create") {
    exactKeys(
      record.result,
      ["recurrenceId", "requestId", "recurrenceVersion", "previewFingerprint"],
      "create receipt result",
    );
    uuid(record.result.recurrenceId, "create receipt result recurrence id");
    uuid(record.result.requestId, "create receipt result request id");
    positiveInt(
      record.result.recurrenceVersion,
      "create receipt result recurrence version",
    );
    hash(
      record.result.previewFingerprint,
      "create receipt preview fingerprint",
    );
  } else if (record.command === "series_update") {
    exactKeys(
      record.result,
      [
        "requestId",
        "recurrenceId",
        "recurrenceVersion",
        "previewFingerprint",
        "effectiveFrom",
        "greatestOriginalScheduledOn",
        "previousTemplateId",
        "previousTemplateVersion",
        "templateId",
        "templateVersion",
        "targetProjectId",
        "targetProjectVersion",
      ],
      "series update receipt result",
    );
    uuid(record.result.requestId, "series update receipt request id");
    uuid(record.result.recurrenceId, "series update receipt recurrence id");
    positiveInt(
      record.result.recurrenceVersion,
      "series update recurrence version",
    );
    hash(record.result.previewFingerprint, "series update preview fingerprint");
    validDate(record.result.effectiveFrom, "series update effectiveFrom");
    nullableDate(
      record.result.greatestOriginalScheduledOn,
      "series update greatest original date",
    );
    uuid(
      record.result.previousTemplateId,
      "series update previous template id",
    );
    positiveInt(
      record.result.previousTemplateVersion,
      "series update previous template version",
    );
    uuid(record.result.templateId, "series update template id");
    positiveInt(
      record.result.templateVersion,
      "series update template version",
    );
    nullableUuid(
      record.result.targetProjectId,
      "series update target project id",
    );
    if (
      (record.result.targetProjectId === null) !==
      (record.result.targetProjectVersion === null)
    )
      fail("series update target project id/version must be paired");
    if (record.result.targetProjectVersion !== null)
      positiveInt(
        record.result.targetProjectVersion,
        "series update target project version",
      );
  } else if (record.command === "materialize") {
    exactKeys(
      record.result,
      [
        "requestId",
        "recurrenceId",
        "occurrenceId",
        "occurrenceKey",
        "recurrenceVersion",
        "occurrenceVersion",
        "instanceVersion",
        "state",
        "originalScheduledOn",
        "effectiveScheduledOn",
        "effectiveDueOn",
        "projectId",
        "questIds",
        "generatedProjectRequestId",
        "generatedQuestRequestId",
      ],
      "materialize receipt result",
    );
    validateOccurrenceResult(record.result, "materialize receipt result");
    positiveInt(record.result.instanceVersion, "materialize instance version");
    if (record.result.state !== "materialized")
      fail("materialize receipt state is invalid");
    nullableUuid(record.result.projectId, "materialize project id");
    if (
      !Array.isArray(record.result.questIds) ||
      record.result.questIds.some((id) => !UUID_V4.test(id))
    )
      fail("materialize quest ids are invalid");
    nullableUuid(
      record.result.generatedProjectRequestId,
      "materialize generated project request id",
    );
    nullableUuid(
      record.result.generatedQuestRequestId,
      "materialize generated quest request id",
    );
  } else if (record.command === "skip") {
    exactKeys(
      record.result,
      [
        "requestId",
        "recurrenceId",
        "occurrenceId",
        "occurrenceKey",
        "recurrenceVersion",
        "occurrenceVersion",
        "state",
        "originalScheduledOn",
        "effectiveScheduledOn",
        "effectiveDueOn",
        "reason",
      ],
      "skip receipt result",
    );
    validateOccurrenceResult(record.result, "skip receipt result");
    if (record.result.state !== "skipped")
      fail("skip receipt state is invalid");
    text(record.result.reason, "skip receipt reason");
  } else if (record.command === "reschedule") {
    exactKeys(
      record.result,
      [
        "requestId",
        "recurrenceId",
        "occurrenceId",
        "occurrenceKey",
        "recurrenceVersion",
        "occurrenceVersion",
        "instanceVersion",
        "state",
        "originalScheduledOn",
        "previousEffectiveScheduledOn",
        "effectiveScheduledOn",
        "previousEffectiveDueOn",
        "effectiveDueOn",
      ],
      "reschedule receipt result",
    );
    validateOccurrenceResult(record.result, "reschedule receipt result");
    nullableDate(
      record.result.previousEffectiveScheduledOn,
      "reschedule previous scheduled date",
    );
    nullableDate(
      record.result.previousEffectiveDueOn,
      "reschedule previous due date",
    );
    if (record.result.instanceVersion !== null)
      positiveInt(record.result.instanceVersion, "reschedule instance version");
  }
  if (
    record.command !== "create" &&
    record.result.requestId !== record.requestId
  )
    fail("receipt result request id is inconsistent");
  instant(record.createdAt, "receipt createdAt");
  ids.receipts.set(record.requestId, record);
}

function validateOccurrenceResult(result, label) {
  uuid(result.requestId, `${label} request id`);
  uuid(result.recurrenceId, `${label} recurrence id`);
  uuid(result.occurrenceId, `${label} occurrence id`);
  string(result.occurrenceKey, `${label} occurrence key`);
  positiveInt(result.recurrenceVersion, `${label} recurrence version`);
  positiveInt(result.occurrenceVersion, `${label} occurrence version`);
  validDate(result.originalScheduledOn, `${label} original date`);
  validDate(result.effectiveScheduledOn, `${label} effective date`);
  validDate(result.effectiveDueOn, `${label} due date`);
}

function validateEvent(record, ownerKey, ids) {
  ensureOwner(record, ownerKey);
  uuid(record.id, "event id");
  uuid(record.recurrenceId, "event recurrence id");
  nullableUuid(record.occurrenceId, "event occurrence id");
  uuid(record.requestId, "event request id");
  if (!EVENT_TYPES.includes(record.eventType)) fail("event type is invalid");
  positiveInt(record.recurrenceVersion, "event recurrence version");
  if (record.eventType === "created" || record.eventType === "series_updated") {
    if (
      record.occurrenceId !== null ||
      record.occurrenceVersion !== null ||
      record.originalScheduledOn !== null ||
      record.previousEffectiveScheduledOn !== null ||
      record.effectiveScheduledOn !== null ||
      record.previousEffectiveDueOn !== null ||
      record.effectiveDueOn !== null ||
      record.instanceVersion !== null
    )
      fail("series event contains occurrence fields");
  } else {
    uuid(record.occurrenceId, "event occurrence id");
    positiveInt(record.occurrenceVersion, "event occurrence version");
    validDate(record.originalScheduledOn, "event originalScheduledOn");
    nullableDate(
      record.previousEffectiveScheduledOn,
      "event previousEffectiveScheduledOn",
    );
    validDate(record.effectiveScheduledOn, "event effectiveScheduledOn");
    nullableDate(record.previousEffectiveDueOn, "event previousEffectiveDueOn");
    validDate(record.effectiveDueOn, "event effectiveDueOn");
  }
  if (record.instanceVersion !== null)
    positiveInt(record.instanceVersion, "event instance version");
  uuid(record.templateId, "event template id");
  positiveInt(record.templateVersion, "event template version");
  hash(record.payloadHash, "event payloadHash");
  object(record.details, "event details");
  instant(record.createdAt, "event createdAt");
  ids.events.set(record.id, record);
}

function validateCrossReferences(records, ids, ownerKey) {
  const eventsByRequest = new Map();
  const eventsByOccurrence = new Map();
  const activeDates = new Set();
  const reachableProjects = new Set();
  const reachableQuests = new Set();
  for (const record of records)
    if (record.type === "recurrence_event")
      ids.events.set(record.record.id, record.record);
  for (const event of ids.events.values()) {
    if (eventsByRequest.has(event.requestId))
      fail("a command receipt has more than one event");
    eventsByRequest.set(event.requestId, event);
  }
  for (const event of ids.events.values()) {
    if (event.occurrenceId === null) continue;
    const list = eventsByOccurrence.get(event.occurrenceId) ?? [];
    list.push(event);
    eventsByOccurrence.set(event.occurrenceId, list);
  }
  const templateFor = (id, version) =>
    ids.templateRoots.get(templateKey(id, version));
  const targetPin = (event) => {
    const details = event?.details ?? {};
    const hasId = Object.hasOwn(details, "targetProjectId");
    const hasVersion = Object.hasOwn(details, "targetProjectVersion");
    if (hasId !== hasVersion)
      fail("event target project id/version must be paired");
    if (!hasId) return null;
    nullableUuid(details.targetProjectId, "event target project id");
    if (details.targetProjectId === null) {
      if (details.targetProjectVersion !== null)
        fail("event target project id/version must be paired");
      return { id: null, version: null };
    }
    positiveInt(details.targetProjectVersion, "event target project version");
    return {
      id: details.targetProjectId,
      version: details.targetProjectVersion,
    };
  };
  for (const record of records) {
    if (record.type === "template_root") {
      const childRows = record.record.children.map((childId) =>
        ids.templateChildren.get(
          `${record.record.id}:${record.record.version}:${childId}`,
        ),
      );
      const positions = childRows.map((child) => child?.position);
      if (new Set(positions).size !== positions.length)
        fail("template child positions are not unique");
      for (const childId of record.record.children) {
        const child = ids.templateChildren.get(
          `${record.record.id}:${record.record.version}:${childId}`,
        );
        if (
          !child ||
          child.rootTemplateId !== record.record.id ||
          child.rootTemplateVersion !== record.record.version
        )
          fail("template child closure is incomplete");
      }
    }
    if (record.type === "template_child") {
      const root = templateFor(
        record.record.rootTemplateId,
        record.record.rootTemplateVersion,
      );
      if (!root || !root.children.includes(record.record.id))
        fail("template child parent closure is invalid");
    }
    if (record.type === "template_apply_receipt") {
      const receipt = record.record;
      const sourceId =
        receipt.mode === "project"
          ? receipt.projectTemplateId
          : receipt.questTemplateId;
      const root = templateFor(sourceId, receipt.templateVersion);
      if (!root || root.kind !== receipt.mode)
        fail("template apply receipt source is unresolved");
      if (receipt.projectId !== null && receipt.mode !== "project")
        fail("quest template apply receipt cannot create a project");
      if (receipt.mode === "project" && receipt.projectId === null)
        fail("project template apply receipt has no project result");
    }
    if (record.type === "recurrence") {
      if (record.record.targetProject)
        reachableProjects.add(record.record.targetProject.id);
      const template = templateFor(
        record.record.templateId,
        record.record.templateVersion,
      );
      if (!template) fail("recurrence template pin is unresolved");
      if (record.record.mode !== template.kind)
        fail("recurrence mode does not match template kind");
    }
    if (record.type === "recurrence_occurrence") {
      const occurrence = record.record;
      const recurrence = ids.recurrences.get(occurrence.recurrenceId);
      if (!recurrence || recurrence.ownerKey !== ownerKey)
        fail("occurrence recurrence is unresolved");
      const activeKey = `${occurrence.recurrenceId}:${occurrence.effectiveScheduledOn}`;
      if (occurrence.state !== "skipped" && activeDates.has(activeKey))
        fail("duplicate active effective occurrence date");
      if (occurrence.state !== "skipped") activeDates.add(activeKey);
      const expectedProject = recurrence.mode === "project";
      if (occurrence.state === "pending" || occurrence.state === "skipped") {
        if (
          occurrence.instanceProjectId !== null ||
          occurrence.instanceQuestId !== null ||
          occurrence.generatedProjectRequestId !== null ||
          occurrence.generatedQuestRequestId !== null ||
          occurrence.generatedChildRequestIds.length
        )
          fail("pending occurrence has generated instance provenance");
      } else if (expectedProject) {
        if (
          occurrence.instanceProjectId === null ||
          occurrence.instanceQuestId !== null ||
          occurrence.generatedProjectRequestId === null ||
          occurrence.generatedQuestRequestId !== null
        )
          fail("project occurrence provenance is invalid");
      } else if (
        occurrence.instanceProjectId !== null ||
        occurrence.instanceQuestId === null ||
        occurrence.generatedProjectRequestId !== null ||
        occurrence.generatedQuestRequestId === null ||
        occurrence.generatedChildRequestIds.length
      )
        fail("standalone quest occurrence provenance is invalid");
      const occurrenceEvents = [
        ...(eventsByOccurrence.get(occurrence.id) ?? []),
      ].sort(
        (left, right) =>
          left.createdAt.localeCompare(right.createdAt) ||
          left.id.localeCompare(right.id),
      );
      const firstOccurrenceEvent = occurrenceEvents[0] ?? null;
      const pinnedTemplateId =
        firstOccurrenceEvent?.templateId ?? recurrence.templateId;
      const pinnedTemplateVersion =
        firstOccurrenceEvent?.templateVersion ?? recurrence.templateVersion;
      for (const event of occurrenceEvents) {
        if (
          event.templateId !== pinnedTemplateId ||
          event.templateVersion !== pinnedTemplateVersion
        )
          fail("occurrence template pin changed across history");
      }
      const root = templateFor(pinnedTemplateId, pinnedTemplateVersion);
      if (!root) fail("occurrence template pin is unresolved");
      const workspace = occurrence.workspace;
      if (workspace.targetProject)
        reachableProjects.add(workspace.targetProject.id);
      if (workspace.generatedProject)
        reachableProjects.add(workspace.generatedProject.id);
      if (workspace.generatedQuest)
        reachableQuests.add(workspace.generatedQuest.id);
      for (const child of workspace.generatedChildren)
        reachableQuests.add(child.id);
      if (occurrence.state === "pending" || occurrence.state === "skipped") {
        if (
          workspace.generatedProject !== null ||
          workspace.generatedQuest !== null ||
          workspace.generatedChildren.length
        )
          fail("non-materialized occurrence has workspace evidence");
      } else if (expectedProject) {
        if (
          workspace.generatedProject === null ||
          workspace.generatedQuest !== null ||
          workspace.generatedProject.id !== occurrence.instanceProjectId ||
          workspace.generatedProject.requestId !==
            occurrence.generatedProjectRequestId ||
          workspace.generatedChildren.length !== root.children.length
        )
          fail("generated project workspace evidence is incomplete");
        for (const [index, child] of workspace.generatedChildren.entries()) {
          if (
            child.projectId !== occurrence.instanceProjectId ||
            child.requestId !== occurrence.generatedChildRequestIds[index]
          )
            fail("generated child workspace evidence is incomplete");
        }
      } else if (
        workspace.generatedProject !== null ||
        workspace.generatedQuest === null ||
        workspace.generatedQuest.id !== occurrence.instanceQuestId ||
        workspace.generatedQuest.requestId !==
          occurrence.generatedQuestRequestId ||
        workspace.generatedChildren.length
      )
        fail("generated quest workspace evidence is incomplete");
      if (occurrence.state !== "materialized") continue;
      const expectedRoot = deterministicGeneratedRequestId({
        ownerKey,
        recurrenceId: recurrence.id,
        occurrenceKey: occurrence.occurrenceKey,
        occurrenceId: occurrence.id,
        processKind: expectedProject ? "project" : "quest",
        templateId: pinnedTemplateId,
        templateVersion: pinnedTemplateVersion,
        childPosition: expectedProject ? null : root.payload.position,
      });
      const actualRoot = expectedProject
        ? occurrence.generatedProjectRequestId
        : occurrence.generatedQuestRequestId;
      if (actualRoot !== null && actualRoot !== expectedRoot)
        fail("generated root request id is not deterministic");
      const expectedChildren = root.children.map((childId) => {
        const child = ids.templateChildren.get(
          `${root.id}:${root.version}:${childId}`,
        );
        return deterministicGeneratedRequestId({
          ownerKey,
          recurrenceId: recurrence.id,
          occurrenceKey: occurrence.occurrenceKey,
          occurrenceId: occurrence.id,
          processKind: "project-child",
          templateId: pinnedTemplateId,
          templateVersion: pinnedTemplateVersion,
          childTemplateId: child.id,
          childTemplateVersion: child.version,
          childPosition: child.position,
        });
      });
      if (
        canonicalJson(occurrence.generatedChildRequestIds) !==
        canonicalJson(expectedProject ? expectedChildren : [])
      )
        fail("generated child request ids are not deterministic");
    }
    if (record.type === "recurrence_receipt") {
      const receipt = record.record;
      const recurrence = ids.recurrences.get(receipt.result.recurrenceId);
      const event = eventsByRequest.get(receipt.requestId);
      if (!recurrence) fail("receipt result references an invalid recurrence");
      if (!event) fail("receipt has no matching append-only event");
      if (event.payloadHash !== receipt.payloadHash)
        fail("receipt event payload hash does not match");
      if (event.recurrenceVersion !== receipt.result.recurrenceVersion)
        fail("receipt event recurrence version does not match");
      if (receipt.command === "create") {
        if (receipt.result.requestId !== receipt.requestId)
          fail("create receipt result request id is inconsistent");
        if (event.eventType !== "created" || event.occurrenceId !== null)
          fail("create receipt event is not a creation event");
        continue;
      }
      if (receipt.command === "series_update") {
        if (event.eventType !== "series_updated" || event.occurrenceId !== null)
          fail("series update receipt event is not a series event");
        if (
          event.templateId !== receipt.result.templateId ||
          event.templateVersion !== receipt.result.templateVersion
        )
          fail("series update receipt template result does not match event");
        if (
          !templateFor(
            receipt.result.previousTemplateId,
            receipt.result.previousTemplateVersion,
          )
        )
          fail("series update previous template pin is unresolved");
        continue;
      }
      const occurrence = ids.occurrences.get(receipt.result.occurrenceId);
      if (!occurrence || occurrence.recurrenceId !== recurrence.id)
        fail("receipt result references an invalid occurrence");
      if (event.occurrenceId !== occurrence.id)
        fail("receipt event occurrence does not match result");
      if (
        receipt.normalizedPayload.recurrenceId !== recurrence.id ||
        receipt.normalizedPayload.occurrenceKey !== occurrence.occurrenceKey
      )
        fail("receipt normalized payload targets the wrong occurrence");
      if (receipt.command === "materialize") {
        if (event.eventType !== "materialized")
          fail("event type does not match materialize receipt");
        if (
          receipt.result.projectId !== occurrence.instanceProjectId ||
          canonicalJson(receipt.result.questIds) !==
            canonicalJson(
              occurrence.workspace.generatedChildren
                .map((quest) => quest.id)
                .concat(
                  occurrence.workspace.generatedQuest
                    ? [occurrence.workspace.generatedQuest.id]
                    : [],
                ),
            ) ||
          receipt.result.generatedProjectRequestId !==
            occurrence.generatedProjectRequestId ||
          receipt.result.generatedQuestRequestId !==
            occurrence.generatedQuestRequestId
        )
          fail("materialize receipt workspace result is incomplete");
      } else if (receipt.command === "skip") {
        if (
          event.eventType !== "skipped" ||
          receipt.result.state !== occurrence.state
        )
          fail("skip receipt event state is invalid");
      } else if (receipt.command === "reschedule") {
        if (event.eventType !== "rescheduled")
          fail("reschedule receipt event type is invalid");
        if (
          event.previousEffectiveScheduledOn !==
            receipt.result.previousEffectiveScheduledOn ||
          event.previousEffectiveDueOn !== receipt.result.previousEffectiveDueOn
        )
          fail("reschedule receipt dates do not match event");
      }
    }
    if (record.type === "recurrence_event") {
      const event = record.record;
      const recurrence = ids.recurrences.get(event.recurrenceId);
      const receipt = ids.receipts.get(event.requestId);
      if (!recurrence) fail("event recurrence is unresolved");
      if (!receipt) fail("event has no matching command receipt");
      if (event.eventType !== RECURRENCE_COMMAND_EVENT_TYPES[receipt.command])
        fail("event type does not match its command");
      if (event.payloadHash !== receipt.payloadHash)
        fail("event payload hash does not match its receipt");
      if (event.recurrenceVersion !== receipt.result.recurrenceVersion)
        fail("event recurrence version does not match its receipt");
      if (
        event.eventType === "created" ||
        event.eventType === "series_updated"
      ) {
        if (event.occurrenceId !== null)
          fail("series event has an occurrence target");
      } else {
        const occurrence = ids.occurrences.get(event.occurrenceId);
        if (!occurrence || occurrence.recurrenceId !== recurrence.id)
          fail("event target is unresolved");
        const result = receipt.result;
        if (event.occurrenceVersion !== result.occurrenceVersion)
          fail(
            "event occurrence version does not match its receipt; version is stale",
          );
        if (
          event.originalScheduledOn !== result.originalScheduledOn ||
          event.effectiveScheduledOn !== result.effectiveScheduledOn ||
          event.effectiveDueOn !== result.effectiveDueOn
        )
          fail("event date projection does not match its receipt");
      }
      const eventTemplate = templateFor(
        event.templateId,
        event.templateVersion,
      );
      if (!eventTemplate || eventTemplate.kind !== recurrence.mode)
        fail("event template pin is unresolved");
      targetPin(event);
    }
  }
  for (const [occurrenceId, occurrenceEvents] of eventsByOccurrence) {
    const occurrence = ids.occurrences.get(occurrenceId);
    if (!occurrence) fail("occurrence event target is unresolved");
    const pins = occurrenceEvents.map(targetPin).filter(Boolean);
    if (pins.length > 1) {
      const first = pins[0];
      for (const pin of pins.slice(1))
        if (canonicalJson(pin) !== canonicalJson(first))
          fail("occurrence target project pin changed across history");
    }
  }
  const eventsByRecurrence = new Map();
  for (const event of ids.events.values()) {
    const list = eventsByRecurrence.get(event.recurrenceId) ?? [];
    list.push(event);
    eventsByRecurrence.set(event.recurrenceId, list);
  }
  for (const recurrence of ids.recurrences.values()) {
    const events = (eventsByRecurrence.get(recurrence.id) ?? []).sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) ||
        left.id.localeCompare(right.id),
    );
    const latest = events.at(-1);
    if (!latest || latest.recurrenceVersion !== recurrence.version)
      fail("latest recurrence event version is stale");
  }
  for (const occurrence of ids.occurrences.values()) {
    const events = (eventsByOccurrence.get(occurrence.id) ?? []).sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) ||
        left.id.localeCompare(right.id),
    );
    const latest = events.at(-1);
    if (!latest || latest.occurrenceVersion !== occurrence.version)
      fail("latest occurrence event version is stale");
    if (
      latest.originalScheduledOn !== occurrence.originalScheduledOn ||
      latest.effectiveScheduledOn !== occurrence.effectiveScheduledOn ||
      latest.effectiveDueOn !== occurrence.effectiveDueOn
    )
      fail("latest occurrence event dates are stale");
  }
  for (const receipt of ids.templateApplyReceipts.values()) {
    if (receipt.projectId !== null && !reachableProjects.has(receipt.projectId))
      fail(
        "template apply receipt project destination is outside the selected closure",
      );
    if (receipt.questIds.some((id) => !reachableQuests.has(id)))
      fail(
        "template apply receipt quest destination is outside the selected closure",
      );
    if (
      receipt.targetProjectId !== null &&
      !reachableProjects.has(receipt.targetProjectId)
    )
      fail(
        "template apply receipt target project is outside the selected closure",
      );
  }
  for (const receipt of ids.receipts.values())
    if (!eventsByRequest.has(receipt.requestId))
      fail("receipt has no matching append-only event");
}

export function validateRecurrenceProfile(profile) {
  object(profile, "recurrence profile");
  exactKeys(
    profile,
    [
      "format",
      "version",
      "ownerKey",
      "recordOrder",
      "records",
      "recordsSha256",
    ],
    "recurrence profile",
  );
  if (
    profile.format !== RECURRENCE_PROFILE_FORMAT ||
    profile.version !== RECURRENCE_PROFILE_VERSION
  )
    fail("unsupported recurrence profile version");
  string(profile.ownerKey, "profile ownerKey");
  if (
    canonicalJson(profile.recordOrder) !==
    canonicalJson(RECURRENCE_RECORD_ORDER)
  )
    fail("recurrence record order is not supported");
  if (!Array.isArray(profile.records) || profile.records.length === 0)
    fail("recurrence profile has no records");
  hash(profile.recordsSha256, "recurrence recordsSha256");
  same(
    profile.recordsSha256,
    sha256(canonicalJson(profile.records)),
    "recurrence records checksum",
  );
  const ids = {
    templateRoots: new Map(),
    templateChildren: new Map(),
    templateApplyReceipts: new Map(),
    recurrences: new Map(),
    occurrences: new Map(),
    receipts: new Map(),
    events: new Map(),
  };
  const seen = new Set();
  let previousOrder = -1;
  for (const wrapper of profile.records) {
    object(wrapper, "recurrence record wrapper");
    if (!RECURRENCE_RECORD_ORDER.includes(wrapper.type))
      fail("unknown recurrence record type");
    if (!object(wrapper.record, "recurrence record"))
      fail("invalid recurrence record");
    exactKeys(wrapper, ["type", "id", "record"], "recurrence record wrapper");
    exactKeys(
      wrapper.record,
      RECORD_FIELDS[wrapper.type],
      `${wrapper.type} record`,
    );
    const order = RECURRENCE_RECORD_ORDER.indexOf(wrapper.type);
    if (order < previousOrder) fail("recurrence records are out of order");
    previousOrder = order;
    const key = `${wrapper.type}:${wrapper.id}:${wrapper.record.version ?? ""}:${wrapper.record.rootTemplateVersion ?? ""}`;
    if (seen.has(key)) fail("duplicate recurrence record key");
    seen.add(key);
    const expectedId =
      wrapper.type === "recurrence_receipt" ||
      wrapper.type === "template_apply_receipt"
        ? wrapper.record.requestId
        : wrapper.record.id;
    if (wrapper.id !== expectedId)
      fail("record wrapper id does not match record identity");
    if (wrapper.type === "template_root")
      validateTemplateRoot(wrapper.record, profile.ownerKey, ids);
    if (wrapper.type === "template_child")
      validateTemplateChild(wrapper.record, profile.ownerKey, ids);
    if (wrapper.type === "template_apply_receipt")
      validateTemplateApplyReceipt(wrapper.record, profile.ownerKey, ids);
    if (wrapper.type === "recurrence")
      validateRecurrence(wrapper.record, profile.ownerKey, ids);
    if (wrapper.type === "recurrence_occurrence")
      validateOccurrence(wrapper.record, profile.ownerKey, ids);
    if (wrapper.type === "recurrence_receipt")
      validateReceipt(wrapper.record, profile.ownerKey, ids);
    if (wrapper.type === "recurrence_event")
      validateEvent(wrapper.record, profile.ownerKey, ids);
  }
  validateCrossReferences(profile.records, ids, profile.ownerKey);
  return profile;
}

export function buildRecurrenceProfile({ ownerKey, records }) {
  string(ownerKey, "ownerKey");
  if (!Array.isArray(records) || records.length === 0)
    fail("records must be a non-empty array");
  const normalized = records.map((entry) => {
    object(entry, "recurrence record entry");
    exactKeys(entry, ["type", "record"], "recurrence record entry");
    if (!RECURRENCE_RECORD_ORDER.includes(entry.type))
      fail("unknown recurrence record type");
    const record = object(entry.record, "recurrence record entry.record");
    const id =
      entry.type === "recurrence_receipt" ? record.requestId : record.id;
    return { type: entry.type, id, record };
  });
  normalized.sort((left, right) => {
    const order =
      RECURRENCE_RECORD_ORDER.indexOf(left.type) -
      RECURRENCE_RECORD_ORDER.indexOf(right.type);
    if (order) return order;
    if (
      left.type === "recurrence_event" ||
      left.type === "recurrence_receipt" ||
      left.type === "template_apply_receipt"
    ) {
      const dateOrder = String(left.record.createdAt).localeCompare(
        String(right.record.createdAt),
      );
      if (dateOrder) return dateOrder;
    }
    return (
      left.id.localeCompare(right.id) ||
      Number(left.record.version ?? 0) - Number(right.record.version ?? 0) ||
      Number(left.record.rootTemplateVersion ?? 0) -
        Number(right.record.rootTemplateVersion ?? 0)
    );
  });
  const profile = {
    format: RECURRENCE_PROFILE_FORMAT,
    version: RECURRENCE_PROFILE_VERSION,
    ownerKey,
    recordOrder: [...RECURRENCE_RECORD_ORDER],
    records: normalized,
    recordsSha256: sha256(canonicalJson(normalized)),
  };
  validateRecurrenceProfile(profile);
  return profile;
}

export function serializeRecurrenceProfile(profile) {
  validateRecurrenceProfile(profile);
  return canonicalJson(profile);
}

export function deserializeRecurrenceProfile(text) {
  if (typeof text !== "string" || !text.trim())
    fail("recurrence profile text is empty");
  let profile;
  try {
    profile = JSON.parse(text);
  } catch {
    fail("recurrence profile is not valid JSON");
  }
  validateRecurrenceProfile(profile);
  if (serializeRecurrenceProfile(profile) !== text)
    fail("recurrence profile is not canonical JSON");
  return profile;
}

function databaseText(value, label) {
  if (value === null || value === undefined) fail(`${label} is missing`);
  return value instanceof Date
    ? value.toISOString()
    : string(String(value), label);
}

function databaseDate(value, label) {
  return databaseText(value, label).slice(0, 10);
}

function databaseJson(value, label) {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      fail(`${label} is not valid JSON`);
    }
  }
  return object(value, label);
}

function projectWorkspaceProject(row) {
  return {
    id: String(row.id),
    requestId: String(row.request_id),
    name: String(row.name),
    description: String(row.description ?? ""),
    state: String(row.state),
    archivedFromState:
      row.archived_from_state == null ? null : String(row.archived_from_state),
    lastDecision: String(row.last_decision ?? ""),
    nextAction: String(row.next_action ?? ""),
    checkpointAt:
      row.checkpoint_at == null
        ? null
        : databaseText(row.checkpoint_at, "workspace project checkpointAt"),
    priority: Number(row.priority ?? 0),
    targetStartDate:
      row.target_start_date == null
        ? null
        : databaseDate(
            row.target_start_date,
            "workspace project targetStartDate",
          ),
    targetEndDate:
      row.target_end_date == null
        ? null
        : databaseDate(row.target_end_date, "workspace project targetEndDate"),
    createdAt: databaseText(row.created_at, "workspace project createdAt"),
    updatedAt: databaseText(row.updated_at, "workspace project updatedAt"),
    version: Number(row.version),
  };
}

function projectWorkspaceQuest(row) {
  return {
    id: String(row.id),
    requestId: String(row.request_id),
    projectId: row.project_id == null ? null : String(row.project_id),
    title: String(row.title),
    notes: String(row.notes ?? ""),
    estimateMinutes:
      row.estimate_minutes == null ? null : Number(row.estimate_minutes),
    status: String(row.status),
    blockedReason:
      row.blocked_reason == null ? null : String(row.blocked_reason),
    sourceItemId:
      row.source_item_id == null ? null : String(row.source_item_id),
    parentQuestId:
      row.parent_quest_id == null ? null : String(row.parent_quest_id),
    milestoneId: row.milestone_id == null ? null : String(row.milestone_id),
    priority: Number(row.priority ?? 0),
    targetStartDate:
      row.target_start_date == null
        ? null
        : databaseDate(
            row.target_start_date,
            "workspace quest targetStartDate",
          ),
    targetEndDate:
      row.target_end_date == null
        ? null
        : databaseDate(row.target_end_date, "workspace quest targetEndDate"),
    createdAt: databaseText(row.created_at, "workspace quest createdAt"),
    updatedAt: databaseText(row.updated_at, "workspace quest updatedAt"),
    version: Number(row.version),
  };
}

function projectProjectEvent(row) {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    eventType: String(row.event_type),
    payload: databaseJson(row.payload, "workspace project event payload"),
    createdAt: databaseText(
      row.created_at,
      "workspace project event createdAt",
    ),
  };
}

function projectQuestEvent(row) {
  return {
    id: String(row.id),
    questId: String(row.quest_id),
    sequence: Number(row.sequence),
    eventType: String(row.event_type),
    payload: databaseJson(row.payload, "workspace quest event payload"),
    requestId: row.request_id == null ? null : String(row.request_id),
    createdAt: databaseText(row.created_at, "workspace quest event createdAt"),
  };
}

function projectSourceLink(row, targetType) {
  const targetId = String(
    targetType === "project" ? row.project_id : row.quest_id,
  );
  const itemId = String(row.item_id);
  return {
    id: `${targetType}:${targetId}:item:${itemId}`,
    targetType,
    targetId,
    itemId,
    createdAt: databaseText(row.created_at, "workspace source link createdAt"),
  };
}

function projectContentItem(row) {
  return {
    id: String(row.id),
    requestId: String(row.request_id),
    kind: String(row.kind),
    title: String(row.title),
    body: String(row.body),
    originalUrl: row.original_url == null ? null : String(row.original_url),
    userComment: row.user_comment == null ? null : String(row.user_comment),
    originalBody: row.original_body == null ? null : String(row.original_body),
    originalUserComment:
      row.original_user_comment == null
        ? null
        : String(row.original_user_comment),
    tags: Array.isArray(row.tags) ? row.tags.map(String) : [],
    status: String(row.status),
    capturedAt: databaseText(row.captured_at, "content item capturedAt"),
    archivedAt:
      row.archived_at == null
        ? null
        : databaseText(row.archived_at, "content item archivedAt"),
    createdAt: databaseText(row.created_at, "content item createdAt"),
    updatedAt: databaseText(row.updated_at, "content item updatedAt"),
    version: Number(row.version),
  };
}

function projectTemplateApplyReceipt(row) {
  const normalizedPayload = databaseJson(
    row.normalized_payload,
    "template apply normalized payload",
  );
  return {
    ownerKey: String(row.owner_key),
    requestId: String(row.request_id),
    mode: String(row.mode),
    projectTemplateId:
      row.project_template_id == null ? null : String(row.project_template_id),
    questTemplateId:
      row.quest_template_id == null ? null : String(row.quest_template_id),
    templateVersion: Number(row.template_version),
    payloadHash: String(row.payload_hash),
    normalizedPayload,
    targetProjectId:
      row.target_project_id == null ? null : String(row.target_project_id),
    targetProjectVersion:
      row.target_project_version == null
        ? null
        : Number(row.target_project_version),
    projectId: row.project_id == null ? null : String(row.project_id),
    questIds: Array.isArray(row.quest_ids) ? row.quest_ids.map(String) : [],
    createdAt: databaseText(row.created_at, "template apply createdAt"),
  };
}

function generatedEventType(value) {
  const prefix = "recurrence_";
  if (typeof value !== "string" || !value.startsWith(prefix))
    fail("unsupported recurrence event type");
  const eventType = value.slice(prefix.length).replace("occurrence_", "");
  if (!EVENT_TYPES.includes(eventType))
    fail("unsupported recurrence event type");
  return eventType;
}

function projectTemplateRoot(row, mode, children) {
  const root = {
    ownerKey: String(row.owner_key),
    id: String(row.id),
    requestId: String(row.request_id),
    version: Number(row.version),
    kind: mode,
    children,
    payload:
      mode === "project"
        ? { name: String(row.name), description: String(row.description ?? "") }
        : {
            title: String(row.title),
            notes: String(row.notes ?? ""),
            estimateMinutes:
              row.estimate_minutes == null
                ? null
                : Number(row.estimate_minutes),
            blockedReason:
              row.blocked_reason == null ? null : String(row.blocked_reason),
            position: Number(row.position),
          },
    createdAt: databaseText(row.created_at, "template root createdAt"),
    updatedAt: databaseText(row.updated_at, "template root updatedAt"),
  };
  return root;
}

function projectTemplateChild(row, rootTemplateId, rootTemplateVersion) {
  return {
    ownerKey: String(row.owner_key),
    id: String(row.id),
    requestId: String(row.request_id),
    version: Number(row.version),
    rootTemplateId,
    rootTemplateVersion,
    kind: "quest",
    position: Number(row.position),
    payload: {
      title: String(row.title),
      notes: String(row.notes ?? ""),
      estimateMinutes:
        row.estimate_minutes == null ? null : Number(row.estimate_minutes),
      blockedReason:
        row.blocked_reason == null ? null : String(row.blocked_reason),
    },
    createdAt: databaseText(row.created_at, "template child createdAt"),
    updatedAt: databaseText(row.updated_at, "template child updatedAt"),
  };
}

function projectRecurrenceRow(row, targetProject) {
  const weekdays = Array.isArray(row.weekdays) ? row.weekdays.map(String) : [];
  return {
    ownerKey: String(row.owner_key),
    id: String(row.id),
    requestId: String(row.request_id),
    version: Number(row.version),
    mode: String(row.mode),
    templateId: String(row.template_id),
    templateVersion: Number(row.template_version),
    targetProjectId:
      row.target_project_id == null ? null : String(row.target_project_id),
    targetProjectVersion:
      row.target_project_version == null
        ? null
        : Number(row.target_project_version),
    targetProject,
    timezone: String(row.timezone),
    startDate: databaseDate(row.start_date, "recurrence start date"),
    endDate:
      row.end_date == null
        ? null
        : databaseDate(row.end_date, "recurrence end date"),
    frequency: String(row.frequency),
    interval: Number(row.interval),
    weekdays,
    monthDay:
      row.month_day == null
        ? null
        : String(row.month_day) === "last"
          ? "last"
          : Number(row.month_day),
    dueOffsetDays: Number(row.due_offset_days),
    state: String(row.state),
    createdAt: databaseText(row.created_at, "recurrence createdAt"),
    updatedAt: databaseText(row.updated_at, "recurrence updatedAt"),
  };
}

function projectOccurrenceRow(row, childRequestIds, workspace) {
  return {
    ownerKey: String(row.owner_key),
    id: String(row.id),
    recurrenceId: String(row.recurrence_id),
    occurrenceKey: String(row.occurrence_key),
    version: Number(row.version),
    originalScheduledOn: databaseDate(
      row.original_scheduled_on,
      "occurrence original date",
    ),
    effectiveScheduledOn: databaseDate(
      row.effective_scheduled_on,
      "occurrence effective date",
    ),
    effectiveDueOn: databaseDate(row.effective_due_on, "occurrence due date"),
    state: String(row.state),
    instanceProjectId:
      row.instance_project_id == null ? null : String(row.instance_project_id),
    instanceQuestId:
      row.instance_quest_id == null ? null : String(row.instance_quest_id),
    generatedProjectRequestId:
      row.generated_project_request_id == null
        ? null
        : String(row.generated_project_request_id),
    generatedQuestRequestId:
      row.generated_quest_request_id == null
        ? null
        : String(row.generated_quest_request_id),
    generatedChildRequestIds: childRequestIds,
    workspace,
    createdAt: databaseText(row.created_at, "occurrence createdAt"),
    updatedAt: databaseText(row.updated_at, "occurrence updatedAt"),
  };
}

function projectReceiptRow(row, event, occurrenceById) {
  const normalizedPayload = databaseJson(
    row.normalized_payload,
    "receipt normalized payload",
  );
  const command = String(row.command);
  if (
    !["create", "materialize", "skip", "reschedule", "series_update"].includes(
      command,
    )
  )
    fail("unsupported recurrence command");
  const result = databaseJson(row.result_json, `${command} receipt result`);
  return {
    ownerKey: String(row.owner_key),
    requestId: String(row.request_id),
    command,
    payloadHash: String(row.payload_hash),
    normalizedPayload,
    result,
    createdAt: databaseText(row.created_at, "receipt createdAt"),
  };
}

function projectEventRow(row) {
  const eventType = generatedEventType(row.event_type);
  return {
    ownerKey: String(row.owner_key),
    id: String(row.id),
    recurrenceId: String(row.recurrence_id),
    occurrenceId: row.occurrence_id == null ? null : String(row.occurrence_id),
    requestId: String(row.request_id),
    eventType,
    recurrenceVersion: Number(row.recurrence_version),
    occurrenceVersion:
      row.occurrence_version == null ? null : Number(row.occurrence_version),
    instanceVersion:
      row.instance_version == null ? null : Number(row.instance_version),
    originalScheduledOn:
      row.original_scheduled_on == null
        ? null
        : databaseDate(row.original_scheduled_on, "event original date"),
    previousEffectiveScheduledOn:
      row.previous_effective_scheduled_on == null
        ? null
        : databaseDate(
            row.previous_effective_scheduled_on,
            "event previous date",
          ),
    effectiveScheduledOn:
      row.effective_scheduled_on == null
        ? null
        : databaseDate(row.effective_scheduled_on, "event effective date"),
    previousEffectiveDueOn:
      row.previous_effective_due_on == null
        ? null
        : databaseDate(
            row.previous_effective_due_on,
            "event previous due date",
          ),
    effectiveDueOn:
      row.effective_due_on == null
        ? null
        : databaseDate(row.effective_due_on, "event due date"),
    templateId: String(row.template_id),
    templateVersion: Number(row.template_version),
    payloadHash: String(row.payload_hash),
    details: databaseJson(row.details, "event details"),
    createdAt: databaseText(row.created_at, "event createdAt"),
  };
}

/**
 * Read one owner-scoped recurrence closure from a repeatable-read snapshot.
 * This is intentionally a projection only: it never writes, restores, or
 * enables the held runtime.
 */
export async function readRecurrenceProfileFromDatabase(
  sql,
  { ownerKey = "local", recurrenceId } = {},
) {
  if (ownerKey !== "local") fail("unsupported recurrence owner scope");
  uuid(recurrenceId, "recurrence id");
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const recurrenceRows = await tx`
      SELECT * FROM recurrences
      WHERE owner_key=${ownerKey} AND id=${recurrenceId}
    `;
    if (recurrenceRows.length !== 1) fail("recurrence is missing or ambiguous");
    const recurrenceRow = recurrenceRows[0];
    const mode = String(recurrenceRow.mode);
    const templateId = String(recurrenceRow.template_id);
    if (!["project", "quest"].includes(mode))
      fail("unsupported recurrence mode");
    const eventRows = await tx`
      SELECT * FROM recurrence_events
      WHERE owner_key=${ownerKey} AND recurrence_id=${recurrenceId}
      ORDER BY created_at,id
    `;
    const projectedEvents = eventRows.map(projectEventRow);
    const eventByOccurrence = new Map();
    for (const event of projectedEvents) {
      if (event.occurrenceId === null) continue;
      const list = eventByOccurrence.get(event.occurrenceId) ?? [];
      list.push(event);
      eventByOccurrence.set(event.occurrenceId, list);
    }
    const pins = new Map();
    const addPin = (id, version) =>
      pins.set(templateKey(id, version), { id, version });
    addPin(templateId, Number(recurrenceRow.template_version));
    for (const event of projectedEvents)
      addPin(event.templateId, event.templateVersion);
    const templateRoots = new Map();
    for (const pin of pins.values()) {
      let rootRow;
      let childRows = [];
      if (mode === "project") {
        const rows = await tx`
          SELECT * FROM project_templates
          WHERE owner_key=${ownerKey} AND id=${pin.id}
            AND version=${pin.version}
        `;
        if (rows.length !== 1)
          fail("pinned project template is missing or stale");
        rootRow = rows[0];
        childRows = await tx`
          SELECT * FROM quest_templates
          WHERE owner_key=${ownerKey} AND project_template_id=${pin.id}
          ORDER BY position,id
        `;
      } else {
        const rows = await tx`
          SELECT * FROM quest_templates
          WHERE owner_key=${ownerKey} AND id=${pin.id}
            AND project_template_id IS NULL
            AND version=${pin.version}
        `;
        if (rows.length !== 1)
          fail("pinned quest template is missing or stale");
        rootRow = rows[0];
      }
      const childIds = childRows.map((row) => String(row.id));
      templateRoots.set(templateKey(pin.id, pin.version), {
        root: projectTemplateRoot(rootRow, mode, childIds),
        children: childRows,
      });
    }
    const currentTemplate = templateRoots.get(
      templateKey(templateId, Number(recurrenceRow.template_version)),
    );
    if (!currentTemplate)
      fail("pinned recurrence template is missing or stale");
    const templateIds = [...pins.values()].map((pin) => pin.id);
    const templateApplyRows = await tx`
      SELECT * FROM template_apply_receipts
      WHERE owner_key=${ownerKey}
        AND (
          (project_template_id IS NOT NULL AND project_template_id=ANY(${templateIds}::uuid[]))
          OR
          (quest_template_id IS NOT NULL AND quest_template_id=ANY(${templateIds}::uuid[]))
        )
      ORDER BY created_at,request_id
    `;
    const templateApplyRecords = templateApplyRows
      .filter((row) => {
        const id = row.project_template_id ?? row.quest_template_id;
        return pins.has(templateKey(String(id), Number(row.template_version)));
      })
      .map((row) => ({
        type: "template_apply_receipt",
        record: projectTemplateApplyReceipt(row),
      }));
    let targetProject = null;
    if (recurrenceRow.target_project_id != null) {
      const targetRows = await tx`
        SELECT id,request_id,name,description,state,archived_from_state,
               last_decision,next_action,
               to_char(checkpoint_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS checkpoint_at,
               priority,target_start_date,target_end_date,
               to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
               to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,version
        FROM projects
        WHERE owner_key=${ownerKey} AND id=${recurrenceRow.target_project_id}
      `;
      if (
        targetRows.length !== 1 ||
        Number(targetRows[0].version) <
          Number(recurrenceRow.target_project_version)
      )
        fail("target project closure is missing or stale");
      targetProject = projectWorkspaceProject(targetRows[0]);
    }
    let records = [
      ...[...templateRoots.values()].flatMap(({ root, children }) => [
        { type: "template_root", record: root },
        ...children.map((row) => ({
          type: "template_child",
          record: projectTemplateChild(row, root.id, root.version),
        })),
      ]),
      ...templateApplyRecords,
      {
        type: "recurrence",
        record: projectRecurrenceRow(recurrenceRow, targetProject),
      },
    ];
    const occurrenceById = new Map();
    const occurrenceRows = await tx`
      SELECT * FROM recurrence_occurrences
      WHERE owner_key=${ownerKey} AND recurrence_id=${recurrenceId}
      ORDER BY original_scheduled_on,id
    `;
    for (const row of occurrenceRows) {
      const occurrenceEvents = eventByOccurrence.get(String(row.id)) ?? [];
      const occurrencePin = occurrenceEvents[0] ?? {
        templateId,
        templateVersion: Number(recurrenceRow.template_version),
      };
      const pinnedTemplate = templateRoots.get(
        templateKey(occurrencePin.templateId, occurrencePin.templateVersion),
      );
      if (!pinnedTemplate) fail("occurrence template pin is missing or stale");
      const pinnedChildRows = pinnedTemplate.children;
      const pinnedChildIds = pinnedTemplate.root.children;
      let childRequests = [];
      let generatedProject = null;
      let generatedQuest = null;
      if (mode === "project") {
        childRequests = await tx`
          SELECT q.id,q.request_id,q.project_id,q.title,q.notes,
                 q.estimate_minutes,q.status,q.blocked_reason,q.source_item_id,
                 q.parent_quest_id,q.milestone_id,q.priority,q.target_start_date,
                 q.target_end_date,
                 to_char(q.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
                 to_char(q.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,q.version,
                 q.recurrence_generated_request_id,
                 q.source_template_id,
                 q.source_template_kind,
                 q.source_template_version,
                 qt.position AS template_position
          FROM quests q
          LEFT JOIN quest_templates qt
            ON qt.owner_key=q.owner_key
           AND qt.id=q.source_template_id
           AND qt.version=q.source_template_version
          WHERE q.owner_key=${ownerKey}
            AND q.recurrence_id=${recurrenceId}
            AND q.recurrence_occurrence_key=${String(row.occurrence_key)}
            AND q.recurrence_generated_request_id IS NOT NULL
          ORDER BY qt.position,qt.id,q.id
        `;
        if (row.state === "materialized") {
          if (row.instance_project_id == null)
            fail("materialized project occurrence has no generated project");
          const projectRows = await tx`
            SELECT id,request_id,name,description,state,archived_from_state,
                   last_decision,next_action,
                   to_char(checkpoint_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS checkpoint_at,
                   priority,target_start_date,target_end_date,
                   to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
                   to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,version,
                   recurrence_id,recurrence_occurrence_key,
                   recurrence_generated_request_id,source_template_id,
                   source_template_kind,source_template_version
            FROM projects
            WHERE owner_key=${ownerKey} AND id=${row.instance_project_id}
          `;
          if (
            projectRows.length !== 1 ||
            String(projectRows[0].recurrence_id) !== recurrenceId ||
            String(projectRows[0].recurrence_occurrence_key) !==
              String(row.occurrence_key) ||
            String(projectRows[0].source_template_id) !==
              occurrencePin.templateId ||
            String(projectRows[0].source_template_kind) !== "project" ||
            Number(projectRows[0].source_template_version) !==
              Number(occurrencePin.templateVersion) ||
            String(projectRows[0].recurrence_generated_request_id) !==
              String(row.generated_project_request_id)
          )
            fail("generated project provenance is incomplete");
          generatedProject = projectWorkspaceProject(projectRows[0]);
          if (childRequests.length !== pinnedChildIds.length)
            fail("generated quest closure is incomplete");
          const childById = new Map(
            pinnedChildRows.map((child) => [String(child.id), child]),
          );
          for (const child of childRequests) {
            const sourceId = String(child.source_template_id ?? "");
            const pinned = childById.get(sourceId);
            if (
              !pinned ||
              String(child.source_template_kind) !== "quest" ||
              Number(child.source_template_version) !==
                Number(pinned.version) ||
              String(child.project_id) !== String(row.instance_project_id) ||
              child.template_position == null ||
              Number(child.template_position) !== Number(pinned.position)
            )
              fail("generated quest provenance is incomplete");
          }
        } else if (childRequests.length) {
          fail("non-materialized occurrence has generated quest rows");
        }
      } else if (row.state === "materialized") {
        if (row.instance_quest_id == null)
          fail("materialized quest occurrence has no generated quest");
        const questRows = await tx`
          SELECT id,request_id,project_id,title,notes,estimate_minutes,status,
                 blocked_reason,source_item_id,parent_quest_id,milestone_id,
                 priority,target_start_date,target_end_date,
                 to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
                 to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,version,
                 recurrence_id,recurrence_occurrence_key,
                 recurrence_generated_request_id,source_template_id,
                 source_template_kind,source_template_version
          FROM quests
          WHERE owner_key=${ownerKey} AND id=${row.instance_quest_id}
        `;
        if (
          questRows.length !== 1 ||
          String(questRows[0].recurrence_id) !== recurrenceId ||
          String(questRows[0].recurrence_occurrence_key) !==
            String(row.occurrence_key) ||
          String(questRows[0].recurrence_generated_request_id) !==
            String(row.generated_quest_request_id) ||
          String(questRows[0].project_id ?? "") !==
            String(
              occurrenceEvents[0]?.details?.targetProjectId ??
                recurrenceRow.target_project_id ??
                "",
            ) ||
          String(questRows[0].source_template_id) !==
            occurrencePin.templateId ||
          String(questRows[0].source_template_kind) !== "quest" ||
          Number(questRows[0].source_template_version) !==
            Number(occurrencePin.templateVersion)
        )
          fail("generated quest provenance is incomplete");
        generatedQuest = projectWorkspaceQuest(questRows[0]);
      }
      const firstEventDetails = occurrenceEvents[0]?.details ?? null;
      const hasEventTargetPin =
        firstEventDetails !== null &&
        (Object.hasOwn(firstEventDetails, "targetProjectId") ||
          Object.hasOwn(firstEventDetails, "targetProjectVersion"));
      if (
        hasEventTargetPin &&
        Object.hasOwn(firstEventDetails, "targetProjectId") !==
          Object.hasOwn(firstEventDetails, "targetProjectVersion")
      )
        fail("occurrence target project id/version must be paired");
      const targetProjectPinId = hasEventTargetPin
        ? firstEventDetails.targetProjectId
        : (recurrenceRow.target_project_id ?? null);
      const targetProjectPinVersion = hasEventTargetPin
        ? firstEventDetails.targetProjectVersion
        : (recurrenceRow.target_project_version ?? null);
      let workspaceTargetProject = null;
      if (targetProjectPinId !== null) {
        const targetRows = await tx`
          SELECT id,request_id,name,description,state,archived_from_state,
                 last_decision,next_action,
                 to_char(checkpoint_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS checkpoint_at,
                 priority,target_start_date,target_end_date,
                 to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
                 to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,version
          FROM projects
          WHERE owner_key=${ownerKey} AND id=${targetProjectPinId}
        `;
        if (
          targetRows.length !== 1 ||
          Number(targetRows[0].version) < Number(targetProjectPinVersion)
        )
          fail("occurrence target project closure is missing or stale");
        workspaceTargetProject = projectWorkspaceProject(targetRows[0]);
      }
      const workspaceProjectIds = [
        ...new Set(
          [workspaceTargetProject?.id, generatedProject?.id].filter(Boolean),
        ),
      ];
      const workspaceQuestIds = [
        ...(generatedQuest ? [generatedQuest.id] : []),
        ...childRequests.map((child) => String(child.id)),
      ];
      const generatedQuests = [
        ...(generatedQuest ? [generatedQuest] : []),
        ...childRequests,
      ];
      if (
        generatedQuests.some(
          (quest) =>
            quest.parent_quest_id != null || quest.milestone_id != null,
        )
      )
        fail(
          "selected recurrence workspace has unsupported quest grouping references",
        );
      if (generatedProject) {
        const milestoneRows = await tx`
          SELECT id FROM project_milestones
          WHERE owner_key=${ownerKey} AND project_id=${generatedProject.id}
          LIMIT 1
        `;
        if (milestoneRows.length)
          fail("selected recurrence workspace has unsupported milestones");
        const prerequisiteRows = workspaceQuestIds.length
          ? await tx`
              SELECT id FROM quest_prerequisites
              WHERE owner_key=${ownerKey} AND project_id=${generatedProject.id}
                AND (quest_id=ANY(${workspaceQuestIds}::uuid[]) OR prerequisite_quest_id=ANY(${workspaceQuestIds}::uuid[]))
              LIMIT 1
            `
          : [];
        if (prerequisiteRows.length)
          fail("selected recurrence workspace has unsupported prerequisites");
      }
      if (workspaceQuestIds.length) {
        const runRows = await tx`
          SELECT id FROM agent_runs
          WHERE owner_key=${ownerKey} AND quest_id=ANY(${workspaceQuestIds}::uuid[])
          LIMIT 1
        `;
        if (runRows.length)
          fail("selected recurrence workspace has unsupported agent runs");
      }
      const projectEvents = workspaceProjectIds.length
        ? await tx`
            SELECT id,project_id,event_type,payload,
                   to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
            FROM project_events
            WHERE owner_key=${ownerKey} AND project_id=ANY(${workspaceProjectIds}::uuid[])
            ORDER BY project_id,created_at,id
          `
        : [];
      const questEvents = workspaceQuestIds.length
        ? await tx`
            SELECT id,quest_id,sequence,event_type,payload,request_id,
                   to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
            FROM quest_events
            WHERE owner_key=${ownerKey} AND quest_id=ANY(${workspaceQuestIds}::uuid[])
            ORDER BY quest_id,sequence,id
          `
        : [];
      const projectLinks = workspaceProjectIds.length
        ? await tx`
            SELECT project_id,item_id,
                   to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
            FROM project_library_items
            WHERE project_id=ANY(${workspaceProjectIds}::uuid[])
            ORDER BY project_id,item_id
          `
        : [];
      const questLinks = workspaceQuestIds.length
        ? await tx`
            SELECT quest_id,item_id,
                   to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
            FROM quest_library_items
            WHERE quest_id=ANY(${workspaceQuestIds}::uuid[])
            ORDER BY quest_id,item_id
          `
        : [];
      const linkedContentItemIds = [
        ...new Set([
          ...projectLinks.map((link) => String(link.item_id)),
          ...questLinks.map((link) => String(link.item_id)),
          ...(generatedQuest?.sourceItemId
            ? [generatedQuest.sourceItemId]
            : []),
          ...childRequests
            .map((child) => child.source_item_id)
            .filter((itemId) => itemId != null)
            .map(String),
        ]),
      ];
      const contentRows = linkedContentItemIds.length
        ? await tx`
            SELECT id,request_id,kind,title,body,original_url,user_comment,
                   original_body,original_user_comment,tags,status,
                   to_char(captured_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS captured_at,
                   to_char(archived_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS archived_at,
                   to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
                   to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,version
            FROM content_items
            WHERE owner_key=${ownerKey} AND id=ANY(${linkedContentItemIds}::uuid[])
            ORDER BY id
          `
        : [];
      if (contentRows.length !== linkedContentItemIds.length)
        fail("workspace source content closure is missing or stale");
      const workspace = {
        generatedProject,
        generatedQuest,
        generatedChildren: childRequests.map((child) =>
          projectWorkspaceQuest(child),
        ),
        targetProject: workspaceTargetProject,
        projectEvents: projectEvents.map(projectProjectEvent),
        questEvents: questEvents.map(projectQuestEvent),
        sourceLinks: [
          ...projectLinks.map((link) => projectSourceLink(link, "project")),
          ...questLinks.map((link) => projectSourceLink(link, "quest")),
        ],
        contentItems: contentRows.map(projectContentItem),
      };
      const occurrenceRecord = projectOccurrenceRow(
        row,
        childRequests.map((child) =>
          String(child.recurrence_generated_request_id),
        ),
        workspace,
      );
      occurrenceById.set(occurrenceRecord.id, occurrenceRecord);
      records.push({
        type: "recurrence_occurrence",
        record: occurrenceRecord,
      });
    }
    const eventByRequest = new Map(
      projectedEvents.map((event) => [event.requestId, event]),
    );
    const receiptRows = await tx`
      SELECT DISTINCT r.*
      FROM recurrence_receipts r
      JOIN recurrence_events e
        ON e.owner_key=r.owner_key AND e.request_id=r.request_id
      WHERE r.owner_key=${ownerKey} AND e.recurrence_id=${recurrenceId}
      ORDER BY r.created_at,r.request_id
    `;
    for (const row of receiptRows)
      records.push({
        type: "recurrence_receipt",
        record: projectReceiptRow(
          row,
          eventByRequest.get(String(row.request_id)),
          occurrenceById,
        ),
      });
    for (const event of projectedEvents)
      records.push({
        type: "recurrence_event",
        record: event,
      });
    const reachableProjects = new Set();
    const reachableQuests = new Set();
    if (targetProject) reachableProjects.add(targetProject.id);
    for (const wrapper of records) {
      if (wrapper.type !== "recurrence_occurrence") continue;
      const workspace = wrapper.record.workspace;
      if (workspace.targetProject)
        reachableProjects.add(workspace.targetProject.id);
      if (workspace.generatedProject)
        reachableProjects.add(workspace.generatedProject.id);
      if (workspace.generatedQuest)
        reachableQuests.add(workspace.generatedQuest.id);
      for (const child of workspace.generatedChildren)
        reachableQuests.add(child.id);
    }
    records = records.filter((wrapper) => {
      if (wrapper.type !== "template_apply_receipt") return true;
      const receipt = wrapper.record;
      if (
        receipt.projectId !== null &&
        !reachableProjects.has(receipt.projectId)
      )
        return false;
      if (
        receipt.targetProjectId !== null &&
        !reachableProjects.has(receipt.targetProjectId)
      )
        return false;
      return receipt.questIds.every((id) => reachableQuests.has(id));
    });
    return buildRecurrenceProfile({ ownerKey, records });
  });
}

export const projectRecurrenceProfileFromDatabase =
  readRecurrenceProfileFromDatabase;

export function createSyntheticRecurrenceProfileFixture() {
  const ownerKey = "local";
  const templateId = "00000000-0000-4000-8000-000000000001";
  const childId = "00000000-0000-4000-8000-000000000002";
  const recurrenceId = "00000000-0000-4000-8000-000000000003";
  const occurrenceId = "00000000-0000-4000-8000-000000000004";
  const receiptId = "00000000-0000-4000-8000-000000000005";
  const eventId = "00000000-0000-4000-8000-000000000006";
  const occurrenceKey = `${recurrenceId}:2026-03-02`;
  const generatedProjectRequestId = deterministicGeneratedRequestId({
    ownerKey,
    recurrenceId,
    occurrenceKey,
    occurrenceId,
    processKind: "project",
    templateId,
    templateVersion: 3,
  });
  const generatedChildRequestId = deterministicGeneratedRequestId({
    ownerKey,
    recurrenceId,
    occurrenceKey,
    occurrenceId,
    processKind: "project-child",
    templateId,
    templateVersion: 3,
    childTemplateId: childId,
    childTemplateVersion: 2,
    childPosition: 0,
  });
  const occurrence = {
    ownerKey,
    id: occurrenceId,
    recurrenceId,
    occurrenceKey,
    version: 2,
    originalScheduledOn: "2026-03-02",
    effectiveScheduledOn: "2026-03-04",
    effectiveDueOn: "2026-03-06",
    state: "materialized",
    instanceProjectId: "00000000-0000-4000-8000-000000000007",
    instanceQuestId: null,
    generatedProjectRequestId,
    generatedQuestRequestId: null,
    generatedChildRequestIds: [generatedChildRequestId],
    workspace: {
      generatedProject: {
        id: "00000000-0000-4000-8000-000000000007",
        requestId: generatedProjectRequestId,
        name: "Synthetic recurring project",
        description: "Synthetic project instance",
        state: "idea",
        archivedFromState: null,
        lastDecision: "",
        nextAction: "",
        checkpointAt: null,
        priority: 0,
        targetStartDate: null,
        targetEndDate: null,
        createdAt: "2026-03-02T12:00:00.000Z",
        updatedAt: "2026-03-02T12:00:00.000Z",
        version: 1,
      },
      generatedQuest: null,
      generatedChildren: [
        {
          id: "00000000-0000-4000-8000-000000000009",
          requestId: generatedChildRequestId,
          projectId: "00000000-0000-4000-8000-000000000007",
          title: "Synthetic quest",
          notes: "Synthetic quest instance",
          estimateMinutes: 15,
          status: "ready",
          blockedReason: null,
          sourceItemId: null,
          parentQuestId: null,
          milestoneId: null,
          priority: 0,
          targetStartDate: null,
          targetEndDate: null,
          createdAt: "2026-03-02T12:00:00.000Z",
          updatedAt: "2026-03-02T12:00:00.000Z",
          version: 1,
        },
      ],
      targetProject: null,
      contentItems: [],
      projectEvents: [],
      questEvents: [],
      sourceLinks: [],
    },
    createdAt: "2026-03-02T12:00:00.000Z",
    updatedAt: "2026-03-02T12:30:00.000Z",
  };
  const normalizedPayload = {
    recurrenceId,
    occurrenceKey,
    occurrenceVersion: occurrence.version,
    effectiveScheduledOn: occurrence.effectiveScheduledOn,
    effectiveDueOn: occurrence.effectiveDueOn,
  };
  const receipt = {
    ownerKey,
    requestId: receiptId,
    command: "materialize",
    payloadHash: sha256(canonicalJson(normalizedPayload)),
    normalizedPayload,
    result: {
      requestId: receiptId,
      recurrenceId,
      occurrenceId,
      occurrenceKey,
      recurrenceVersion: 4,
      occurrenceVersion: occurrence.version,
      instanceVersion: 1,
      state: "materialized",
      originalScheduledOn: occurrence.originalScheduledOn,
      effectiveScheduledOn: occurrence.effectiveScheduledOn,
      effectiveDueOn: occurrence.effectiveDueOn,
      projectId: occurrence.instanceProjectId,
      questIds: [occurrence.workspace.generatedChildren[0].id],
      generatedProjectRequestId,
      generatedQuestRequestId: null,
    },
    createdAt: "2026-03-02T12:00:00.000Z",
  };
  const records = [
    {
      type: "template_root",
      record: {
        ownerKey,
        id: templateId,
        requestId: "00000000-0000-4000-8000-000000000010",
        version: 3,
        kind: "project",
        children: [childId],
        payload: { title: "Synthetic recurring project" },
        createdAt: "2026-03-01T12:00:00.000Z",
        updatedAt: "2026-03-01T12:00:00.000Z",
      },
    },
    {
      type: "template_child",
      record: {
        ownerKey,
        id: childId,
        requestId: "00000000-0000-4000-8000-000000000011",
        version: 2,
        rootTemplateId: templateId,
        rootTemplateVersion: 3,
        kind: "quest",
        position: 0,
        payload: { title: "Synthetic quest" },
        createdAt: "2026-03-01T12:00:00.000Z",
        updatedAt: "2026-03-01T12:00:00.000Z",
      },
    },
    {
      type: "recurrence",
      record: {
        ownerKey,
        id: recurrenceId,
        requestId: "00000000-0000-4000-8000-000000000008",
        version: 4,
        mode: "project",
        templateId,
        templateVersion: 3,
        targetProjectId: null,
        targetProjectVersion: null,
        targetProject: null,
        timezone: "UTC",
        startDate: "2026-03-02",
        endDate: null,
        frequency: "weekly",
        interval: 1,
        weekdays: ["MO"],
        monthDay: null,
        dueOffsetDays: 2,
        state: "active",
        createdAt: "2026-03-01T12:00:00.000Z",
        updatedAt: "2026-03-02T12:00:00.000Z",
      },
    },
    { type: "recurrence_occurrence", record: occurrence },
    { type: "recurrence_receipt", record: receipt },
    {
      type: "recurrence_event",
      record: {
        ownerKey,
        id: eventId,
        recurrenceId,
        occurrenceId,
        requestId: receiptId,
        eventType: "materialized",
        recurrenceVersion: 4,
        occurrenceVersion: occurrence.version,
        instanceVersion: null,
        originalScheduledOn: occurrence.originalScheduledOn,
        previousEffectiveScheduledOn: null,
        effectiveScheduledOn: occurrence.effectiveScheduledOn,
        previousEffectiveDueOn: null,
        effectiveDueOn: occurrence.effectiveDueOn,
        templateId,
        templateVersion: 3,
        payloadHash: receipt.payloadHash,
        details: {
          projectId: receipt.result.projectId,
          questIds: receipt.result.questIds,
          generatedProjectRequestId: receipt.result.generatedProjectRequestId,
          generatedQuestRequestId: receipt.result.generatedQuestRequestId,
        },
        createdAt: "2026-03-02T12:00:00.000Z",
      },
    },
  ];
  return buildRecurrenceProfile({ ownerKey, records });
}
