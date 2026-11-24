import { createHash } from "node:crypto";
import {
  normalizeFollowUpActionRequest,
  followUpActionPayloadHash,
  followUpResultChecksum,
  transitionFollowUp,
} from "../lib/m25-follow-up-transition.mjs";

export const PEOPLE_PROFILE_ID = "m25.people-recovery";
export const PEOPLE_PROFILE_VERSION = 1;
export const PEOPLE_PROFILE_RECORD_TYPES = Object.freeze([
  "person",
  "person_alias",
  "person_field_source",
  "person_version",
  "person_source_tuple",
  "person_merge_candidate",
  "person_identity_decision",
  "content_item",
  "gallery_occurrence",
  "project",
  "milestone",
  "quest",
  "attachment",
  "person_interaction",
  "person_interaction_version",
  "person_interaction_source",
  "person_relationship",
  "person_relationship_removal",
  "person_follow_up_action",
]);
export const MAX_CONTACT_CHANNELS = 100;
export const MAX_CONTACT_STRING_LENGTH = 2000;
export const MAX_SELECTED_PEOPLE = 100;
export const MAX_PROFILE_RECORDS = 20000;

const OWNER_KEY = "local";
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/;

const PERSON_FIELDS = [
  "id",
  "ownerKey",
  "requestId",
  "displayName",
  "normalizedDisplayName",
  "organization",
  "contactChannels",
  "notes",
  "version",
  "createdAt",
  "updatedAt",
];
const PERSON_VERSION_FIELDS = [
  "id",
  "ownerKey",
  "personId",
  "version",
  "displayName",
  "normalizedDisplayName",
  "organization",
  "contactChannels",
  "notes",
  "aliases",
  "recordedAt",
];
const PERSON_ALIAS_FIELDS = [
  "id",
  "ownerKey",
  "personId",
  "alias",
  "normalizedAlias",
  "sourceItemId",
  "sourceItemVersion",
  "sourceChecksumSha256",
  "sourceChecksumStatus",
  "createdAt",
];
const SOURCE_TUPLE_FIELDS = [
  "id",
  "ownerKey",
  "personId",
  "fieldName",
  "fieldKey",
  "sourceItemId",
  "sourceItemVersion",
  "sourceChecksumSha256",
  "sourceLocator",
];
const PERSON_FIELD_SOURCE_FIELDS = [
  "id",
  "ownerKey",
  "personId",
  "fieldName",
  "fieldKey",
  "sourceItemId",
  "sourceItemVersion",
  "sourceChecksumSha256",
  "sourceChecksumStatus",
  "sourceLocator",
  "createdAt",
];
const PERSON_MERGE_CANDIDATE_FIELDS = [
  "id",
  "ownerKey",
  "leftPersonId",
  "rightPersonId",
  "evidence",
  "status",
  "version",
  "decidedAt",
  "createdAt",
  "updatedAt",
];
const PERSON_IDENTITY_DECISION_FIELDS = [
  "id",
  "ownerKey",
  "candidateId",
  "requestId",
  "fromStatus",
  "toStatus",
  "candidateVersion",
  "decidedAt",
];
const INTERACTION_FIELDS = [
  "id",
  "ownerKey",
  "requestId",
  "requestPayloadHash",
  "personId",
  "occurredAt",
  "summary",
  "channel",
  "followUpOn",
  "followUpStatus",
  "followUpSnoozedUntil",
  "followUpCompletedAt",
  "sourceItemId",
  "sourceItemVersion",
  "version",
  "createdAt",
  "updatedAt",
];
const INTERACTION_VERSION_FIELDS = [
  "id",
  "ownerKey",
  "interactionId",
  "version",
  "occurredAt",
  "summary",
  "channel",
  "followUpOn",
  "followUpStatus",
  "followUpSnoozedUntil",
  "followUpCompletedAt",
  "sourceItemId",
  "sourceItemVersion",
  "recordedAt",
];
const INTERACTION_SOURCE_FIELDS = [
  "id",
  "ownerKey",
  "interactionId",
  "fieldName",
  "fieldKey",
  "sourceItemId",
  "sourceItemVersion",
  "sourceLocator",
  "importBatchKey",
  "recordedAt",
];
const RELATIONSHIP_FIELDS = [
  "id",
  "ownerKey",
  "requestId",
  "personId",
  "libraryItemId",
  "projectId",
  "questId",
  "version",
  "removedAt",
  "removedRequestId",
  "createdAt",
  "updatedAt",
];
const RELATIONSHIP_REMOVAL_FIELDS = [
  "id",
  "ownerKey",
  "relationshipId",
  "relationshipVersion",
  "requestId",
  "removedAt",
];
const FOLLOW_UP_ACTION_FIELDS = [
  "id",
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
  "resultingVersion",
  "fromStatus",
  "toStatus",
  "fromFollowUpOn",
  "toFollowUpOn",
  "snoozedUntil",
  "payloadHash",
  "resultChecksum",
  "resultCreatedAt",
  "resultUpdatedAt",
  "calendarOn",
  "recordedAt",
];
const GALLERY_OCCURRENCE_FIELDS = [
  "ownerKey",
  "occurrenceKey",
  "contentItemId",
  "sourceVersion",
  "sourceChecksumSha256",
  "occurrenceLocator",
  "sourcePosition",
  "rawReference",
  "rawTarget",
  "rawFragment",
  "rawPipe",
  "caption",
  "altText",
  "confirmedWidth",
  "status",
  "attachmentId",
  "createdAt",
  "updatedAt",
];

export class PeopleProfileError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "PeopleProfileError";
    this.code = code;
  }
}

/** Normalize the owner-approved, explicit People selection before any read. */
export function peopleRecoverySelection({
  personIds,
  includePrivateContacts = false,
}) {
  if (typeof includePrivateContacts !== "boolean")
    fail("invalid_contact_mode", "private contact mode must be boolean");
  if (!Array.isArray(personIds) || personIds.length === 0)
    fail("invalid_selection", "People recovery requires explicit person IDs");
  const ids = personIds.map((value) => id(value, "selection.personId"));
  if (ids.length > MAX_SELECTED_PEOPLE)
    fail(
      "selection_too_large",
      "People recovery selection exceeds the supported bound",
    );
  if (new Set(ids).size !== ids.length)
    fail("invalid_selection", "People selection must contain unique IDs");
  return { kind: "people", personIds: [...ids].sort(), includePrivateContacts };
}

/** Return the immutable insertion order used by a named restore transaction. */
export function peopleRecoveryRestorePlan(bundle) {
  validatePeopleProfile(bundle);
  const grouped = new Map(
    PEOPLE_PROFILE_RECORD_TYPES.map((type) => [type, []]),
  );
  for (const row of bundle.records) grouped.get(row.type).push(row);
  return {
    profile: bundle.profile,
    transactionSetting: "momentum.follow_up_writer=m25_restore",
    recordOrder: [...PEOPLE_PROFILE_RECORD_TYPES],
    rows: PEOPLE_PROFILE_RECORD_TYPES.flatMap((type) => grouped.get(type)),
  };
}

function fail(code, message) {
  throw new PeopleProfileError(code, message);
}

function canonicalJson(value) {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail("invalid_json", "non-finite number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  fail("invalid_json", "unsupported JSON value");
}

function checksum(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function exactKeys(value, fields, label) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail("invalid_record", `${label} must be an object`);
  const actual = Object.keys(value).sort();
  const expected = [...fields].sort();
  if (canonicalJson(actual) !== canonicalJson(expected))
    fail("invalid_record", `${label} has unsupported or missing fields`);
}

function id(value, label) {
  if (typeof value !== "string" || !UUID.test(value))
    fail("invalid_record", `${label} must be a UUID`);
  return value.toLowerCase();
}

function positiveInteger(value, label) {
  if (!Number.isInteger(value) || value < 1)
    fail("invalid_record", `${label} must be a positive integer`);
  return value;
}

function owner(value, label) {
  if (value !== OWNER_KEY)
    fail("owner_scope", `${label} must belong to the local owner`);
}

function text(value, label, { empty = true } = {}) {
  if (typeof value !== "string" || (!empty && value.trim() === ""))
    fail("invalid_record", `${label} must be a string`);
  return value;
}

function nullableText(value, label) {
  if (value !== null && typeof value !== "string")
    fail("invalid_record", `${label} must be text or null`);
  return value;
}

function civilDate(value, label, { nullable = true } = {}) {
  if (value === null && nullable) return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    fail("invalid_record", `${label} must be an ISO civil date or null`);
  const parsed = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed)) fail("invalid_record", `${label} is not a date`);
  return value;
}

function nullableTimestamp(value, label) {
  return value === null ? null : timestamp(value, label);
}

function hash(value, label) {
  if (typeof value !== "string" || !SHA256.test(value))
    fail("invalid_record", `${label} must be lowercase SHA-256`);
  return value.toLowerCase();
}

function boundedJson(value, label, maxBytes = 64 * 1024) {
  const encoded = canonicalJson(value);
  if (Buffer.byteLength(encoded, "utf8") > maxBytes)
    fail("invalid_record", `${label} exceeds its bound`);
  return value;
}

function timestamp(value, label) {
  text(value, label, { empty: false });
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value) ||
    Number.isNaN(Date.parse(value))
  )
    fail("invalid_record", `${label} must be a UTC ISO timestamp`);
  const [datePart, fraction = ""] = value.slice(0, -1).split(".");
  if (fraction.length > 6)
    fail("invalid_record", `${label} exceeds PostgreSQL microsecond precision`);
  return `${datePart}.${fraction.padEnd(6, "0")}Z`;
}

function contactChannels(value, label) {
  if (!Array.isArray(value))
    fail("invalid_record", `${label} must be an array`);
  if (value.length > MAX_CONTACT_CHANNELS)
    fail("invalid_record", `${label} exceeds the channel bound`);
  return value.map((channel, index) => {
    if (!channel || typeof channel !== "object" || Array.isArray(channel))
      fail("invalid_record", `${label}[${index}] must be an object`);
    const keys = Object.keys(channel).sort();
    if (
      canonicalJson(keys) !== canonicalJson(["kind", "label", "value"]) &&
      canonicalJson(keys) !== canonicalJson(["kind", "value"])
    )
      fail("invalid_record", `${label}[${index}] has unsupported fields`);
    const kind = text(channel.kind, `${label}[${index}].kind`, {
      empty: false,
    });
    const channelValue = text(channel.value, `${label}[${index}].value`, {
      empty: false,
    });
    if (kind.length > MAX_CONTACT_STRING_LENGTH)
      fail(
        "invalid_record",
        `${label}[${index}].kind exceeds the string bound`,
      );
    if (channelValue.length > MAX_CONTACT_STRING_LENGTH)
      fail(
        "invalid_record",
        `${label}[${index}].value exceeds the string bound`,
      );
    let channelLabel;
    if (Object.hasOwn(channel, "label"))
      channelLabel = text(channel.label, `${label}[${index}].label`);
    if (
      channelLabel !== undefined &&
      channelLabel.length > MAX_CONTACT_STRING_LENGTH
    )
      fail(
        "invalid_record",
        `${label}[${index}].label exceeds the string bound`,
      );
    return {
      kind,
      value: channelValue,
      ...(channelLabel === undefined ? {} : { label: channelLabel }),
    };
  });
}

function aliases(value, label) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string"))
    fail("invalid_record", `${label} must be an array of strings`);
  return [...value];
}

function normalizePerson(value) {
  exactKeys(value, PERSON_FIELDS, "person");
  owner(value.ownerKey, "person.ownerKey");
  const personId = id(value.id, "person.id");
  const requestId = id(value.requestId, "person.requestId");
  text(value.displayName, "person.displayName", { empty: false });
  text(value.normalizedDisplayName, "person.normalizedDisplayName", {
    empty: false,
  });
  nullableText(value.organization, "person.organization");
  contactChannels(value.contactChannels, "person.contactChannels");
  text(value.notes, "person.notes");
  positiveInteger(value.version, "person.version");
  const createdAt = timestamp(value.createdAt, "person.createdAt");
  const updatedAt = timestamp(value.updatedAt, "person.updatedAt");
  return {
    ...value,
    id: personId,
    requestId,
    contactChannels: contactChannels(
      value.contactChannels,
      "person.contactChannels",
    ),
    createdAt,
    updatedAt,
  };
}

function normalizePersonVersion(value) {
  exactKeys(value, PERSON_VERSION_FIELDS, "person_version");
  owner(value.ownerKey, "person_version.ownerKey");
  const versionId = id(value.id, "person_version.id");
  const personId = id(value.personId, "person_version.personId");
  positiveInteger(value.version, "person_version.version");
  text(value.displayName, "person_version.displayName", { empty: false });
  text(value.normalizedDisplayName, "person_version.normalizedDisplayName", {
    empty: false,
  });
  nullableText(value.organization, "person_version.organization");
  contactChannels(value.contactChannels, "person_version.contactChannels");
  text(value.notes, "person_version.notes");
  aliases(value.aliases, "person_version.aliases");
  const recordedAt = timestamp(value.recordedAt, "person_version.recordedAt");
  return {
    ...value,
    id: versionId,
    personId,
    contactChannels: contactChannels(
      value.contactChannels,
      "person_version.contactChannels",
    ),
    recordedAt,
  };
}

function normalizePersonAlias(value) {
  exactKeys(value, PERSON_ALIAS_FIELDS, "person_alias");
  owner(value.ownerKey, "person_alias.ownerKey");
  const aliasId = id(value.id, "person_alias.id");
  const personId = id(value.personId, "person_alias.personId");
  text(value.alias, "person_alias.alias", { empty: false });
  text(value.normalizedAlias, "person_alias.normalizedAlias", { empty: false });
  const sourceItemId =
    value.sourceItemId === null
      ? null
      : id(value.sourceItemId, "person_alias.sourceItemId");
  const sourceItemVersion =
    value.sourceItemVersion === null
      ? null
      : positiveInteger(
          value.sourceItemVersion,
          "person_alias.sourceItemVersion",
        );
  if ((sourceItemId === null) !== (sourceItemVersion === null))
    fail(
      "invalid_record",
      "person_alias source item ID and version must be both null or both present",
    );
  const sourceChecksumSha256 = value.sourceChecksumSha256;
  const sourceChecksumStatus = value.sourceChecksumStatus;
  if (sourceChecksumStatus !== "unknown" || sourceChecksumSha256 !== null)
    fail(
      "unsupported_alias_provenance",
      "legacy alias provenance has no historical checksum",
    );
  return {
    ...value,
    id: aliasId,
    personId,
    sourceItemId,
    sourceItemVersion,
    sourceChecksumSha256,
    sourceChecksumStatus,
    createdAt: timestamp(value.createdAt, "person_alias.createdAt"),
  };
}

function normalizeSourceTuple(
  value,
  currentSources,
  { requireCurrent = true } = {},
) {
  exactKeys(value, SOURCE_TUPLE_FIELDS, "person_source_tuple");
  owner(value.ownerKey, "person_source_tuple.ownerKey");
  const tupleId = id(value.id, "person_source_tuple.id");
  const personId = id(value.personId, "person_source_tuple.personId");
  text(value.fieldName, "person_source_tuple.fieldName", { empty: false });
  nullableText(value.fieldKey, "person_source_tuple.fieldKey");
  const sourceItemId = id(
    value.sourceItemId,
    "person_source_tuple.sourceItemId",
  );
  positiveInteger(
    value.sourceItemVersion,
    "person_source_tuple.sourceItemVersion",
  );
  if (
    typeof value.sourceChecksumSha256 !== "string" ||
    !SHA256.test(value.sourceChecksumSha256)
  )
    fail(
      "invalid_record",
      "person_source_tuple.sourceChecksumSha256 must be lowercase SHA-256",
    );
  nullableText(value.sourceLocator, "person_source_tuple.sourceLocator");
  const current = currentSources.find(
    (source) =>
      source.ownerKey === OWNER_KEY &&
      typeof source.id === "string" &&
      source.id.toLowerCase() === sourceItemId,
  );
  if (!current && requireCurrent)
    fail("missing_source_record", "source item is not in the local closure");
  if (!current)
    return {
      ...value,
      id: tupleId,
      personId,
      sourceItemId,
      sourceChecksumSha256: value.sourceChecksumSha256.toLowerCase(),
    };
  positiveInteger(current.version, "current source version");
  if (value.sourceItemVersion > current.version)
    fail(
      "future_source_version",
      "recorded source version is newer than the current source record",
    );
  return {
    ...value,
    id: tupleId,
    personId,
    sourceItemId,
    sourceChecksumSha256: value.sourceChecksumSha256.toLowerCase(),
  };
}

function normalizePersonFieldSource(value) {
  exactKeys(value, PERSON_FIELD_SOURCE_FIELDS, "person_field_source");
  owner(value.ownerKey, "person_field_source.ownerKey");
  const result = {
    ...value,
    id: id(value.id, "person_field_source.id"),
    personId: id(value.personId, "person_field_source.personId"),
    sourceItemId: id(value.sourceItemId, "person_field_source.sourceItemId"),
    sourceItemVersion:
      value.sourceItemVersion === null
        ? null
        : positiveInteger(
            value.sourceItemVersion,
            "person_field_source.sourceItemVersion",
          ),
    sourceChecksumSha256:
      value.sourceChecksumSha256 === null
        ? null
        : hash(
            value.sourceChecksumSha256,
            "person_field_source.sourceChecksumSha256",
          ),
    sourceChecksumStatus: value.sourceChecksumStatus,
    createdAt: timestamp(value.createdAt, "person_field_source.createdAt"),
  };
  text(result.fieldName, "person_field_source.fieldName", { empty: false });
  nullableText(result.fieldKey, "person_field_source.fieldKey");
  nullableText(result.sourceLocator, "person_field_source.sourceLocator");
  if (!["known", "unknown"].includes(result.sourceChecksumStatus))
    fail("invalid_record", "person_field_source checksum status is invalid");
  if (
    result.sourceChecksumStatus === "unknown" &&
    result.sourceChecksumSha256 !== null
  )
    fail("invalid_record", "unknown historical checksum must remain null");
  if (
    result.sourceChecksumStatus === "known" &&
    result.sourceChecksumSha256 === null
  )
    fail("invalid_record", "known historical checksum cannot be null");
  return result;
}

function normalizeMergeCandidate(value) {
  exactKeys(value, PERSON_MERGE_CANDIDATE_FIELDS, "person_merge_candidate");
  owner(value.ownerKey, "person_merge_candidate.ownerKey");
  const result = {
    ...value,
    id: id(value.id, "person_merge_candidate.id"),
    leftPersonId: id(value.leftPersonId, "person_merge_candidate.leftPersonId"),
    rightPersonId: id(
      value.rightPersonId,
      "person_merge_candidate.rightPersonId",
    ),
    evidence: boundedJson(value.evidence, "person_merge_candidate.evidence"),
    version: positiveInteger(value.version, "person_merge_candidate.version"),
    decidedAt: nullableTimestamp(
      value.decidedAt,
      "person_merge_candidate.decidedAt",
    ),
    createdAt: timestamp(value.createdAt, "person_merge_candidate.createdAt"),
    updatedAt: timestamp(value.updatedAt, "person_merge_candidate.updatedAt"),
  };
  if (result.leftPersonId >= result.rightPersonId)
    fail(
      "invalid_record",
      "merge candidate endpoints must be canonical and distinct",
    );
  if (
    !["pending", "keep_separate", "approval_for_later_merge"].includes(
      result.status,
    )
  )
    fail("invalid_record", "merge candidate status is invalid");
  return result;
}

function normalizeIdentityDecision(value) {
  exactKeys(value, PERSON_IDENTITY_DECISION_FIELDS, "person_identity_decision");
  owner(value.ownerKey, "person_identity_decision.ownerKey");
  const result = {
    ...value,
    id: id(value.id, "person_identity_decision.id"),
    candidateId: id(value.candidateId, "person_identity_decision.candidateId"),
    requestId: id(value.requestId, "person_identity_decision.requestId"),
    candidateVersion: positiveInteger(
      value.candidateVersion,
      "person_identity_decision.candidateVersion",
    ),
    decidedAt: timestamp(value.decidedAt, "person_identity_decision.decidedAt"),
  };
  if (
    !["pending", "keep_separate", "approval_for_later_merge"].includes(
      result.fromStatus,
    ) ||
    !["keep_separate", "approval_for_later_merge"].includes(result.toStatus)
  )
    fail("invalid_record", "identity decision status is invalid");
  return result;
}

function normalizeInteraction(value) {
  exactKeys(value, INTERACTION_FIELDS, "person_interaction");
  owner(value.ownerKey, "person_interaction.ownerKey");
  const result = {
    ...value,
    id: id(value.id, "person_interaction.id"),
    requestId: id(value.requestId, "person_interaction.requestId"),
    personId: id(value.personId, "person_interaction.personId"),
    requestPayloadHash: hash(
      value.requestPayloadHash,
      "person_interaction.requestPayloadHash",
    ),
    occurredAt: timestamp(value.occurredAt, "person_interaction.occurredAt"),
    followUpOn: civilDate(value.followUpOn, "person_interaction.followUpOn"),
    followUpSnoozedUntil: civilDate(
      value.followUpSnoozedUntil,
      "person_interaction.followUpSnoozedUntil",
    ),
    followUpCompletedAt: nullableTimestamp(
      value.followUpCompletedAt,
      "person_interaction.followUpCompletedAt",
    ),
    sourceItemId:
      value.sourceItemId === null
        ? null
        : id(value.sourceItemId, "person_interaction.sourceItemId"),
    sourceItemVersion:
      value.sourceItemVersion === null
        ? null
        : positiveInteger(
            value.sourceItemVersion,
            "person_interaction.sourceItemVersion",
          ),
    version: positiveInteger(value.version, "person_interaction.version"),
    createdAt: timestamp(value.createdAt, "person_interaction.createdAt"),
    updatedAt: timestamp(value.updatedAt, "person_interaction.updatedAt"),
  };
  text(result.summary, "person_interaction.summary", { empty: false });
  text(result.channel, "person_interaction.channel", { empty: false });
  if (
    !["none", "pending", "snoozed", "completed"].includes(result.followUpStatus)
  )
    fail("invalid_record", "interaction follow-up status is invalid");
  if ((result.sourceItemId === null) !== (result.sourceItemVersion === null))
    fail("invalid_record", "interaction source pair must be all-or-none");
  return result;
}

function normalizeInteractionVersion(value) {
  exactKeys(value, INTERACTION_VERSION_FIELDS, "person_interaction_version");
  owner(value.ownerKey, "person_interaction_version.ownerKey");
  const result = {
    ...value,
    id: id(value.id, "person_interaction_version.id"),
    interactionId: id(
      value.interactionId,
      "person_interaction_version.interactionId",
    ),
    version: positiveInteger(
      value.version,
      "person_interaction_version.version",
    ),
    occurredAt: timestamp(
      value.occurredAt,
      "person_interaction_version.occurredAt",
    ),
    followUpOn: civilDate(
      value.followUpOn,
      "person_interaction_version.followUpOn",
    ),
    followUpSnoozedUntil: civilDate(
      value.followUpSnoozedUntil,
      "person_interaction_version.followUpSnoozedUntil",
    ),
    followUpCompletedAt: nullableTimestamp(
      value.followUpCompletedAt,
      "person_interaction_version.followUpCompletedAt",
    ),
    sourceItemId:
      value.sourceItemId === null
        ? null
        : id(value.sourceItemId, "person_interaction_version.sourceItemId"),
    sourceItemVersion:
      value.sourceItemVersion === null
        ? null
        : positiveInteger(
            value.sourceItemVersion,
            "person_interaction_version.sourceItemVersion",
          ),
    recordedAt: timestamp(
      value.recordedAt,
      "person_interaction_version.recordedAt",
    ),
  };
  text(result.summary, "person_interaction_version.summary", { empty: false });
  text(result.channel, "person_interaction_version.channel", { empty: false });
  if (
    !["none", "pending", "snoozed", "completed"].includes(result.followUpStatus)
  )
    fail("invalid_record", "interaction version follow-up status is invalid");
  if ((result.sourceItemId === null) !== (result.sourceItemVersion === null))
    fail(
      "invalid_record",
      "interaction version source pair must be all-or-none",
    );
  return result;
}

function normalizeInteractionSource(value) {
  exactKeys(value, INTERACTION_SOURCE_FIELDS, "person_interaction_source");
  owner(value.ownerKey, "person_interaction_source.ownerKey");
  return {
    ...value,
    id: id(value.id, "person_interaction_source.id"),
    interactionId: id(
      value.interactionId,
      "person_interaction_source.interactionId",
    ),
    fieldName: text(value.fieldName, "person_interaction_source.fieldName", {
      empty: false,
    }),
    fieldKey: text(value.fieldKey, "person_interaction_source.fieldKey"),
    sourceItemId: id(
      value.sourceItemId,
      "person_interaction_source.sourceItemId",
    ),
    sourceItemVersion: positiveInteger(
      value.sourceItemVersion,
      "person_interaction_source.sourceItemVersion",
    ),
    sourceLocator: text(
      value.sourceLocator,
      "person_interaction_source.sourceLocator",
    ),
    importBatchKey: nullableText(
      value.importBatchKey,
      "person_interaction_source.importBatchKey",
    ),
    recordedAt: timestamp(
      value.recordedAt,
      "person_interaction_source.recordedAt",
    ),
  };
}

function normalizeRelationship(value) {
  exactKeys(value, RELATIONSHIP_FIELDS, "person_relationship");
  owner(value.ownerKey, "person_relationship.ownerKey");
  const targetCount = [
    value.libraryItemId,
    value.projectId,
    value.questId,
  ].filter((x) => x !== null).length;
  if (targetCount !== 1)
    fail("invalid_record", "relationship must have exactly one target");
  return {
    ...value,
    id: id(value.id, "person_relationship.id"),
    requestId: id(value.requestId, "person_relationship.requestId"),
    personId: id(value.personId, "person_relationship.personId"),
    libraryItemId:
      value.libraryItemId === null
        ? null
        : id(value.libraryItemId, "person_relationship.libraryItemId"),
    projectId:
      value.projectId === null
        ? null
        : id(value.projectId, "person_relationship.projectId"),
    questId:
      value.questId === null
        ? null
        : id(value.questId, "person_relationship.questId"),
    version: positiveInteger(value.version, "person_relationship.version"),
    removedAt: nullableTimestamp(
      value.removedAt,
      "person_relationship.removedAt",
    ),
    removedRequestId:
      value.removedRequestId === null
        ? null
        : id(value.removedRequestId, "person_relationship.removedRequestId"),
    createdAt: timestamp(value.createdAt, "person_relationship.createdAt"),
    updatedAt: timestamp(value.updatedAt, "person_relationship.updatedAt"),
  };
}

function normalizeRelationshipRemoval(value) {
  exactKeys(value, RELATIONSHIP_REMOVAL_FIELDS, "person_relationship_removal");
  owner(value.ownerKey, "person_relationship_removal.ownerKey");
  return {
    ...value,
    id: id(value.id, "person_relationship_removal.id"),
    relationshipId: id(
      value.relationshipId,
      "person_relationship_removal.relationshipId",
    ),
    relationshipVersion: positiveInteger(
      value.relationshipVersion,
      "person_relationship_removal.relationshipVersion",
    ),
    requestId: id(value.requestId, "person_relationship_removal.requestId"),
    removedAt: timestamp(
      value.removedAt,
      "person_relationship_removal.removedAt",
    ),
  };
}

function normalizeFollowUpAction(value) {
  exactKeys(value, FOLLOW_UP_ACTION_FIELDS, "person_follow_up_action");
  owner(value.ownerKey, "person_follow_up_action.ownerKey");
  const result = {
    ...value,
    id: id(value.id, "person_follow_up_action.id"),
    personId: id(value.personId, "person_follow_up_action.personId"),
    interactionId: id(
      value.interactionId,
      "person_follow_up_action.interactionId",
    ),
    requestId: id(value.requestId, "person_follow_up_action.requestId"),
    expectedVersion: positiveInteger(
      value.expectedVersion,
      "person_follow_up_action.expectedVersion",
    ),
    resultingVersion: positiveInteger(
      value.resultingVersion,
      "person_follow_up_action.resultingVersion",
    ),
    expectedFollowUpOn: civilDate(
      value.expectedFollowUpOn,
      "person_follow_up_action.expectedFollowUpOn",
    ),
    expectedSnoozedUntil: civilDate(
      value.expectedSnoozedUntil,
      "person_follow_up_action.expectedSnoozedUntil",
    ),
    requestedFollowUpOn: civilDate(
      value.requestedFollowUpOn,
      "person_follow_up_action.requestedFollowUpOn",
    ),
    requestedSnoozedUntil: civilDate(
      value.requestedSnoozedUntil,
      "person_follow_up_action.requestedSnoozedUntil",
    ),
    fromFollowUpOn: civilDate(
      value.fromFollowUpOn,
      "person_follow_up_action.fromFollowUpOn",
    ),
    toFollowUpOn: civilDate(
      value.toFollowUpOn,
      "person_follow_up_action.toFollowUpOn",
    ),
    snoozedUntil: civilDate(
      value.snoozedUntil,
      "person_follow_up_action.snoozedUntil",
    ),
    calendarOn: civilDate(
      value.calendarOn,
      "person_follow_up_action.calendarOn",
      { nullable: false },
    ),
    payloadHash: hash(value.payloadHash, "person_follow_up_action.payloadHash"),
    resultChecksum: hash(
      value.resultChecksum,
      "person_follow_up_action.resultChecksum",
    ),
    resultCreatedAt: timestamp(
      value.resultCreatedAt,
      "person_follow_up_action.resultCreatedAt",
    ),
    resultUpdatedAt: timestamp(
      value.resultUpdatedAt,
      "person_follow_up_action.resultUpdatedAt",
    ),
    recordedAt: timestamp(
      value.recordedAt,
      "person_follow_up_action.recordedAt",
    ),
  };
  if (!["snooze", "complete", "reschedule"].includes(result.action))
    fail("invalid_record", "follow-up action is invalid");
  if (
    !["none", "pending", "snoozed", "completed"].includes(result.fromStatus) ||
    !["none", "pending", "snoozed", "completed"].includes(result.toStatus)
  )
    fail("invalid_record", "follow-up receipt status is invalid");
  if (result.resultingVersion !== result.expectedVersion + 1)
    fail("invalid_record", "follow-up receipt version is not contiguous");
  return result;
}

function normalizeLinkedRecord(type, value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail("invalid_record", `${type} must be an object`);
  owner(value.ownerKey, `${type}.ownerKey`);
  const normalized = {
    ...value,
    id: id(value.id, `${type}.id`),
    ownerKey: OWNER_KEY,
  };
  if (
    Object.keys(normalized).length > 96 ||
    Buffer.byteLength(canonicalJson(normalized), "utf8") > 256 * 1024
  )
    fail("invalid_record", `${type} exceeds its bound`);
  return normalized;
}

function normalizeGalleryOccurrence(value) {
  const { id: suppliedId, ...source } = value;
  exactKeys(source, GALLERY_OCCURRENCE_FIELDS, "gallery_occurrence");
  owner(value.ownerKey, "gallery_occurrence.ownerKey");
  text(value.occurrenceKey, "gallery_occurrence.occurrenceKey", {
    empty: false,
  });
  if (suppliedId !== undefined && suppliedId !== value.occurrenceKey)
    fail(
      "stable_identity_mismatch",
      "gallery occurrence ID must equal occurrenceKey",
    );
  if (value.occurrenceKey.length > 256)
    fail(
      "invalid_record",
      "gallery_occurrence.occurrenceKey exceeds its bound",
    );
  const result = {
    ...source,
    id: value.occurrenceKey,
    contentItemId: id(value.contentItemId, "gallery_occurrence.contentItemId"),
    sourceVersion: positiveInteger(
      value.sourceVersion,
      "gallery_occurrence.sourceVersion",
    ),
    sourceChecksumSha256: hash(
      value.sourceChecksumSha256,
      "gallery_occurrence.sourceChecksumSha256",
    ),
    sourcePosition:
      Number.isInteger(value.sourcePosition) && value.sourcePosition >= 0
        ? value.sourcePosition
        : fail(
            "invalid_record",
            "gallery_occurrence.sourcePosition must be a non-negative integer",
          ),
    rawReference: text(value.rawReference, "gallery_occurrence.rawReference", {
      empty: false,
    }),
    rawTarget: nullableText(value.rawTarget, "gallery_occurrence.rawTarget"),
    rawFragment: nullableText(
      value.rawFragment,
      "gallery_occurrence.rawFragment",
    ),
    rawPipe: nullableText(value.rawPipe, "gallery_occurrence.rawPipe"),
    caption: nullableText(value.caption, "gallery_occurrence.caption"),
    altText: nullableText(value.altText, "gallery_occurrence.altText"),
    confirmedWidth:
      value.confirmedWidth === null
        ? null
        : positiveInteger(
            value.confirmedWidth,
            "gallery_occurrence.confirmedWidth",
          ),
    attachmentId:
      value.attachmentId === null
        ? null
        : id(value.attachmentId, "gallery_occurrence.attachmentId"),
    createdAt: timestamp(value.createdAt, "gallery_occurrence.createdAt"),
    updatedAt: timestamp(value.updatedAt, "gallery_occurrence.updatedAt"),
  };
  text(result.occurrenceLocator, "gallery_occurrence.occurrenceLocator", {
    empty: false,
  });
  if (
    result.occurrenceLocator.length < 1 ||
    result.occurrenceLocator.length > 2048
  )
    fail(
      "invalid_record",
      "gallery_occurrence.occurrenceLocator exceeds its bound",
    );
  if (result.rawReference.length > 4096)
    fail("invalid_record", "gallery_occurrence.rawReference exceeds its bound");
  if (!["resolved", "unresolved", "ambiguous"].includes(result.status))
    fail("invalid_record", "gallery_occurrence.status is invalid");
  if ((result.status === "resolved") !== (result.attachmentId !== null))
    fail(
      "invalid_record",
      "gallery_occurrence attachment does not match its status",
    );
  return result;
}

function record(type, value) {
  const body = { ...value };
  return {
    type,
    id: body.id,
    ownerKey: OWNER_KEY,
    recordSha256: checksum(canonicalJson(body)),
    record: body,
  };
}

function hasContact(records) {
  return records.some(
    (value) =>
      Array.isArray(value.contactChannels) && value.contactChannels.length > 0,
  );
}

function sortRecords(records) {
  const order = new Map(
    PEOPLE_PROFILE_RECORD_TYPES.map((type, index) => [type, index]),
  );
  return [...records].sort(
    (left, right) =>
      order.get(left.type) - order.get(right.type) ||
      left.record.personId?.localeCompare(right.record.personId ?? "") ||
      left.record.interactionId?.localeCompare(
        right.record.interactionId ?? "",
      ) ||
      left.record.relationshipId?.localeCompare(
        right.record.relationshipId ?? "",
      ) ||
      left.record.candidateId?.localeCompare(right.record.candidateId ?? "") ||
      (left.type === "person_alias" && right.type === "person_alias"
        ? left.record.normalizedAlias.localeCompare(
            right.record.normalizedAlias,
          ) || left.id.localeCompare(right.id)
        : 0) ||
      (left.record.version ?? 0) - (right.record.version ?? 0) ||
      left.id.localeCompare(right.id),
  );
}

function normalizeExtraRecords({
  personFieldSources = [],
  personMergeCandidates = [],
  personIdentityDecisions = [],
  interactions = [],
  interactionVersions = [],
  interactionSources = [],
  relationships = [],
  relationshipRemovals = [],
  followUpActions = [],
  linkedRecords = [],
  contentItems = [],
  projects = [],
  milestones = [],
  quests = [],
  galleryOccurrences = [],
  noteRelations = [],
  attachments = [],
}) {
  if (noteRelations.length)
    fail(
      "unsupported_record_type",
      "generic note relations are outside the People recovery closure",
    );
  const extras = [
    ...personFieldSources
      .map(normalizePersonFieldSource)
      .map((row) => ["person_field_source", row]),
    ...personMergeCandidates
      .map(normalizeMergeCandidate)
      .map((row) => ["person_merge_candidate", row]),
    ...personIdentityDecisions
      .map(normalizeIdentityDecision)
      .map((row) => ["person_identity_decision", row]),
    ...contentItems.map((row) => [
      "content_item",
      normalizeLinkedRecord("content_item", row),
    ]),
    ...projects.map((row) => [
      "project",
      normalizeLinkedRecord("project", row),
    ]),
    ...milestones.map((row) => [
      "milestone",
      normalizeLinkedRecord("milestone", row),
    ]),
    ...quests.map((row) => ["quest", normalizeLinkedRecord("quest", row)]),
    ...attachments.map((row) => [
      "attachment",
      normalizeLinkedRecord("attachment", row),
    ]),
    ...galleryOccurrences.map((row) => [
      "gallery_occurrence",
      normalizeGalleryOccurrence(row),
    ]),
    ...interactions
      .map(normalizeInteraction)
      .map((row) => ["person_interaction", row]),
    ...interactionVersions
      .map(normalizeInteractionVersion)
      .map((row) => ["person_interaction_version", row]),
    ...interactionSources
      .map(normalizeInteractionSource)
      .map((row) => ["person_interaction_source", row]),
    ...relationships
      .map(normalizeRelationship)
      .map((row) => ["person_relationship", row]),
    ...relationshipRemovals
      .map(normalizeRelationshipRemoval)
      .map((row) => ["person_relationship_removal", row]),
    ...followUpActions
      .map(normalizeFollowUpAction)
      .map((row) => ["person_follow_up_action", row]),
    ...linkedRecords.map((row) => {
      if (
        !row ||
        typeof row.type !== "string" ||
        !PEOPLE_PROFILE_RECORD_TYPES.includes(row.type)
      )
        fail("unsupported_record_type", "linked record type is unsupported");
      if (
        [
          "person",
          "person_alias",
          "person_version",
          "person_source_tuple",
        ].includes(row.type)
      )
        fail(
          "invalid_record",
          "linked record collides with People identity family",
        );
      return [
        row.type,
        row.type === "gallery_occurrence"
          ? normalizeGalleryOccurrence(row.record ?? row)
          : normalizeLinkedRecord(row.type, row.record ?? row),
      ];
    }),
  ];
  return extras;
}

function normalizeRecordByType(type, value) {
  if (type === "person") return normalizePerson(value);
  if (type === "person_alias") return normalizePersonAlias(value);
  if (type === "person_version") return normalizePersonVersion(value);
  if (type === "person_source_tuple")
    return normalizeSourceTuple(value, [], { requireCurrent: false });
  if (type === "person_field_source") return normalizePersonFieldSource(value);
  if (type === "person_merge_candidate") return normalizeMergeCandidate(value);
  if (type === "person_identity_decision")
    return normalizeIdentityDecision(value);
  if (type === "person_interaction") return normalizeInteraction(value);
  if (type === "person_interaction_version")
    return normalizeInteractionVersion(value);
  if (type === "person_interaction_source")
    return normalizeInteractionSource(value);
  if (type === "person_relationship") return normalizeRelationship(value);
  if (type === "person_relationship_removal")
    return normalizeRelationshipRemoval(value);
  if (type === "person_follow_up_action") return normalizeFollowUpAction(value);
  if (type === "gallery_occurrence") return normalizeGalleryOccurrence(value);
  if (PEOPLE_PROFILE_RECORD_TYPES.includes(type))
    return normalizeLinkedRecord(type, value);
  fail("unsupported_record_type", `People record type ${type} is unsupported`);
}

function assertExtraClosure(records, selected, includePrivateContacts) {
  const byType = new Map();
  for (const row of records) {
    const list = byType.get(row.type) ?? [];
    list.push(row.record);
    byType.set(row.type, list);
  }
  const rowsOf = (type) => byType.get(type) ?? [];
  const idsOf = (type) => new Set(rowsOf(type).map((row) => row.id));
  const requireId = (type, value, message) => {
    if (value !== null && value !== undefined && !idsOf(type).has(value))
      fail("selection_incomplete", message);
  };
  const requireReferenced = (type, referenced, message) => {
    for (const row of rowsOf(type))
      if (!referenced.has(row.id)) fail("selection_incomplete", message);
  };
  const people = new Set((byType.get("person") ?? []).map((row) => row.id));
  const candidates = byType.get("person_merge_candidate") ?? [];
  for (const candidate of candidates) {
    if (
      !selected.has(candidate.leftPersonId) ||
      !selected.has(candidate.rightPersonId)
    )
      fail(
        "selection_incomplete",
        "dedupe candidate requires both people explicitly selected",
      );
  }
  const candidateIds = new Set(candidates.map((row) => row.id));
  for (const decision of byType.get("person_identity_decision") ?? [])
    if (!candidateIds.has(decision.candidateId))
      fail("selection_incomplete", "identity decision requires its candidate");
  for (const row of [
    ...(byType.get("person_field_source") ?? []),
    ...(byType.get("person_source_tuple") ?? []),
  ])
    if (!people.has(row.personId))
      fail(
        "selection_incomplete",
        "People provenance is outside the selected closure",
      );
  const aliases = rowsOf("person_alias");
  for (const alias of aliases) {
    if (!people.has(alias.personId))
      fail(
        "selection_incomplete",
        "People alias is outside the selected closure",
      );
    requireId(
      "content_item",
      alias.sourceItemId,
      "alias source item is outside the bounded canonical closure",
    );
  }
  for (const source of rowsOf("person_field_source")) {
    if (!includePrivateContacts && source.fieldName === "contact_channels")
      fail(
        "private_contact_confirmation_required",
        "private contact provenance requires approval",
      );
    requireId(
      "content_item",
      source.sourceItemId,
      "People field source item is outside the bounded canonical closure",
    );
  }
  const interactions = idsOf("person_interaction");
  for (const interaction of rowsOf("person_interaction")) {
    if (!people.has(interaction.personId))
      fail(
        "selection_incomplete",
        "interaction person is outside the selection",
      );
    requireId(
      "content_item",
      interaction.sourceItemId,
      "interaction source item is outside the bounded canonical closure",
    );
  }
  for (const row of rowsOf("person_interaction_version")) {
    if (!interactions.has(row.interactionId))
      fail(
        "selection_incomplete",
        "interaction history requires its interaction",
      );
    requireId(
      "content_item",
      row.sourceItemId,
      "interaction history source item is outside the bounded canonical closure",
    );
  }
  for (const row of rowsOf("person_interaction_source")) {
    if (!interactions.has(row.interactionId))
      fail(
        "selection_incomplete",
        "interaction source requires its interaction",
      );
    requireId(
      "content_item",
      row.sourceItemId,
      "interaction source item is outside the bounded canonical closure",
    );
  }
  const relationships = new Set(
    (byType.get("person_relationship") ?? []).map((row) => row.id),
  );
  for (const row of byType.get("person_relationship_removal") ?? [])
    if (!relationships.has(row.relationshipId))
      fail(
        "selection_incomplete",
        "relationship removal requires its relationship",
      );
  for (const row of byType.get("person_follow_up_action") ?? [])
    if (!interactions.has(row.interactionId))
      fail(
        "selection_incomplete",
        "follow-up receipt requires its interaction",
      );
  const referencedContent = new Set();
  const referencedProjects = new Set();
  const referencedMilestones = new Set();
  const referencedQuests = new Set();
  for (const row of rowsOf("person_relationship")) {
    if (!people.has(row.personId))
      fail(
        "selection_incomplete",
        "relationship person is outside the selection",
      );
    const target = row.libraryItemId ?? row.projectId ?? row.questId;
    const type = row.libraryItemId
      ? "content_item"
      : row.projectId
        ? "project"
        : "quest";
    if (type === "content_item") referencedContent.add(target);
    if (type === "project") referencedProjects.add(target);
    if (type === "quest") referencedQuests.add(target);
    requireId(
      type,
      target,
      "relationship target is outside the bounded canonical closure",
    );
    if ((row.removedAt === null) !== (row.removedRequestId === null))
      fail("invalid_record", "relationship removal fields must be paired");
  }
  for (const row of rowsOf("quest")) {
    if (row.parentQuestId !== null && row.parentQuestId !== undefined)
      referencedQuests.add(row.parentQuestId);
    if (row.projectId !== null && row.projectId !== undefined)
      referencedProjects.add(row.projectId);
    if (row.milestoneId !== null && row.milestoneId !== undefined)
      referencedMilestones.add(row.milestoneId);
    if (row.sourceItemId !== null && row.sourceItemId !== undefined)
      referencedContent.add(row.sourceItemId);
  }
  for (const row of rowsOf("milestone"))
    if (row.projectId !== null && row.projectId !== undefined)
      referencedProjects.add(row.projectId);
  for (const row of rowsOf("project")) {
    const parent = row.parentProjectId ?? row.parentId;
    if (parent !== null && parent !== undefined) referencedProjects.add(parent);
  }
  for (const row of rowsOf("attachment")) {
    if (row.contentItemId === null || row.contentItemId === undefined)
      fail(
        "selection_incomplete",
        "attachment has no exact content item parent",
      );
    requireId(
      "content_item",
      row.contentItemId,
      "attachment content item is outside the bounded canonical closure",
    );
    referencedContent.add(row.contentItemId);
  }
  const attachmentById = new Map(
    rowsOf("attachment").map((row) => [row.id, row]),
  );
  for (const row of rowsOf("gallery_occurrence")) {
    requireId(
      "content_item",
      row.contentItemId,
      "gallery occurrence content item is outside the bounded canonical closure",
    );
    referencedContent.add(row.contentItemId);
    if (row.attachmentId !== null) {
      const attachment = attachmentById.get(row.attachmentId);
      if (!attachment || attachment.contentItemId !== row.contentItemId)
        fail(
          "selection_incomplete",
          "gallery occurrence attachment is not for its exact content item",
        );
    }
  }
  requireReferenced(
    "content_item",
    new Set([
      ...referencedContent,
      ...[
        ...rowsOf("person_alias"),
        ...rowsOf("person_field_source"),
        ...rowsOf("person_interaction"),
        ...rowsOf("person_interaction_version"),
        ...rowsOf("person_interaction_source"),
        ...rowsOf("quest"),
      ]
        .map((row) => row.sourceItemId)
        .filter(Boolean),
    ]),
    "content item is not linked from the selected People graph",
  );
  requireReferenced(
    "project",
    referencedProjects,
    "project is not linked from the selected People graph",
  );
  requireReferenced(
    "milestone",
    referencedMilestones,
    "milestone is not linked from the selected People graph",
  );
  requireReferenced(
    "quest",
    referencedQuests,
    "quest is not linked from the selected People graph",
  );
  const interactionRows = byType.get("person_interaction") ?? [];
  const interactionById = new Map(interactionRows.map((row) => [row.id, row]));
  const versionsByInteraction = new Map();
  for (const snapshot of byType.get("person_interaction_version") ?? []) {
    const history = versionsByInteraction.get(snapshot.interactionId) ?? [];
    history.push(snapshot);
    versionsByInteraction.set(snapshot.interactionId, history);
  }
  const sameSnapshot = (left, right) =>
    [
      "personId",
      "occurredAt",
      "summary",
      "channel",
      "followUpOn",
      "followUpStatus",
      "followUpSnoozedUntil",
      "followUpCompletedAt",
      "sourceItemId",
      "sourceItemVersion",
      "version",
    ].every((key) => left[key] === right[key]);
  for (const interaction of interactionRows) {
    const history = versionsByInteraction.get(interaction.id) ?? [];
    if (!history.length)
      fail(
        "missing_interaction_history",
        "interaction has no historical snapshot",
      );
    const versions = [...history].sort(
      (a, b) => a.version - b.version || a.id.localeCompare(b.id),
    );
    if (versions.some((snapshot, index) => snapshot.version !== index + 1))
      fail(
        "interaction_history_linkage",
        "interaction history has a version gap",
      );
    const latest = [...history].sort(
      (a, b) => b.version - a.version || a.id.localeCompare(b.id),
    )[0];
    if (
      latest.version !== interaction.version ||
      latest.interactionId !== interaction.id ||
      !sameSnapshot(interaction, { ...latest, personId: interaction.personId })
    )
      fail(
        "interaction_history_linkage",
        "latest interaction snapshot does not match current projection",
      );
    // This also enforces the held follow-up state invariants for every snapshot.
    try {
      followUpResultChecksum(interaction);
      for (const snapshot of history)
        followUpResultChecksum({
          ...snapshot,
          id: interaction.id,
          personId: interaction.personId,
        });
    } catch (error) {
      fail("invalid_follow_up_state", error.message);
    }
  }
  for (const action of byType.get("person_follow_up_action") ?? []) {
    const interaction = interactionById.get(action.interactionId);
    const result = (versionsByInteraction.get(action.interactionId) ?? []).find(
      (row) => row.version === action.resultingVersion,
    );
    if (!interaction || interaction.personId !== action.personId || !result)
      fail(
        "follow_up_target_conflict",
        "follow-up receipt does not match a selected interaction snapshot",
      );
    const request = {
      ownerKey: action.ownerKey,
      personId: action.personId,
      interactionId: action.interactionId,
      requestId: action.requestId,
      action: action.action,
      expectedVersion: action.expectedVersion,
      expectedFollowUpOn: action.expectedFollowUpOn,
      expectedSnoozedUntil: action.expectedSnoozedUntil,
      requestedFollowUpOn: action.requestedFollowUpOn,
      requestedSnoozedUntil: action.requestedSnoozedUntil,
    };
    let normalized;
    try {
      normalized = normalizeFollowUpActionRequest(request);
    } catch (error) {
      fail("invalid_follow_up_action", error.message);
    }
    if (action.payloadHash !== followUpActionPayloadHash(normalized))
      fail(
        "follow_up_receipt_checksum",
        "follow-up action payload checksum does not verify",
      );
    const current = (
      versionsByInteraction.get(action.interactionId) ?? []
    ).find((row) => row.version === action.expectedVersion);
    if (!current)
      fail(
        "follow_up_version_conflict",
        "follow-up receipt lacks its expected snapshot",
      );
    for (const [field, expected] of [
      ["fromStatus", current.followUpStatus],
      ["fromFollowUpOn", current.followUpOn],
      ["expectedFollowUpOn", current.followUpOn],
      ["expectedSnoozedUntil", current.followUpSnoozedUntil],
      ["toStatus", result.followUpStatus],
      ["toFollowUpOn", result.followUpOn],
      ["snoozedUntil", result.followUpSnoozedUntil],
    ])
      if (action[field] !== expected)
        fail(
          "follow_up_result_mismatch",
          `follow-up receipt ${field} does not match its predecessor/result`,
        );
    try {
      const transition = transitionFollowUp({
        current: {
          ...current,
          id: action.interactionId,
          personId: action.personId,
        },
        currentDate: action.calendarOn,
        completedAt: result.followUpCompletedAt,
        ...normalized,
      });
      for (const field of [
        "occurredAt",
        "summary",
        "channel",
        "sourceItemId",
        "sourceItemVersion",
      ])
        if (result[field] !== current[field])
          fail(
            "follow_up_result_mismatch",
            `follow-up result changed immutable field ${field}`,
          );
      const resultChecksum = followUpResultChecksum({
        ...result,
        id: action.interactionId,
        personId: action.personId,
      });
      if (action.resultChecksum !== resultChecksum)
        fail(
          "follow_up_result_checksum",
          "follow-up receipt result snapshot checksum does not verify",
        );
      if (action.resultChecksum !== transition.resultChecksum)
        fail(
          "follow_up_result_checksum",
          "follow-up receipt result checksum does not verify",
        );
      if (
        action.action === "complete" &&
        result.followUpCompletedAt !== action.recordedAt
      )
        fail(
          "follow_up_result_mismatch",
          "follow-up completion timestamp differs from the recorded action",
        );
    } catch (error) {
      if (error instanceof PeopleProfileError) throw error;
      fail("invalid_follow_up_action", error.message);
    }
  }
  return records;
}

function recordsDigest(records) {
  return checksum(`${records.map(canonicalJson).join("\n")}\n`);
}

function validateHistoryLinkage(people, versions) {
  const peopleById = new Map(people.map((person) => [person.id, person]));
  const versionsByPerson = new Map();
  const versionKeys = new Set();
  for (const version of versions) {
    const key = `${version.personId}:${version.version}`;
    if (versionKeys.has(key))
      fail("duplicate_history", "person history version is duplicated");
    versionKeys.add(key);
    if (!peopleById.has(version.personId))
      fail("missing_person_parent", "person history has no canonical person");
    const current = versionsByPerson.get(version.personId) ?? [];
    current.push(version);
    versionsByPerson.set(version.personId, current);
  }
  for (const person of people) {
    const history = versionsByPerson.get(person.id) ?? [];
    if (history.length === 0)
      fail(
        "missing_person_history",
        "canonical person has no history snapshot",
      );
    const latest = [...history].sort(
      (left, right) => right.version - left.version,
    )[0];
    if (latest.version > person.version)
      fail(
        "future_history_version",
        "person history is newer than the canonical person",
      );
    const ordered = [...history].sort(
      (left, right) => left.version - right.version,
    );
    if (ordered.some((version, index) => version.version !== index + 1))
      fail("history_linkage", "person history has a version gap");
    if (latest.version !== person.version)
      fail(
        "history_linkage",
        "latest person history does not match canonical version",
      );
    const currentShape = {
      displayName: person.displayName,
      normalizedDisplayName: person.normalizedDisplayName,
      organization: person.organization,
      contactChannels: person.contactChannels,
      notes: person.notes,
    };
    const latestShape = {
      displayName: latest.displayName,
      normalizedDisplayName: latest.normalizedDisplayName,
      organization: latest.organization,
      contactChannels: latest.contactChannels,
      notes: latest.notes,
    };
    if (canonicalJson(currentShape) !== canonicalJson(latestShape))
      fail(
        "history_linkage",
        "latest person history does not match canonical fields",
      );
  }
}

function validateAliasUniqueness(aliases) {
  const keys = new Set();
  for (const alias of aliases) {
    const key = `${alias.personId}:${alias.normalizedAlias}`;
    if (keys.has(key))
      fail("duplicate_alias", "person alias is duplicated for a person");
    keys.add(key);
  }
}

export function encodePeopleProfile({
  ownerKey = OWNER_KEY,
  personIds,
  people,
  personAliases = [],
  personVersions,
  sourceTuples,
  currentSources,
  includePrivateContacts = false,
  personFieldSources = [],
  personMergeCandidates = [],
  personIdentityDecisions = [],
  interactions = [],
  interactionVersions = [],
  interactionSources = [],
  relationships = [],
  relationshipRemovals = [],
  followUpActions = [],
  linkedRecords = [],
  contentItems = [],
  projects = [],
  milestones = [],
  quests = [],
  galleryOccurrences = [],
  noteRelations = [],
  attachments = [],
}) {
  owner(ownerKey, "selection.ownerKey");
  if (
    !Array.isArray(personIds) ||
    personIds.length === 0 ||
    new Set(personIds).size !== personIds.length
  )
    fail("invalid_selection", "selection must contain unique person IDs");
  if (personIds.length > MAX_SELECTED_PEOPLE)
    fail(
      "selection_too_large",
      "People recovery selection exceeds the supported bound",
    );
  const selected = new Set(
    personIds.map((value) => id(value, "selection.personId")),
  );
  if (selected.size !== personIds.length)
    fail("invalid_selection", "selection contains duplicate canonical IDs");
  if (!Array.isArray(people) || !Array.isArray(personVersions))
    fail("invalid_selection", "people and person versions are required");
  const normalizedPeople = people.map(normalizePerson);
  const personSet = new Set(normalizedPeople.map((person) => person.id));
  if (
    normalizedPeople.length !== selected.size ||
    personSet.size !== selected.size ||
    [...selected].some((personId) => !personSet.has(personId))
  )
    fail(
      "selection_incomplete",
      "selection must contain exactly one person record per ID",
    );
  const normalizedVersions = personVersions.map(normalizePersonVersion);
  for (const version of normalizedVersions)
    if (!selected.has(version.personId))
      fail("selection_incomplete", "person version is outside the selection");
  if (!Array.isArray(personAliases))
    fail("invalid_selection", "person aliases must be an array");
  const normalizedAliases = personAliases.map(normalizePersonAlias);
  validateAliasUniqueness(normalizedAliases);
  for (const alias of normalizedAliases)
    if (!selected.has(alias.personId))
      fail("selection_incomplete", "person alias is outside the selection");
  const normalizedSources = (sourceTuples ?? []).map((source) =>
    normalizeSourceTuple(source, currentSources ?? []),
  );
  for (const source of normalizedSources)
    if (!selected.has(source.personId))
      fail("selection_incomplete", "source tuple is outside the selection");
  validateHistoryLinkage(normalizedPeople, normalizedVersions);
  if (!includePrivateContacts && hasContact(normalizedPeople))
    fail(
      "private_contact_confirmation_required",
      "selected person has private contacts",
    );
  if (!includePrivateContacts && hasContact(normalizedVersions))
    fail(
      "private_contact_confirmation_required",
      "historical person version has private contacts",
    );
  const extraRows = normalizeExtraRecords({
    personFieldSources,
    personMergeCandidates,
    personIdentityDecisions,
    interactions,
    interactionVersions,
    interactionSources,
    relationships,
    relationshipRemovals,
    followUpActions,
    linkedRecords,
    contentItems,
    projects,
    milestones,
    quests,
    galleryOccurrences,
    noteRelations,
    attachments,
  }).map(([type, value]) => record(type, value));
  const records = sortRecords([
    ...normalizedPeople.map((value) => record("person", value)),
    ...normalizedAliases.map((value) => record("person_alias", value)),
    ...normalizedVersions.map((value) => record("person_version", value)),
    ...normalizedSources.map((value) => record("person_source_tuple", value)),
    ...extraRows,
  ]);
  assertExtraClosure(records, selected, includePrivateContacts);
  const profile = {
    id: PEOPLE_PROFILE_ID,
    version: PEOPLE_PROFILE_VERSION,
    selection: { kind: "people", personIds: [...selected].sort() },
    includePrivateContacts,
  };
  return {
    profile,
    records,
    recordsSha256: recordsDigest(records),
  };
}

export function validatePeopleProfile(bundle) {
  if (!bundle || typeof bundle !== "object")
    fail("invalid_bundle", "bundle is required");
  const expectedBundleKeys = ["profile", "records", "recordsSha256"];
  exactKeys(bundle, expectedBundleKeys, "people profile bundle");
  exactKeys(
    bundle.profile,
    ["id", "version", "selection", "includePrivateContacts"],
    "people profile",
  );
  if (
    bundle.profile.id !== PEOPLE_PROFILE_ID ||
    bundle.profile.version !== PEOPLE_PROFILE_VERSION
  )
    fail("unsupported_profile", "People profile is unsupported");
  exactKeys(
    bundle.profile.selection,
    ["kind", "personIds"],
    "people profile selection",
  );
  if (bundle.profile.selection.kind !== "people")
    fail("invalid_selection", "People profile selection kind is unsupported");
  if (typeof bundle.profile.includePrivateContacts !== "boolean")
    fail("invalid_profile", "private contact mode must be boolean");
  const selected = bundle.profile.selection.personIds;
  if (!Array.isArray(selected) || new Set(selected).size !== selected.length)
    fail("invalid_selection", "People selection must contain unique IDs");
  if (selected.length > MAX_SELECTED_PEOPLE)
    fail(
      "selection_too_large",
      "People recovery selection exceeds the supported bound",
    );
  selected.forEach((value) => id(value, "people profile selection personId"));
  if (canonicalJson(selected) !== canonicalJson([...selected].sort()))
    fail("invalid_selection", "People selection must be sorted by stable ID");
  if (!Array.isArray(bundle.records))
    fail("invalid_bundle", "records must be an array");
  if (bundle.records.length > MAX_PROFILE_RECORDS)
    fail(
      "selection_too_large",
      "People recovery profile exceeds the supported record bound",
    );
  const seen = new Set();
  const people = [];
  const personAliases = [];
  const personVersions = [];
  const normalizedRows = [];
  for (const row of bundle.records) {
    exactKeys(
      row,
      ["type", "id", "ownerKey", "recordSha256", "record"],
      "people profile record",
    );
    if (!PEOPLE_PROFILE_RECORD_TYPES.includes(row.type))
      fail(
        "unsupported_record_type",
        `People record type ${row.type} is unsupported`,
      );
    if (seen.has(`${row.type}:${row.id}`))
      fail("duplicate_record", "duplicate People record ID");
    seen.add(`${row.type}:${row.id}`);
    owner(row.ownerKey, "people profile record.ownerKey");
    if (row.type === "gallery_occurrence")
      text(row.id, "People profile gallery occurrence ID", { empty: false });
    else id(row.id, "people profile record.id");
    if (row.record.id !== row.id || row.record.ownerKey !== OWNER_KEY)
      fail(
        "stable_identity_mismatch",
        "record ID or owner does not match its wrapper",
      );
    if (checksum(canonicalJson(row.record)) !== row.recordSha256)
      fail("record_checksum_mismatch", "People record checksum does not match");
    const normalized = normalizeRecordByType(row.type, row.record);
    if (canonicalJson(normalized) !== canonicalJson(row.record))
      fail(
        "noncanonical_record",
        "People record is not canonically normalized",
      );
    if (row.type === "person") people.push(normalized);
    if (row.type === "person_alias") personAliases.push(normalized);
    if (row.type === "person_version") personVersions.push(normalized);
    normalizedRows.push({ ...row, record: normalized });
    const selectedPersonId =
      row.type === "person" ? row.record.id : row.record.personId;
    if (selectedPersonId !== undefined && !selected.includes(selectedPersonId))
      fail(
        "selection_incomplete",
        "People record is outside the selected owner closure",
      );
    if (!bundle.profile.includePrivateContacts && hasContact([row.record]))
      fail(
        "private_contact_confirmation_required",
        "bundle contains private contacts without approval",
      );
  }
  validateHistoryLinkage(people, personVersions);
  validateAliasUniqueness(personAliases);
  assertExtraClosure(
    normalizedRows,
    new Set(selected),
    bundle.profile.includePrivateContacts,
  );
  const personIds = new Set(people.map((person) => person.id));
  if (
    personIds.size !== selected.length ||
    [...selected].some((personId) => !personIds.has(personId))
  )
    fail(
      "selection_incomplete",
      "bundle must contain exactly one canonical person per selected ID",
    );
  const sorted = sortRecords(bundle.records);
  if (canonicalJson(sorted) !== canonicalJson(bundle.records))
    fail("record_order_mismatch", "People records are not in canonical order");
  if (recordsDigest(bundle.records) !== bundle.recordsSha256)
    fail("records_checksum_mismatch", "People records checksum does not match");
  return bundle;
}

export function assertSupportedPeopleRecordType(type) {
  if (!PEOPLE_PROFILE_RECORD_TYPES.includes(type))
    fail(
      "unsupported_record_type",
      `People record type ${type} is unsupported`,
    );
}
