import { createHash } from "node:crypto";

export const PEOPLE_PROFILE_ID = "m25.people-recovery";
export const PEOPLE_PROFILE_VERSION = 1;
export const PEOPLE_PROFILE_RECORD_TYPES = Object.freeze([
  "person",
  "person_alias",
  "person_version",
  "person_source_tuple",
]);
export const MAX_CONTACT_CHANNELS = 100;
export const MAX_CONTACT_STRING_LENGTH = 2000;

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

export class PeopleProfileError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "PeopleProfileError";
    this.code = code;
  }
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
  if (sourceItemId !== null)
    fail(
      "unsupported_alias_provenance",
      "person_alias source provenance requires a historical checksum",
    );
  return {
    ...value,
    id: aliasId,
    personId,
    sourceItemId,
    sourceItemVersion,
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
      (left.type === "person_alias" && right.type === "person_alias"
        ? left.record.normalizedAlias.localeCompare(
            right.record.normalizedAlias,
          ) || left.id.localeCompare(right.id)
        : 0) ||
      (left.record.version ?? 0) - (right.record.version ?? 0) ||
      left.id.localeCompare(right.id),
  );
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
}) {
  owner(ownerKey, "selection.ownerKey");
  if (
    !Array.isArray(personIds) ||
    personIds.length === 0 ||
    new Set(personIds).size !== personIds.length
  )
    fail("invalid_selection", "selection must contain unique person IDs");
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
  const records = sortRecords([
    ...normalizedPeople.map((value) => record("person", value)),
    ...normalizedAliases.map((value) => record("person_alias", value)),
    ...normalizedVersions.map((value) => record("person_version", value)),
    ...normalizedSources.map((value) => record("person_source_tuple", value)),
  ]);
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
  selected.forEach((value) => id(value, "people profile selection personId"));
  if (canonicalJson(selected) !== canonicalJson([...selected].sort()))
    fail("invalid_selection", "People selection must be sorted by stable ID");
  if (!Array.isArray(bundle.records))
    fail("invalid_bundle", "records must be an array");
  const seen = new Set();
  const people = [];
  const personAliases = [];
  const personVersions = [];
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
    id(row.id, "people profile record.id");
    if (row.record.id !== row.id || row.record.ownerKey !== OWNER_KEY)
      fail(
        "stable_identity_mismatch",
        "record ID or owner does not match its wrapper",
      );
    if (checksum(canonicalJson(row.record)) !== row.recordSha256)
      fail("record_checksum_mismatch", "People record checksum does not match");
    const normalized =
      row.type === "person"
        ? normalizePerson(row.record)
        : row.type === "person_alias"
          ? normalizePersonAlias(row.record)
          : row.type === "person_version"
            ? normalizePersonVersion(row.record)
            : normalizeSourceTuple(row.record, [], { requireCurrent: false });
    if (canonicalJson(normalized) !== canonicalJson(row.record))
      fail(
        "noncanonical_record",
        "People record is not canonically normalized",
      );
    if (row.type === "person") people.push(normalized);
    if (row.type === "person_alias") personAliases.push(normalized);
    if (row.type === "person_version") personVersions.push(normalized);
    const selectedPersonId =
      row.type === "person" ? row.record.id : row.record.personId;
    if (!selected.includes(selectedPersonId))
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
