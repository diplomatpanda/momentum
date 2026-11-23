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
const sourceTupleId = "33333333-3333-4333-8333-333333333333";
const sourceItemId = "44444444-4444-4444-8444-444444444444";
const requestId = "55555555-5555-4555-8555-555555555555";

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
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
  unsupported.records[0].type = "person_alias";
  assert.throws(() => validatePeopleProfile(unsupported), {
    code: "unsupported_record_type",
  });
});
