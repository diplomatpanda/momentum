import assert from "node:assert/strict";
import test from "node:test";
import {
  RECURRENCE_PROFILE_FORMAT,
  RECURRENCE_PROFILE_VERSION,
  canonicalJson,
  createSyntheticRecurrenceProfileFixture,
  deserializeRecurrenceProfile,
  deterministicGeneratedRequestId,
  serializeRecurrenceProfile,
  sha256,
  validateRecurrenceProfile,
} from "../scripts/m13-recurrence-profile.mjs";

function copy(profile) {
  return structuredClone(profile);
}

function rehash(profile) {
  profile.recordsSha256 = sha256(canonicalJson(profile.records));
  return profile;
}

function record(profile, type) {
  return profile.records.find((entry) => entry.type === type).record;
}

test("versioned recurrence profile round-trips canonically and preserves receipt identity", () => {
  const profile = createSyntheticRecurrenceProfileFixture();
  assert.equal(profile.format, RECURRENCE_PROFILE_FORMAT);
  assert.equal(profile.version, RECURRENCE_PROFILE_VERSION);

  const bytes = serializeRecurrenceProfile(profile);
  assert.deepEqual(deserializeRecurrenceProfile(bytes), profile);
  assert.equal(
    serializeRecurrenceProfile(deserializeRecurrenceProfile(bytes)),
    bytes,
  );

  const occurrence = record(profile, "recurrence_occurrence");
  const receipt = record(profile, "recurrence_receipt");
  const templateRoot = record(profile, "template_root");
  const templateChild = record(profile, "template_child");
  assert.match(templateRoot.requestId, /^[0-9a-f-]{36}$/);
  assert.match(templateChild.requestId, /^[0-9a-f-]{36}$/);
  assert.equal(templateRoot.createdAt, "2026-03-01T12:00:00.000Z");
  assert.equal(templateChild.updatedAt, "2026-03-01T12:00:00.000Z");
  assert.notEqual(receipt.requestId, occurrence.generatedProjectRequestId);
  assert.match(occurrence.generatedProjectRequestId, /^[0-9a-f-]{36}$/);
  assert.match(occurrence.generatedChildRequestIds[0], /^[0-9a-f-]{36}$/);
  assert.equal(
    occurrence.generatedProjectRequestId,
    "ced79a0f-9ab1-4c38-8b43-76b25750d578",
  );
  assert.equal(
    occurrence.generatedChildRequestIds[0],
    "992fd3a2-7cf5-45c2-8f4c-042e39865c25",
  );
});

test("generated request IDs are stable but domain-separated", () => {
  const base = {
    ownerKey: "local",
    recurrenceId: "00000000-0000-4000-8000-000000000003",
    occurrenceKey: "00000000-0000-4000-8000-000000000003:2026-03-02",
    templateId: "00000000-0000-4000-8000-000000000001",
    templateVersion: 3,
  };
  const project = deterministicGeneratedRequestId({
    ...base,
    processKind: "project",
  });
  assert.equal(
    project,
    deterministicGeneratedRequestId({ ...base, processKind: "project" }),
  );
  assert.notEqual(
    project,
    deterministicGeneratedRequestId({ ...base, processKind: "quest" }),
  );
  assert.notEqual(
    project,
    deterministicGeneratedRequestId({
      ...base,
      processKind: "project-child",
      childTemplateId: "00000000-0000-4000-8000-000000000002",
      childTemplateVersion: 2,
      childPosition: 0,
    }),
  );
});

test("validator rejects checksum-preserving tampering of recurrence provenance", () => {
  const cases = [
    [
      "altered generated request ID",
      (profile) => {
        record(profile, "recurrence_occurrence").generatedProjectRequestId =
          "00000000-0000-4000-8000-000000000099";
      },
    ],
    [
      "workspace request linkage",
      (profile) => {
        record(
          profile,
          "recurrence_occurrence",
        ).workspace.generatedChildren[0].requestId =
          "00000000-0000-4000-8000-000000000099";
      },
    ],
    [
      "changed immutable original date",
      (profile) => {
        record(profile, "recurrence_occurrence").originalScheduledOn =
          "2026-03-03";
      },
    ],
    [
      "malformed occurrence timestamp",
      (profile) => {
        record(profile, "recurrence_occurrence").updatedAt =
          "2026-03-02T12:30:00+00:00";
      },
    ],
    [
      "foreign owner",
      (profile) => {
        record(profile, "recurrence").ownerKey = "foreign";
      },
    ],
    [
      "duplicate active effective date",
      (profile) => {
        const source = record(profile, "recurrence_occurrence");
        profile.records.splice(
          profile.records.findIndex(
            (entry) => entry.type === "recurrence_receipt",
          ),
          0,
          {
            type: "recurrence_occurrence",
            id: "00000000-0000-4000-8000-000000000098",
            record: { ...source, id: "00000000-0000-4000-8000-000000000098" },
          },
        );
      },
    ],
    [
      "missing append-only event",
      (profile) => {
        profile.records = profile.records.filter(
          (entry) => entry.type !== "recurrence_event",
        );
      },
    ],
  ];

  for (const [label, mutate] of cases) {
    const profile = copy(createSyntheticRecurrenceProfileFixture());
    mutate(profile);
    rehash(profile);
    assert.throws(() => validateRecurrenceProfile(profile), /.+/, label);
  }
});

test("validator rejects receipt and profile wire tampering before restore", () => {
  const alteredReceipt = copy(createSyntheticRecurrenceProfileFixture());
  record(
    alteredReceipt,
    "recurrence_receipt",
  ).normalizedPayload.effectiveDueOn = "2026-03-07";
  rehash(alteredReceipt);
  assert.throws(
    () => validateRecurrenceProfile(alteredReceipt),
    /payload hash/,
  );

  const noncanonical = serializeRecurrenceProfile(
    createSyntheticRecurrenceProfileFixture(),
  ).replace(
    '"format":"momentum-recurrence-recovery"',
    '"format": "momentum-recurrence-recovery"',
  );
  assert.throws(
    () => deserializeRecurrenceProfile(noncanonical),
    /canonical JSON/,
  );

  const wrongVersion = copy(createSyntheticRecurrenceProfileFixture());
  wrongVersion.version = RECURRENCE_PROFILE_VERSION + 1;
  assert.throws(
    () => validateRecurrenceProfile(wrongVersion),
    /unsupported recurrence profile version/,
  );
});

test("validator keeps versioned CAS and append-only event identity intact", () => {
  const staleReceipt = copy(createSyntheticRecurrenceProfileFixture());
  record(staleReceipt, "recurrence_receipt").result.occurrenceVersion = 1;
  rehash(staleReceipt);
  assert.throws(
    () => validateRecurrenceProfile(staleReceipt),
    /version is stale/,
  );

  const duplicateEvent = copy(createSyntheticRecurrenceProfileFixture());
  const event = record(duplicateEvent, "recurrence_event");
  duplicateEvent.records.push({
    type: "recurrence_event",
    id: "00000000-0000-4000-8000-000000000097",
    record: { ...event, id: "00000000-0000-4000-8000-000000000097" },
  });
  rehash(duplicateEvent);
  assert.throws(
    () => validateRecurrenceProfile(duplicateEvent),
    /more than one event/,
  );
});

test("validator binds event payload hash and event type to the command receipt", () => {
  const alteredHash = copy(createSyntheticRecurrenceProfileFixture());
  record(alteredHash, "recurrence_event").payloadHash = sha256(
    "altered event payload",
  );
  rehash(alteredHash);
  assert.throws(
    () => validateRecurrenceProfile(alteredHash),
    /payload hash does not match/,
  );

  const alteredType = copy(createSyntheticRecurrenceProfileFixture());
  record(alteredType, "recurrence_event").eventType = "skipped";
  rehash(alteredType);
  assert.throws(
    () => validateRecurrenceProfile(alteredType),
    /event type does not match/,
  );
});

test("validator preserves an exact historical template pin", () => {
  const profile = copy(createSyntheticRecurrenceProfileFixture());
  const root = record(profile, "template_root");
  const child = record(profile, "template_child");
  const occurrence = record(profile, "recurrence_occurrence");
  const receipt = record(profile, "recurrence_receipt");
  const event = record(profile, "recurrence_event");
  const historicalRoot = { ...root, version: 2 };
  const historicalChild = { ...child, version: 1, rootTemplateVersion: 2 };
  profile.records.splice(1, 0, {
    type: "template_root",
    id: root.id,
    record: historicalRoot,
  });
  profile.records.splice(3, 0, {
    type: "template_child",
    id: child.id,
    record: historicalChild,
  });
  const historicalRootRequest = deterministicGeneratedRequestId({
    ownerKey: "local",
    recurrenceId: occurrence.recurrenceId,
    occurrenceKey: occurrence.occurrenceKey,
    occurrenceId: occurrence.id,
    processKind: "project",
    templateId: root.id,
    templateVersion: 2,
  });
  const historicalChildRequest = deterministicGeneratedRequestId({
    ownerKey: "local",
    recurrenceId: occurrence.recurrenceId,
    occurrenceKey: occurrence.occurrenceKey,
    occurrenceId: occurrence.id,
    processKind: "project-child",
    templateId: root.id,
    templateVersion: 2,
    childTemplateId: child.id,
    childTemplateVersion: 1,
    childPosition: 0,
  });
  occurrence.generatedProjectRequestId = historicalRootRequest;
  occurrence.generatedChildRequestIds = [historicalChildRequest];
  occurrence.workspace.generatedProject.requestId = historicalRootRequest;
  occurrence.workspace.generatedChildren[0].requestId = historicalChildRequest;
  receipt.result.generatedProjectRequestId = historicalRootRequest;
  receipt.result.questIds = [occurrence.workspace.generatedChildren[0].id];
  event.templateVersion = 2;
  rehash(profile);
  validateRecurrenceProfile(profile);
});

test("validator fails closed when an occurrence pin has no exact template root", () => {
  const profile = copy(createSyntheticRecurrenceProfileFixture());
  const event = record(profile, "recurrence_event");
  event.templateVersion = 99;
  rehash(profile);
  assert.throws(
    () => validateRecurrenceProfile(profile),
    /event template pin is unresolved|occurrence template pin is unresolved/,
  );
});

test("template apply receipts and workspace closure are included in the wire contract", () => {
  const profile = copy(createSyntheticRecurrenceProfileFixture());
  const normalizedPayload = {
    mode: "project",
    templateId: "00000000-0000-4000-8000-000000000001",
    templateVersion: 3,
  };
  profile.records.splice(2, 0, {
    type: "template_apply_receipt",
    id: "00000000-0000-4000-8000-000000000012",
    record: {
      ownerKey: "local",
      requestId: "00000000-0000-4000-8000-000000000012",
      mode: "project",
      projectTemplateId: "00000000-0000-4000-8000-000000000001",
      questTemplateId: null,
      templateVersion: 3,
      payloadHash: sha256(canonicalJson(normalizedPayload)),
      normalizedPayload,
      targetProjectId: null,
      targetProjectVersion: null,
      projectId: "00000000-0000-4000-8000-000000000007",
      questIds: ["00000000-0000-4000-8000-000000000009"],
      createdAt: "2026-03-02T12:00:00.000Z",
    },
  });
  rehash(profile);
  validateRecurrenceProfile(profile);

  const malformed = copy(profile);
  record(malformed, "recurrence_occurrence").workspace.sourceLinks = [
    {
      id: "project:tampered",
      targetType: "project",
      targetId: "00000000-0000-4000-8000-000000000007",
      itemId: "00000000-0000-4000-8000-000000000009",
      createdAt: "2026-03-02T12:00:00.000Z",
    },
  ];
  rehash(malformed);
  assert.throws(
    () => validateRecurrenceProfile(malformed),
    /sourceLinks|source link/,
  );
});
