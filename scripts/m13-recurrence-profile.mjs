import { createHash } from "node:crypto";

export const RECURRENCE_PROFILE_FORMAT = "momentum-recurrence-recovery";
export const RECURRENCE_PROFILE_VERSION = 1;
export const RECURRENCE_RECORD_ORDER = [
  "template_root",
  "template_child",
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
  template_root: ["ownerKey", "id", "version", "kind", "children", "payload"],
  template_child: [
    "ownerKey",
    "id",
    "version",
    "rootTemplateId",
    "kind",
    "position",
    "payload",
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
    "timezone",
    "startDate",
    "endDate",
    "frequency",
    "interval",
    "weekdays",
    "monthDay",
    "dueOffsetDays",
    "state",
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

function validateTemplateRoot(record, ownerKey, ids) {
  ensureOwner(record, ownerKey);
  uuid(record.id, "template root id");
  positiveInt(record.version, "template root version");
  if (!["project", "quest"].includes(record.kind))
    fail("template root kind is invalid");
  if (!Array.isArray(record.children))
    fail("template root children must be an array");
  if (new Set(record.children).size !== record.children.length)
    fail("template root children repeat an id");
  record.children.forEach((id) => uuid(id, "template child id"));
  object(record.payload, "template root payload");
  ids.templateRoots.set(record.id, record);
}

function validateTemplateChild(record, ownerKey, ids) {
  ensureOwner(record, ownerKey);
  uuid(record.id, "template child id");
  positiveInt(record.version, "template child version");
  uuid(record.rootTemplateId, "template child root id");
  if (record.kind !== "quest") fail("template child kind is invalid");
  boundedInt(record.position, "template child position", 0, 2147483647);
  object(record.payload, "template child payload");
  ids.templateChildren.set(record.id, record);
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
  ids.recurrences.set(record.id, record);
}

function deterministicRequestTuple(input) {
  const fields = [
    "ownerKey",
    "recurrenceId",
    "occurrenceKey",
    "processKind",
    "templateId",
    "templateVersion",
    "childTemplateId",
    "childTemplateVersion",
    "childPosition",
  ];
  return [
    "momentum:m13:generated-request:v1",
    ...fields.map((field) => input[field] ?? null),
  ];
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
  const digest = createHash("sha256")
    .update(canonicalJson(deterministicRequestTuple(tupleInput)), "utf8")
    .digest();
  digest[6] = (digest[6] & 0x0f) | 0x40;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = digest.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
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
  exactKeys(
    record.result,
    [
      "recurrenceId",
      "occurrenceId",
      "recurrenceVersion",
      "occurrenceVersion",
      "generatedRequestIds",
    ],
    "receipt result",
  );
  uuid(record.result.recurrenceId, "receipt result recurrence id");
  uuid(record.result.occurrenceId, "receipt result occurrence id");
  positiveInt(
    record.result.recurrenceVersion,
    "receipt result recurrence version",
  );
  positiveInt(
    record.result.occurrenceVersion,
    "receipt result occurrence version",
  );
  if (
    !Array.isArray(record.result.generatedRequestIds) ||
    record.result.generatedRequestIds.some((id) => !UUID_V4.test(id))
  )
    fail("receipt result generated request ids are invalid");
  instant(record.createdAt, "receipt createdAt");
  ids.receipts.set(record.requestId, record);
}

function validateEvent(record, ownerKey, ids) {
  ensureOwner(record, ownerKey);
  uuid(record.id, "event id");
  uuid(record.recurrenceId, "event recurrence id");
  uuid(record.occurrenceId, "event occurrence id");
  uuid(record.requestId, "event request id");
  if (!EVENT_TYPES.includes(record.eventType)) fail("event type is invalid");
  positiveInt(record.recurrenceVersion, "event recurrence version");
  positiveInt(record.occurrenceVersion, "event occurrence version");
  if (record.instanceVersion !== null)
    positiveInt(record.instanceVersion, "event instance version");
  validDate(record.originalScheduledOn, "event originalScheduledOn");
  nullableDate(
    record.previousEffectiveScheduledOn,
    "event previousEffectiveScheduledOn",
  );
  validDate(record.effectiveScheduledOn, "event effectiveScheduledOn");
  nullableDate(record.previousEffectiveDueOn, "event previousEffectiveDueOn");
  validDate(record.effectiveDueOn, "event effectiveDueOn");
  uuid(record.templateId, "event template id");
  positiveInt(record.templateVersion, "event template version");
  hash(record.payloadHash, "event payloadHash");
  object(record.details, "event details");
  instant(record.createdAt, "event createdAt");
  ids.events.set(record.id, record);
}

function validateCrossReferences(records, ids, ownerKey) {
  const eventsByRequest = new Map();
  const activeDates = new Set();
  for (const record of records) {
    if (record.type === "template_root") {
      const childRows = record.record.children.map((childId) =>
        ids.templateChildren.get(childId),
      );
      const positions = childRows.map((child) => child?.position);
      if (new Set(positions).size !== positions.length)
        fail("template child positions are not unique");
      for (const childId of record.record.children) {
        const child = ids.templateChildren.get(childId);
        if (!child || child.rootTemplateId !== record.id)
          fail("template child closure is incomplete");
      }
    }
    if (record.type === "template_child") {
      const root = ids.templateRoots.get(record.record.rootTemplateId);
      if (!root || !root.children.includes(record.id))
        fail("template child parent closure is invalid");
    }
    if (record.type === "recurrence") {
      const template = ids.templateRoots.get(record.record.templateId);
      if (!template || template.version !== record.record.templateVersion)
        fail("recurrence template pin is unresolved");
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
      const expectedRoot = deterministicGeneratedRequestId({
        ownerKey,
        recurrenceId: recurrence.id,
        occurrenceKey: occurrence.occurrenceKey,
        processKind: expectedProject ? "project" : "quest",
        templateId: recurrence.templateId,
        templateVersion: recurrence.templateVersion,
      });
      const actualRoot = expectedProject
        ? occurrence.generatedProjectRequestId
        : occurrence.generatedQuestRequestId;
      if (actualRoot !== null && actualRoot !== expectedRoot)
        fail("generated root request id is not deterministic");
      const root = ids.templateRoots.get(recurrence.templateId);
      const expectedChildren = root.children.map((childId) => {
        const child = ids.templateChildren.get(childId);
        return deterministicGeneratedRequestId({
          ownerKey,
          recurrenceId: recurrence.id,
          occurrenceKey: occurrence.occurrenceKey,
          processKind: "quest-child",
          templateId: recurrence.templateId,
          templateVersion: recurrence.templateVersion,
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
      const occurrence = ids.occurrences.get(receipt.result.occurrenceId);
      const recurrence = ids.recurrences.get(receipt.result.recurrenceId);
      if (
        !occurrence ||
        !recurrence ||
        occurrence.recurrenceId !== recurrence.id
      )
        fail("receipt result references an invalid occurrence");
      if (
        receipt.result.recurrenceVersion !== recurrence.version ||
        receipt.result.occurrenceVersion !== occurrence.version
      )
        fail("receipt result version is stale");
      const generated = [
        occurrence.generatedProjectRequestId,
        occurrence.generatedQuestRequestId,
        ...occurrence.generatedChildRequestIds,
      ].filter(Boolean);
      if (
        canonicalJson(receipt.result.generatedRequestIds) !==
        canonicalJson(generated)
      )
        fail("receipt generated request result is incomplete");
      if (generated.includes(receipt.requestId))
        fail("caller receipt request id is reused as generated request id");
      if (
        receipt.normalizedPayload.recurrenceId !== recurrence.id ||
        receipt.normalizedPayload.occurrenceKey !== occurrence.occurrenceKey
      )
        fail("receipt normalized payload targets the wrong occurrence");
    }
    if (record.type === "recurrence_event") {
      const event = record.record;
      const occurrence = ids.occurrences.get(event.occurrenceId);
      const recurrence = ids.recurrences.get(event.recurrenceId);
      const receipt = ids.receipts.get(event.requestId);
      if (
        !occurrence ||
        !recurrence ||
        occurrence.recurrenceId !== recurrence.id
      )
        fail("event target is unresolved");
      if (!receipt) fail("event has no matching command receipt");
      if (event.eventType !== RECURRENCE_COMMAND_EVENT_TYPES[receipt.command])
        fail("event type does not match its command");
      if (event.payloadHash !== receipt.payloadHash)
        fail("event payload hash does not match its receipt");
      if (
        event.recurrenceVersion !== recurrence.version ||
        event.occurrenceVersion !== occurrence.version
      )
        fail("event version is stale");
      if (
        event.originalScheduledOn !== occurrence.originalScheduledOn ||
        event.effectiveScheduledOn !== occurrence.effectiveScheduledOn ||
        event.effectiveDueOn !== occurrence.effectiveDueOn
      )
        fail("event date projection does not match occurrence");
      if (
        event.templateId !== recurrence.templateId ||
        event.templateVersion !== recurrence.templateVersion
      )
        fail("event template pin does not match recurrence");
      if (eventsByRequest.has(event.requestId))
        fail("a command receipt has more than one event");
      eventsByRequest.set(event.requestId, event);
    }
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
    const key = `${wrapper.type}:${wrapper.id}`;
    if (seen.has(key)) fail("duplicate recurrence record key");
    seen.add(key);
    const expectedId =
      wrapper.type === "recurrence_receipt"
        ? wrapper.record.requestId
        : wrapper.record.id;
    if (wrapper.id !== expectedId)
      fail("record wrapper id does not match record identity");
    if (wrapper.type === "template_root")
      validateTemplateRoot(wrapper.record, profile.ownerKey, ids);
    if (wrapper.type === "template_child")
      validateTemplateChild(wrapper.record, profile.ownerKey, ids);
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
    return order || left.id.localeCompare(right.id);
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
    processKind: "project",
    templateId,
    templateVersion: 3,
  });
  const generatedChildRequestId = deterministicGeneratedRequestId({
    ownerKey,
    recurrenceId,
    occurrenceKey,
    processKind: "quest-child",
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
      recurrenceId,
      occurrenceId,
      recurrenceVersion: 4,
      occurrenceVersion: occurrence.version,
      generatedRequestIds: [generatedProjectRequestId, generatedChildRequestId],
    },
    createdAt: "2026-03-02T12:00:00.000Z",
  };
  const records = [
    {
      type: "template_root",
      record: {
        ownerKey,
        id: templateId,
        version: 3,
        kind: "project",
        children: [childId],
        payload: { title: "Synthetic recurring project" },
      },
    },
    {
      type: "template_child",
      record: {
        ownerKey,
        id: childId,
        version: 2,
        rootTemplateId: templateId,
        kind: "quest",
        position: 0,
        payload: { title: "Synthetic quest" },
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
        timezone: "UTC",
        startDate: "2026-03-02",
        endDate: null,
        frequency: "weekly",
        interval: 1,
        weekdays: ["MO"],
        monthDay: null,
        dueOffsetDays: 2,
        state: "active",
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
        details: { generatedRequestIds: receipt.result.generatedRequestIds },
        createdAt: "2026-03-02T12:00:00.000Z",
      },
    },
  ];
  return buildRecurrenceProfile({ ownerKey, records });
}
