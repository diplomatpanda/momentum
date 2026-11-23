import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  PEOPLE_PROFILE_ID,
  encodePeopleProfile,
  validatePeopleProfile,
} from "../scripts/m25-people-profile.mjs";

const personId = "11111111-1111-4111-8111-111111111111";
const personVersionId = "22222222-2222-4222-8222-222222222222";
const latestPersonVersionId = "66666666-6666-4666-8666-666666666666";
const aliasId = "77777777-7777-4777-8777-777777777777";
const sourceTupleId = "33333333-3333-4333-8333-333333333333";
const sourceItemId = "44444444-4444-4444-8444-444444444444";
const requestId = "55555555-5555-4555-8555-555555555555";

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

function recordsDigest(records) {
  return digest(`${records.map(canonical).join("\n")}\n`);
}

function fixture({ currentContacts = [], historicalContacts = [] } = {}) {
  const oldBody = "Historical source body";
  const currentBody = "Current source body after an edit";
  return {
    personIds: [personId],
    people: [
      {
        id: personId,
        ownerKey: "local",
        requestId,
        displayName: "M25 Person A",
        normalizedDisplayName: "m25 person a",
        organization: "Synthetic Org",
        contactChannels: currentContacts,
        notes: "Bounded codec fixture",
        version: 2,
        createdAt: "2026-11-23T12:00:00.000000Z",
        updatedAt: "2026-11-23T12:01:00.000000Z",
      },
    ],
    personVersions: [
      {
        id: personVersionId,
        ownerKey: "local",
        personId,
        version: 1,
        displayName: "M25 Person A",
        normalizedDisplayName: "m25 person a",
        organization: "Earlier Synthetic Org",
        contactChannels: historicalContacts,
        notes: "Historical snapshot",
        aliases: ["Person A"],
        recordedAt: "2026-11-23T12:00:30.000000Z",
      },
      {
        id: latestPersonVersionId,
        ownerKey: "local",
        personId,
        version: 2,
        displayName: "M25 Person A",
        normalizedDisplayName: "m25 person a",
        organization: "Synthetic Org",
        contactChannels: currentContacts,
        notes: "Bounded codec fixture",
        aliases: ["Person A"],
        recordedAt: "2026-11-23T12:01:00.000000Z",
      },
    ],
    sourceTuples: [
      {
        id: sourceTupleId,
        ownerKey: "local",
        personId,
        fieldName: "organization",
        fieldKey: null,
        sourceItemId,
        sourceItemVersion: 1,
        sourceChecksumSha256: digest(oldBody),
        sourceLocator: "line:2",
      },
    ],
    currentSources: [
      {
        id: sourceItemId,
        ownerKey: "local",
        version: 2,
        body: currentBody,
        checksumSha256: digest(currentBody),
      },
    ],
  };
}

test("encodes a deterministic selected local People profile", () => {
  const input = fixture();
  const first = encodePeopleProfile({ ...input, includePrivateContacts: true });
  const second = encodePeopleProfile({
    ...input,
    includePrivateContacts: true,
  });

  assert.deepEqual(first, second);
  assert.equal(first.profile.id, PEOPLE_PROFILE_ID);
  assert.deepEqual(
    first.records.map(({ type, id }) => ({ type, id })),
    [
      { type: "person", id: personId },
      { type: "person_version", id: personVersionId },
      { type: "person_version", id: latestPersonVersionId },
      { type: "person_source_tuple", id: sourceTupleId },
    ],
  );
  const source = first.records.find(
    ({ type }) => type === "person_source_tuple",
  );
  assert.equal(source.record.sourceItemVersion, 1);
  assert.equal(
    source.record.sourceChecksumSha256,
    digest("Historical source body"),
  );
  assert.equal("body" in source.record, false);
  assert.equal(validatePeopleProfile(first), first);
});

test("requires explicit contact approval for current and historical snapshots", () => {
  assert.throws(
    () =>
      encodePeopleProfile({
        ...fixture({
          currentContacts: [{ kind: "email", value: "private@test" }],
        }),
        includePrivateContacts: false,
      }),
    { code: "private_contact_confirmation_required" },
  );
  assert.throws(
    () =>
      encodePeopleProfile({
        ...fixture({
          historicalContacts: [{ kind: "phone", value: "+1-555-0100" }],
        }),
        includePrivateContacts: false,
      }),
    { code: "private_contact_confirmation_required" },
  );
  const approved = encodePeopleProfile({
    ...fixture({
      currentContacts: [{ kind: "email", value: "private@test" }],
      historicalContacts: [{ kind: "phone", value: "+1-555-0100" }],
    }),
    includePrivateContacts: true,
  });
  assert.equal(
    approved.records[0].record.contactChannels[0].value,
    "private@test",
  );
  assert.equal(
    approved.records[1].record.contactChannels[0].value,
    "+1-555-0100",
  );
});

test("keeps local selection and recorded source version fail-closed", () => {
  const foreign = fixture();
  foreign.people[0].ownerKey = "other-owner";
  assert.throws(
    () => encodePeopleProfile({ ...foreign, includePrivateContacts: true }),
    { code: "owner_scope" },
  );

  const future = fixture();
  future.sourceTuples[0].sourceItemVersion = 3;
  assert.throws(
    () => encodePeopleProfile({ ...future, includePrivateContacts: true }),
    { code: "future_source_version" },
  );

  const futureHistory = fixture();
  futureHistory.personVersions[1].version = 3;
  assert.throws(
    () =>
      encodePeopleProfile({ ...futureHistory, includePrivateContacts: true }),
    { code: "future_history_version" },
  );

  const mismatchedLatest = fixture();
  mismatchedLatest.personVersions[1].notes = "Different current snapshot";
  assert.throws(
    () =>
      encodePeopleProfile({
        ...mismatchedLatest,
        includePrivateContacts: true,
      }),
    { code: "history_linkage" },
  );

  const duplicatePerson = fixture();
  duplicatePerson.personIds = [personId, requestId];
  duplicatePerson.people.push({ ...duplicatePerson.people[0] });
  assert.throws(
    () =>
      encodePeopleProfile({ ...duplicatePerson, includePrivateContacts: true }),
    { code: "selection_incomplete" },
  );
});

test("bounds contact channels and their string values", () => {
  const tooMany = fixture();
  tooMany.people[0].contactChannels = Array.from(
    { length: 101 },
    (_, index) => ({
      kind: `kind-${index}`,
      value: "value",
    }),
  );
  assert.throws(
    () => encodePeopleProfile({ ...tooMany, includePrivateContacts: true }),
    { code: "invalid_record" },
  );
  const tooLong = fixture();
  tooLong.people[0].contactChannels = [
    { kind: "email", value: "x".repeat(2001) },
  ];
  assert.throws(
    () => encodePeopleProfile({ ...tooLong, includePrivateContacts: true }),
    { code: "invalid_record" },
  );
});

test("canonicalizes UUID case and PostgreSQL microsecond timestamps", () => {
  const input = fixture();
  input.personIds = [personId.toUpperCase()];
  input.people[0].id = personId.toUpperCase();
  input.people[0].requestId = requestId.toUpperCase();
  input.people[0].createdAt = "2026-11-23T12:00:00Z";
  input.people[0].updatedAt = "2026-11-23T12:01:00.123Z";
  input.personVersions.forEach((version) => {
    version.personId = personId.toUpperCase();
    version.id = version.id.toUpperCase();
  });
  input.sourceTuples[0].id = sourceTupleId.toUpperCase();
  input.sourceTuples[0].personId = personId.toUpperCase();
  input.sourceTuples[0].sourceItemId = sourceItemId.toUpperCase();
  input.currentSources[0].id = sourceItemId.toUpperCase();

  const bundle = encodePeopleProfile({
    ...input,
    includePrivateContacts: true,
  });
  const person = bundle.records.find(({ type }) => type === "person").record;
  assert.equal(person.id, personId);
  assert.equal(person.createdAt, "2026-11-23T12:00:00.000000Z");
  assert.equal(person.updatedAt, "2026-11-23T12:01:00.123000Z");
  assert.equal(bundle.profile.selection.personIds[0], personId);
  assert.equal(validatePeopleProfile(bundle), bundle);
});

test("rejects tampering and unsupported People families", () => {
  const bundle = encodePeopleProfile({
    ...fixture(),
    includePrivateContacts: true,
  });
  const tampered = structuredClone(bundle);
  tampered.records[0].recordSha256 = "0".repeat(64);
  assert.throws(() => validatePeopleProfile(tampered), {
    code: "record_checksum_mismatch",
  });

  const unsupported = structuredClone(bundle);
  unsupported.records[0].type = "future_family";
  assert.throws(() => validatePeopleProfile(unsupported), {
    code: "unsupported_record_type",
  });

  const missingParent = structuredClone(bundle);
  missingParent.records = missingParent.records.filter(
    (row) => row.type !== "person",
  );
  missingParent.recordsSha256 = recordsDigest(missingParent.records);
  assert.throws(() => validatePeopleProfile(missingParent), {
    code: "missing_person_parent",
  });
});

test("preserves unsourced alias identity and rejects unverifiable alias provenance", () => {
  const alias = {
    id: aliasId,
    ownerKey: "local",
    personId,
    alias: "A. Person",
    normalizedAlias: "a. person",
    sourceItemId: null,
    sourceItemVersion: null,
    createdAt: "2026-11-23T12:02:00.123Z",
  };
  const bundle = encodePeopleProfile({
    ...fixture(),
    personAliases: [alias],
    includePrivateContacts: true,
  });
  assert.deepEqual(
    bundle.records.map(({ type, id }) => ({ type, id })),
    [
      { type: "person", id: personId },
      { type: "person_alias", id: aliasId },
      { type: "person_version", id: personVersionId },
      { type: "person_version", id: latestPersonVersionId },
      { type: "person_source_tuple", id: sourceTupleId },
    ],
  );
  assert.equal(
    bundle.records.find(({ type }) => type === "person_alias").record.createdAt,
    "2026-11-23T12:02:00.123000Z",
  );
  assert.equal(validatePeopleProfile(bundle), bundle);

  assert.throws(
    () =>
      encodePeopleProfile({
        ...fixture(),
        personAliases: [alias, { ...alias, id: latestPersonVersionId }],
        includePrivateContacts: true,
      }),
    { code: "duplicate_alias" },
  );

  const sourced = structuredClone(bundle);
  const sourcedRow = sourced.records.find(
    ({ type }) => type === "person_alias",
  );
  sourcedRow.record.sourceItemId = sourceItemId;
  sourcedRow.record.sourceItemVersion = 1;
  sourcedRow.recordSha256 = digest(canonical(sourcedRow.record));
  sourced.recordsSha256 = recordsDigest(sourced.records);
  assert.throws(() => validatePeopleProfile(sourced), {
    code: "unsupported_alias_provenance",
  });
});
