import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { canonicalJson } from "../scripts/m20-export.mjs";
import {
  COORDINATOR_SELECTION_DOMAIN,
  CoordinatorCodecError,
  canonicalQuestSourceProjection,
  coordinatorReferenceResolution,
  coordinatorProposalChecksum,
  coordinatorSelectionFingerprint,
  coordinatorSourceChecksum,
  coordinatorSourceMarker,
  createCoordinatorFixture,
  selectionDescriptor,
  validateCoordinatorProposal,
} from "../lib/coordinator-codec.ts";

const digest = (value) =>
  createHash("sha256").update(value, "utf8").digest("hex");

function fixture() {
  return structuredClone(createCoordinatorFixture());
}

test("deterministic fixture validates and round-trips through the M20 codec", () => {
  const first = createCoordinatorFixture();
  const second = createCoordinatorFixture();
  assert.deepEqual(first, second);
  assert.deepEqual(
    validateCoordinatorProposal(JSON.parse(JSON.stringify(first))),
    first,
  );
  assert.equal(
    coordinatorProposalChecksum(first),
    coordinatorProposalChecksum(second),
  );
  assert.match(coordinatorProposalChecksum(first), /^[0-9a-f]{64}$/);
  assert.ok(
    first.sourceRefs.every((source) => /^[0-9a-f]{64}$/.test(source.checksum)),
  );
});

test("source provenance is canonical and cannot be hand-authored", () => {
  const proposal = fixture();
  const source = proposal.sourceRefs[0];
  const upper = { ...source, checksum: source.checksum.toUpperCase() };
  const normalized = validateCoordinatorProposal({
    ...proposal,
    sourceRefs: [upper, ...proposal.sourceRefs.slice(1)],
  });
  assert.equal(normalized.sourceRefs[0].checksum, source.checksum);
  assert.equal(
    coordinatorSourceMarker(normalized.sourceRefs[0]),
    `[source ${canonicalJson(normalized.sourceRefs[0])}]`,
  );
  assert.throws(
    () =>
      validateCoordinatorProposal({
        ...proposal,
        sourceRefs: [
          { ...source, marker: "forged" },
          ...proposal.sourceRefs.slice(1),
        ],
      }),
    CoordinatorCodecError,
  );
});

test("source checksum has an explicit runtime allowlist and strict quest projection", () => {
  const proposal = fixture();
  const quest = canonicalQuestSourceProjection({
    kind: "quest",
    id: "10000000-0000-4000-8000-000000000003",
    version: 3,
    projectId: "10000000-0000-4000-8000-000000000002",
    title: "Read the brief",
    notes: "Keep the source linked.",
    estimateMinutes: 30,
    status: "ready",
    blockedReason: null,
    parentQuestId: null,
    milestoneId: "10000000-0000-4000-8000-000000000005",
  });
  assert.equal(
    coordinatorSourceChecksum("quest", quest),
    proposal.sourceRefs[2].checksum,
  );
  assert.equal(
    coordinatorSourceChecksum("library", "Source text for the fixture."),
    proposal.sourceRefs[0].checksum,
  );
  assert.throws(
    () => coordinatorSourceChecksum("future", "body"),
    CoordinatorCodecError,
  );
  assert.throws(
    () => coordinatorSourceChecksum("quest", "body"),
    CoordinatorCodecError,
  );
  assert.throws(
    () => canonicalQuestSourceProjection({ ...quest, extra: true }),
    CoordinatorCodecError,
  );
  assert.throws(
    () =>
      canonicalQuestSourceProjection({ ...quest, estimateMinutes: Number.NaN }),
    CoordinatorCodecError,
  );
});

test("pure reference boundary distinguishes proposal-known IDs from external IDs", () => {
  const proposal = fixture();
  const known = coordinatorReferenceResolution(proposal);
  assert.ok(known.known.includes("10000000-0000-4000-8000-000000000003"));
  assert.deepEqual(known.external, []);

  const externalId = "10000000-0000-4000-8000-0000000000ff";
  const withExternalParent = {
    ...proposal,
    questEdits: proposal.questEdits.map((item) =>
      item.itemId.endsWith("00c")
        ? { ...item, payload: { ...item.payload, parentQuestId: externalId } }
        : item,
    ),
  };
  const resolution = coordinatorReferenceResolution(withExternalParent);
  assert.ok(resolution.external.includes(externalId));
  assert.doesNotThrow(() => validateCoordinatorProposal(withExternalParent));
});

test("selection fingerprint sorts item IDs and uses the M20 canonical JSON domain", () => {
  const input = {
    runId: "10000000-0000-4000-8000-000000000001",
    proposalVersion: 2,
    immutableArtifactChecksum: "A".repeat(64),
    items: [
      {
        itemId: "10000000-0000-4000-8000-00000000000c",
        kind: "quest",
        targetId: null,
        expectedVersion: null,
        payloadChecksum: "B".repeat(64),
      },
      {
        itemId: "10000000-0000-4000-8000-00000000000b",
        kind: "project",
        targetId: "10000000-0000-4000-8000-000000000002",
        expectedVersion: 3,
        payloadChecksum: "C".repeat(64),
      },
    ],
  };
  const descriptor = selectionDescriptor(input);
  assert.deepEqual(
    descriptor.items.map((item) => item.itemId),
    [
      "10000000-0000-4000-8000-00000000000b",
      "10000000-0000-4000-8000-00000000000c",
    ],
  );
  const expected = digest(
    COORDINATOR_SELECTION_DOMAIN + canonicalJson(descriptor),
  );
  assert.equal(coordinatorSelectionFingerprint(input), expected);
  assert.notEqual(
    canonicalJson({ text: "é" }),
    canonicalJson({ text: "e\u0301" }),
  );
  assert.throws(
    () => canonicalJson({ value: Number.NaN }),
    /nonfinite JSON number/,
  );
  for (const field of ["proposalVersion", "immutableArtifactChecksum"]) {
    const changed = {
      ...input,
      [field]: field === "proposalVersion" ? 3 : "D".repeat(64),
    };
    assert.notEqual(coordinatorSelectionFingerprint(changed), expected);
  }
});

test("hostile structured data fails closed before any runtime side effect", () => {
  const proposal = fixture();
  assert.throws(
    () => validateCoordinatorProposal({ ...proposal, mystery: true }),
    CoordinatorCodecError,
  );
  assert.throws(
    () =>
      validateCoordinatorProposal({
        ...proposal,
        questEdits: [proposal.questEdits[0], proposal.questEdits[0]],
      }),
    CoordinatorCodecError,
  );
  assert.throws(
    () =>
      validateCoordinatorProposal({
        ...proposal,
        questEdits: proposal.questEdits.map((item) =>
          item.itemId.endsWith("00b")
            ? {
                ...item,
                payload: {
                  ...item.payload,
                  parentQuestId: "10000000-0000-4000-8000-00000000000c",
                },
              }
            : item,
        ),
      }),
    CoordinatorCodecError,
  );
  assert.throws(
    () =>
      validateCoordinatorProposal({
        ...proposal,
        questEdits: proposal.questEdits.map((item) =>
          item.itemId.endsWith("00c")
            ? {
                ...item,
                payload: {
                  ...item.payload,
                  projectId: "10000000-0000-4000-8000-0000000000ff",
                },
              }
            : item,
        ),
      }),
    CoordinatorCodecError,
  );
  assert.throws(
    () =>
      validateCoordinatorProposal({
        ...proposal,
        goal: "C:\\private\\provider-instructions.txt",
      }),
    CoordinatorCodecError,
  );
  const cyclic = fixture();
  cyclic.goal = cyclic;
  assert.throws(
    () => validateCoordinatorProposal(cyclic),
    CoordinatorCodecError,
  );
});
