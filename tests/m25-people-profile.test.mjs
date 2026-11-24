import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  followUpResultChecksum,
  transitionFollowUp,
} from "../lib/m25-follow-up-transition.mjs";

import {
  PEOPLE_PROFILE_ID,
  encodePeopleProfile,
  peopleRecoveryRestorePlan,
  peopleRecoverySelection,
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

test("preserves unsourced alias identity and finalized unknown provenance", () => {
  const alias = {
    id: aliasId,
    ownerKey: "local",
    personId,
    alias: "A. Person",
    normalizedAlias: "a. person",
    sourceItemId: null,
    sourceItemVersion: null,
    sourceChecksumSha256: null,
    sourceChecksumStatus: "unknown",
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

  const sourced = encodePeopleProfile({
    ...fixture(),
    personAliases: [{ ...alias, sourceItemId, sourceItemVersion: 1 }],
    contentItems: [
      {
        id: sourceItemId,
        ownerKey: "local",
        kind: "Note",
        title: "Source",
        body: "body",
        version: 1,
      },
    ],
    includePrivateContacts: true,
  });
  const sourcedRow = sourced.records.find(
    ({ type }) => type === "person_alias",
  );
  assert.equal(sourcedRow.record.sourceChecksumStatus, "unknown");
  assert.equal(sourcedRow.record.sourceChecksumSha256, null);
  assert.equal(validatePeopleProfile(sourced), sourced);
  const legacyAlias = { ...alias };
  delete legacyAlias.sourceChecksumSha256;
  delete legacyAlias.sourceChecksumStatus;
  assert.throws(
    () =>
      encodePeopleProfile({
        ...fixture(),
        personAliases: [legacyAlias],
        includePrivateContacts: true,
      }),
    { code: "invalid_record" },
  );
});

test("keeps linked provenance local and excludes generic note relations", () => {
  const alias = {
    id: aliasId,
    ownerKey: "local",
    personId,
    alias: "A. Person",
    normalizedAlias: "a. person",
    sourceItemId,
    sourceItemVersion: 1,
    sourceChecksumSha256: null,
    sourceChecksumStatus: "unknown",
    createdAt: "2026-11-23T12:02:00.123Z",
  };
  assert.throws(
    () =>
      encodePeopleProfile({
        ...fixture(),
        personAliases: [alias],
        contentItems: [{ id: sourceItemId, ownerKey: "remote", kind: "Note" }],
        includePrivateContacts: true,
      }),
    { code: "owner_scope" },
  );
  assert.throws(
    () =>
      encodePeopleProfile({
        ...fixture(),
        noteRelations: [{ id: sourceItemId, ownerKey: "local" }],
        includePrivateContacts: true,
      }),
    { code: "unsupported_record_type" },
  );
});

test("round-trips gallery occurrence provenance only with exact content and attachment parents", () => {
  const attachmentId = "28282828-2828-4282-8282-282828282828";
  const relationshipId = "29292929-2929-4292-8292-292929292929";
  const input = fixture();
  input.contentItems = [
    {
      id: sourceItemId,
      ownerKey: "local",
      kind: "Note",
      title: "Gallery source",
      body: "![[image.png]]",
      version: 1,
    },
  ];
  input.relationships = [
    {
      id: relationshipId,
      ownerKey: "local",
      requestId,
      personId,
      libraryItemId: sourceItemId,
      projectId: null,
      questId: null,
      version: 1,
      removedAt: null,
      removedRequestId: null,
      createdAt: "2026-11-23T12:00:00Z",
      updatedAt: "2026-11-23T12:00:00Z",
    },
  ];
  input.attachments = [
    {
      id: attachmentId,
      ownerKey: "local",
      contentItemId: sourceItemId,
      checksumSha256: digest("gallery"),
      byteSize: 7,
      path: `attachments/${digest("gallery")}`,
    },
  ];
  input.galleryOccurrences = [
    {
      ownerKey: "local",
      occurrenceKey: "gallery:1",
      contentItemId: sourceItemId,
      sourceVersion: 1,
      sourceChecksumSha256: digest("source"),
      occurrenceLocator: "line:1:1",
      sourcePosition: 0,
      rawReference: "![[image.png]]",
      rawTarget: "image.png",
      rawFragment: null,
      rawPipe: null,
      caption: null,
      altText: null,
      confirmedWidth: null,
      status: "resolved",
      attachmentId,
      createdAt: "2026-11-23T12:00:00Z",
      updatedAt: "2026-11-23T12:00:00Z",
    },
  ];
  const bundle = encodePeopleProfile({
    ...input,
    includePrivateContacts: true,
  });
  assert.equal(
    bundle.records.find(({ type }) => type === "gallery_occurrence").id,
    "gallery:1",
  );
  assert.equal(validatePeopleProfile(bundle), bundle);
});

test("preserves reviewed dedupe, bounded linked work/media, and follow-up receipts", () => {
  const secondId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const secondVersionId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const candidateId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const decisionId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const interactionId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const interactionVersionId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
  const relationshipId = "12121212-1212-4121-8121-121212121212";
  const relationshipRemovalId = "13131313-1313-4131-8131-131313131313";
  const actionId = "14141414-1414-4141-8141-141414141414";
  const projectId = "15151515-1515-4151-8151-151515151515";
  const questId = "16161616-1616-4161-8161-161616161616";
  const attachmentId = "17171717-1717-4171-8171-171717171717";
  const input = fixture();
  input.personIds = [personId, secondId];
  input.people.push({
    ...input.people[0],
    id: secondId,
    requestId: "18181818-1818-4181-8181-181818181818",
    displayName: "M25 Person A",
    normalizedDisplayName: "m25 person a",
    version: 1,
  });
  input.personVersions.push({
    ...input.personVersions[0],
    id: secondVersionId,
    personId: secondId,
    version: 1,
    organization: "Synthetic Org",
    notes: "Bounded codec fixture",
  });
  input.personFieldSources = [
    {
      id: "19191919-1919-4191-8191-191919191919",
      ownerKey: "local",
      personId,
      fieldName: "organization",
      fieldKey: null,
      sourceItemId,
      sourceItemVersion: 1,
      sourceChecksumSha256: null,
      sourceChecksumStatus: "unknown",
      sourceLocator: "line:2",
      createdAt: "2026-11-23T12:00:00Z",
    },
  ];
  input.personMergeCandidates = [
    {
      id: candidateId,
      ownerKey: "local",
      leftPersonId: personId,
      rightPersonId: secondId,
      evidence: [{ reason: "same display name" }],
      status: "keep_separate",
      version: 2,
      decidedAt: "2026-11-23T12:04:00Z",
      createdAt: "2026-11-23T12:02:00Z",
      updatedAt: "2026-11-23T12:04:00Z",
    },
  ];
  input.personIdentityDecisions = [
    {
      id: decisionId,
      ownerKey: "local",
      candidateId,
      requestId: "20202020-2020-4202-8202-202020202020",
      fromStatus: "pending",
      toStatus: "keep_separate",
      candidateVersion: 2,
      decidedAt: "2026-11-23T12:04:00Z",
    },
  ];
  input.contentItems = [
    {
      id: sourceItemId,
      ownerKey: "local",
      kind: "Note",
      title: "Synthetic source",
      body: "Bounded note",
      version: 2,
    },
  ];
  input.projects = [
    { id: projectId, ownerKey: "local", name: "Synthetic project" },
  ];
  input.quests = [
    { id: questId, ownerKey: "local", title: "Synthetic quest", projectId },
  ];
  input.attachments = [
    {
      id: attachmentId,
      ownerKey: "local",
      contentItemId: sourceItemId,
      checksumSha256: digest("bytes"),
      byteSize: 5,
      path: `attachments/${digest("bytes")}`,
    },
  ];
  input.interactions = [
    {
      id: interactionId,
      ownerKey: "local",
      requestId: "21212121-2121-4121-8121-212121212121",
      requestPayloadHash: digest("request"),
      personId,
      occurredAt: "2026-11-23T12:05:00Z",
      summary: "Synthetic interaction",
      channel: "note",
      followUpOn: "2026-11-25",
      followUpStatus: "pending",
      followUpSnoozedUntil: null,
      followUpCompletedAt: null,
      sourceItemId,
      sourceItemVersion: 1,
      version: 1,
      createdAt: "2026-11-23T12:05:00Z",
      updatedAt: "2026-11-23T12:05:00Z",
    },
  ];
  input.interactionVersions = [
    {
      id: interactionVersionId,
      ownerKey: "local",
      interactionId,
      version: 1,
      occurredAt: "2026-11-23T12:05:00Z",
      summary: "Synthetic interaction",
      channel: "note",
      followUpOn: "2026-11-25",
      followUpStatus: "pending",
      followUpSnoozedUntil: null,
      followUpCompletedAt: null,
      sourceItemId,
      sourceItemVersion: 1,
      recordedAt: "2026-11-23T12:05:00Z",
    },
    {
      id: "25252525-2525-4252-8252-252525252525",
      ownerKey: "local",
      interactionId,
      version: 2,
      occurredAt: "2026-11-23T12:05:00Z",
      summary: "Synthetic interaction",
      channel: "note",
      followUpOn: "2026-11-25",
      followUpStatus: "snoozed",
      followUpSnoozedUntil: "2026-11-27",
      followUpCompletedAt: null,
      sourceItemId,
      sourceItemVersion: 1,
      recordedAt: "2026-11-23T12:06:00Z",
    },
  ];
  input.interactions[0].version = 2;
  input.interactions[0].followUpStatus = "snoozed";
  input.interactions[0].followUpSnoozedUntil = "2026-11-27";
  input.relationships = [
    {
      id: relationshipId,
      ownerKey: "local",
      requestId: "22222222-2222-4222-8222-222222222222",
      personId,
      libraryItemId: sourceItemId,
      projectId: null,
      questId: null,
      version: 1,
      removedAt: null,
      removedRequestId: null,
      createdAt: "2026-11-23T12:05:00Z",
      updatedAt: "2026-11-23T12:05:00Z",
    },
    {
      id: "26262626-2626-4262-8262-262626262626",
      ownerKey: "local",
      requestId: "27272727-2727-4272-8272-272727272727",
      personId,
      libraryItemId: null,
      projectId: null,
      questId,
      version: 1,
      removedAt: null,
      removedRequestId: null,
      createdAt: "2026-11-23T12:05:00Z",
      updatedAt: "2026-11-23T12:05:00Z",
    },
  ];
  input.relationshipRemovals = [
    {
      id: relationshipRemovalId,
      ownerKey: "local",
      relationshipId,
      relationshipVersion: 1,
      requestId: "23232323-2323-4232-8232-232323232323",
      removedAt: "2026-11-23T12:06:00Z",
    },
  ];
  const emptyHash = digest("empty");
  input.followUpActions = [
    {
      id: actionId,
      ownerKey: "local",
      personId,
      interactionId,
      requestId: "24242424-2424-4242-8242-242424242424",
      action: "snooze",
      expectedVersion: 1,
      expectedFollowUpOn: "2026-11-25",
      expectedSnoozedUntil: null,
      requestedFollowUpOn: null,
      requestedSnoozedUntil: "2026-11-27",
      resultingVersion: 2,
      fromStatus: "pending",
      toStatus: "snoozed",
      fromFollowUpOn: "2026-11-25",
      toFollowUpOn: "2026-11-25",
      snoozedUntil: "2026-11-27",
      payloadHash: emptyHash,
      resultChecksum: emptyHash,
      resultCreatedAt: "2026-11-23T12:06:00Z",
      resultUpdatedAt: "2026-11-23T12:06:00Z",
      calendarOn: "2026-11-23",
      recordedAt: "2026-11-23T12:06:00Z",
    },
  ];
  const transition = transitionFollowUp({
    current: {
      ...input.interactionVersions[0],
      id: interactionId,
      personId,
      ownerKey: "local",
    },
    currentDate: "2026-11-23",
    personId,
    interactionId,
    requestId: input.followUpActions[0].requestId,
    action: "snooze",
    expectedVersion: 1,
    expectedFollowUpOn: "2026-11-25",
    expectedSnoozedUntil: null,
    requestedFollowUpOn: null,
    requestedSnoozedUntil: "2026-11-27",
  });
  input.followUpActions[0].payloadHash = transition.payloadHash;
  input.followUpActions[0].resultChecksum = followUpResultChecksum({
    ...input.interactionVersions[1],
    occurredAt: "2026-11-23T12:05:00.000000Z",
    ownerKey: "local",
    id: interactionId,
    personId,
  });
  const bundle = encodePeopleProfile({
    ...input,
    includePrivateContacts: true,
  });
  assert.equal(
    bundle.records.find(({ type }) => type === "person_field_source").record
      .sourceChecksumStatus,
    "unknown",
  );
  assert.equal(
    bundle.records.find(({ type }) => type === "person_follow_up_action").record
      .calendarOn,
    "2026-11-23",
  );
  assert.equal(validatePeopleProfile(bundle), bundle);
  const tamperedResult = structuredClone(input);
  tamperedResult.interactionVersions[1].summary = "Tampered immutable payload";
  tamperedResult.interactions[0].summary = "Tampered immutable payload";
  assert.throws(
    () =>
      encodePeopleProfile({ ...tamperedResult, includePrivateContacts: true }),
    { code: "follow_up_result_mismatch" },
  );
  const tamperedReceipt = structuredClone(input);
  tamperedReceipt.followUpActions[0].payloadHash = "0".repeat(64);
  assert.throws(
    () =>
      encodePeopleProfile({ ...tamperedReceipt, includePrivateContacts: true }),
    { code: "follow_up_receipt_checksum" },
  );
  const incomplete = {
    ...input,
    personIds: [personId],
    includePrivateContacts: true,
  };
  assert.throws(() => encodePeopleProfile(incomplete), {
    code: "selection_incomplete",
  });
});

test("requires explicit sorted selection and exposes named restore order", () => {
  assert.deepEqual(
    peopleRecoverySelection({
      personIds: [requestId, personId],
      includePrivateContacts: false,
    }),
    {
      kind: "people",
      personIds: [personId, requestId].sort(),
      includePrivateContacts: false,
    },
  );
  assert.throws(
    () => peopleRecoverySelection({ personIds: [personId, personId] }),
    { code: "invalid_selection" },
  );
  const plan = peopleRecoveryRestorePlan(
    encodePeopleProfile({ ...fixture(), includePrivateContacts: true }),
  );
  assert.equal(
    plan.transactionSetting,
    "momentum.follow_up_writer=m25_restore",
  );
  assert.deepEqual(
    plan.rows.map(({ type }) => type),
    ["person", "person_version", "person_version", "person_source_tuple"],
  );
});
