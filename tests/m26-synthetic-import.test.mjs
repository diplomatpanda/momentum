import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  M26_FIXTURE_REVISION,
  M26_PERMISSION_VERSION,
  M26_SOURCE_KIND,
  M26_SYNTHETIC_FIXTURE_ROOT,
  M26_SYNTHETIC_PILOT_PATH,
  M26_SYNTHETIC_SOURCE_FINGERPRINT,
  M26_SYNTHETIC_MANIFEST_CHECKSUM,
  M26_SYNTHETIC_FIXTURE_DESCRIPTOR,
  SyntheticImportBoundaryError,
  buildSyntheticImportPlan,
  assertSyntheticImportPlanIntegrity,
  receiptChecksum,
} from "../lib/m26-synthetic-import.ts";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

const alphaChecksum =
  "0f702fa91a5b6d69e3d7c532ddd343501eee5bde5f3b129e0a711f1e1688f3eb";
const betaChecksum =
  "9a20a73b777a88b7185cee363ec2520467ae4063bd728b0354c161eac453fd0c";
const sharedChecksum =
  "d323ae88affd376663673a553b5434e9706f7faa001aae82fcfb6df428da1b57";
const embedChecksum =
  "53c2b27e0e7dcae62a1d092b7aa998c1102271ab7a944ef5560468eab6fe5216";
const attachmentChecksum =
  "018bec67a07633bea3c096f12539d091e6f69a42e76341d9cec174e50fdbc74c";
const scope = {
  ownerKey: "local",
  sourceKind: M26_SOURCE_KIND,
  fixtureRevision: M26_FIXTURE_REVISION,
  operation: "synthetic-import",
  permissionVersion: M26_PERMISSION_VERSION,
  externalNetwork: false,
  providers: [],
  mounts: [],
  sockets: [],
  secrets: [],
  fixtureRoot: M26_SYNTHETIC_FIXTURE_ROOT,
  pilotPath: M26_SYNTHETIC_PILOT_PATH,
};

test("M26 descriptor hashes match checked-in fixture files", () => {
  const hashes = new Map();
  for (const descriptor of M26_SYNTHETIC_FIXTURE_DESCRIPTOR) {
    if (hashes.has(descriptor.sourcePath)) continue;
    const bytes = readFileSync(
      path.join(repoRoot, M26_SYNTHETIC_FIXTURE_ROOT, descriptor.sourcePath),
    );
    hashes.set(
      descriptor.sourcePath,
      createHash("sha256").update(bytes).digest("hex"),
    );
  }
  for (const descriptor of M26_SYNTHETIC_FIXTURE_DESCRIPTOR)
    assert.equal(hashes.get(descriptor.sourcePath), descriptor.sourceChecksum);
  const attachment = readFileSync(
    path.join(repoRoot, M26_SYNTHETIC_FIXTURE_ROOT, "attachments/tiny.png"),
  );
  assert.equal(
    createHash("sha256").update(attachment).digest("hex"),
    M26_SYNTHETIC_FIXTURE_DESCRIPTOR.find(
      (descriptor) => descriptor.entryKind === "attachment",
    ).mapping.blobChecksum,
  );
});

function entries() {
  return [
    {
      sourceKey: "vault:projects/Project Alpha.md",
      entryKind: "project",
      sourcePath: "projects/Project Alpha.md",
      sourceChecksum: alphaChecksum,
      decision: "create",
      destinationKind: "project",
      mapping: { name: "Project Alpha" },
    },
    {
      sourceKey: "vault:projects/Project Beta.md",
      entryKind: "project",
      sourcePath: "projects/Project Beta.md",
      sourceChecksum: betaChecksum,
      decision: "create",
      destinationKind: "project",
      mapping: { name: "Project Beta" },
    },
    {
      sourceKey: "vault:notes/Shared Source.md",
      entryKind: "note",
      sourcePath: "notes/Shared Source.md",
      sourceChecksum: sharedChecksum,
      decision: "create",
      destinationKind: "note",
      mapping: { title: "Shared Source" },
    },
    {
      sourceKey: "vault:notes/Embed Note.md",
      entryKind: "note",
      sourcePath: "notes/Embed Note.md",
      sourceChecksum: embedChecksum,
      decision: "create",
      destinationKind: "note",
      mapping: { title: "Embed Note" },
    },
    {
      sourceKey: "vault:projects/Project Alpha.md#task:alpha-task",
      entryKind: "quest",
      sourcePath: "projects/Project Alpha.md",
      sourceChecksum: alphaChecksum,
      occurrenceLocator: "line:4:0",
      decision: "create",
      destinationKind: "quest",
      mapping: {
        title: "Draft the first migration task",
        parentSourceKey: "vault:projects/Project Alpha.md",
      },
    },
    {
      sourceKey: "vault:projects/Project Beta.md#task:beta-task",
      entryKind: "quest",
      sourcePath: "projects/Project Beta.md",
      sourceChecksum: betaChecksum,
      occurrenceLocator: "line:4:0",
      decision: "create",
      destinationKind: "quest",
      mapping: {
        title: "Verify the second migration task",
        parentSourceKey: "vault:projects/Project Beta.md",
      },
    },
    {
      sourceKey: "vault:notes/Shared Source.md#link:Embed Note:line:10",
      entryKind: "link",
      sourcePath: "notes/Shared Source.md",
      sourceChecksum: sharedChecksum,
      occurrenceLocator: "line:10:12",
      decision: "link",
      destinationKind: "note-relation",
      mapping: {
        targetSourceKey: "vault:notes/Embed Note.md",
        relationType: "link",
      },
    },
    {
      sourceKey: "vault:notes/Embed Note.md#attachment:tiny.png:line:5:39",
      entryKind: "attachment",
      sourcePath: "notes/Embed Note.md",
      sourceChecksum: embedChecksum,
      occurrenceLocator: "line:5:39",
      decision: "create",
      destinationKind: "content-item-attachment",
      mapping: {
        ownerSourceKey: "vault:notes/Embed Note.md",
        blobPath: "attachments/tiny.png",
        blobChecksum: attachmentChecksum,
        byteSize: 3752,
      },
    },
    {
      sourceKey: "vault:projects/Project Alpha.md#link:Shared Alias:line:14:69",
      entryKind: "link",
      sourcePath: "projects/Project Alpha.md",
      sourceChecksum: alphaChecksum,
      occurrenceLocator: "line:14:69",
      destinationKind: "note-relation",
      decision: "unresolved",
      candidateDestinations: [
        "vault:notes/Alias One.md",
        "vault:notes/Alias Two.md",
      ],
      reasonCode: "ambiguous-link",
      retryClass: "new-review",
      mapping: {
        target: "Shared Alias",
        candidateSourceKeys: [
          "vault:notes/Alias One.md",
          "vault:notes/Alias Two.md",
        ],
      },
    },
    {
      sourceKey: "vault:projects/Project Beta.md#link:Shared Alias:line:12:10",
      entryKind: "link",
      sourcePath: "projects/Project Beta.md",
      sourceChecksum: betaChecksum,
      occurrenceLocator: "line:12:10",
      destinationKind: "note-relation",
      decision: "unresolved",
      candidateDestinations: [
        "vault:notes/Alias One.md",
        "vault:notes/Alias Two.md",
      ],
      reasonCode: "ambiguous-link",
      retryClass: "new-review",
      mapping: {
        target: "Shared Alias",
        candidateSourceKeys: [
          "vault:notes/Alias One.md",
          "vault:notes/Alias Two.md",
        ],
      },
    },
  ];
}

test("M26 synthetic plan is deterministic and phase ordered", () => {
  const input = {
    scope,
    sourceFingerprint: M26_SYNTHETIC_SOURCE_FINGERPRINT,
    manifestChecksum: M26_SYNTHETIC_MANIFEST_CHECKSUM,
    entries: entries(),
  };
  const first = buildSyntheticImportPlan(input);
  const second = buildSyntheticImportPlan(input);
  assert.deepEqual(first, second);
  assert.match(first.batch.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(
    first.entries.map((entry) => entry.entryKind),
    [
      "project",
      "project",
      "note",
      "note",
      "quest",
      "quest",
      "link",
      "attachment",
      "link",
      "link",
    ],
  );
  assert.equal(
    first.entries.filter((entry) => entry.destinationId === null).length,
    2,
  );
  assert.ok(
    first.entries.every((entry) => /^[0-9a-f-]{36}$/.test(entry.requestId)),
  );
});

test("M26 plan integrity rejects derived-field and count tampering", () => {
  const plan = buildSyntheticImportPlan({
    scope,
    sourceFingerprint: M26_SYNTHETIC_SOURCE_FINGERPRINT,
    manifestChecksum: M26_SYNTHETIC_MANIFEST_CHECKSUM,
    entries: entries(),
  });
  const counts = {
    projects: 2,
    notes: 2,
    quests: 2,
    links: 3,
    attachments: 1,
  };
  assert.equal(assertSyntheticImportPlanIntegrity(plan, counts), true);
  const tampered = structuredClone(plan);
  tampered.entries[0].requestId = tampered.entries[1].requestId;
  assert.throws(
    () => assertSyntheticImportPlanIntegrity(tampered, counts),
    /plan-integrity-mismatch/,
  );
  assert.throws(
    () => assertSyntheticImportPlanIntegrity(plan, { projects: 1 }),
    /expected-counts-mismatch/,
  );
  for (const field of ["schemaVersion", "sourceKind", "fixtureRevision"]) {
    const changed = structuredClone(plan);
    changed.batch[field] =
      field === "schemaVersion" ? 99 : "caller-substituted";
    assert.throws(
      () => assertSyntheticImportPlanIntegrity(changed, counts),
      /plan-integrity-mismatch/,
    );
  }
});

test("M26 synthetic boundary ignores caller attempts to broaden facilities", () => {
  for (const patch of [
    { externalNetwork: true },
    { providers: ["fixture-provider"] },
    { mounts: ["workspace"] },
    { sockets: ["docker"] },
    { permissionVersion: "caller-approved" },
  ]) {
    assert.throws(
      () =>
        buildSyntheticImportPlan({
          scope: { ...scope, ...patch },
          sourceFingerprint: M26_SYNTHETIC_SOURCE_FINGERPRINT,
          manifestChecksum: M26_SYNTHETIC_MANIFEST_CHECKSUM,
          entries: entries(),
        }),
      (error) =>
        error instanceof SyntheticImportBoundaryError &&
        error.code === "synthetic-scope-denied",
    );
  }
});

test("M26 synthetic authority rejects non-fixture digest claims", () => {
  assert.throws(
    () =>
      buildSyntheticImportPlan({
        scope,
        sourceFingerprint: "a".repeat(64),
        manifestChecksum: M26_SYNTHETIC_MANIFEST_CHECKSUM,
        entries: entries(),
      }),
    (error) =>
      error instanceof SyntheticImportBoundaryError &&
      error.code === "fixture-source-mismatch",
  );
  assert.throws(
    () =>
      buildSyntheticImportPlan({
        scope,
        sourceFingerprint: M26_SYNTHETIC_SOURCE_FINGERPRINT,
        manifestChecksum: "b".repeat(64),
        entries: entries(),
      }),
    (error) =>
      error instanceof SyntheticImportBoundaryError &&
      error.code === "fixture-manifest-mismatch",
  );
});

test("M26 synthetic authority rejects paths outside the pinned fixture", () => {
  assert.throws(
    () =>
      buildSyntheticImportPlan({
        scope,
        sourceFingerprint: M26_SYNTHETIC_SOURCE_FINGERPRINT,
        manifestChecksum: M26_SYNTHETIC_MANIFEST_CHECKSUM,
        entries: entries().map((entry, index) =>
          index === 0
            ? { ...entry, sourcePath: "../workspace/secret.md" }
            : entry,
        ),
      }),
    (error) =>
      error instanceof SyntheticImportBoundaryError &&
      error.code === "fixture-entry-mismatch",
  );
});

test("M26 synthetic descriptor binds checksums, destinations, and attachment owner", () => {
  for (const mutate of [
    (entry) => ({ ...entry, sourceChecksum: "a".repeat(64) }),
    (entry) => ({ ...entry, destinationKind: "project" }),
    (entry) => ({
      ...entry,
      mapping: {
        ...entry.mapping,
        blobChecksum: "b".repeat(64),
      },
    }),
  ]) {
    assert.throws(
      () =>
        buildSyntheticImportPlan({
          scope,
          sourceFingerprint: M26_SYNTHETIC_SOURCE_FINGERPRINT,
          manifestChecksum: M26_SYNTHETIC_MANIFEST_CHECKSUM,
          entries: entries().map((entry) =>
            entry.entryKind === "attachment" ||
            entry.sourceKey.endsWith("Project Alpha.md")
              ? mutate(entry)
              : entry,
          ),
        }),
      (error) =>
        error instanceof SyntheticImportBoundaryError &&
        error.code === "fixture-entry-mismatch",
    );
  }
});

test("M26 ambiguous entries retain bounded reason evidence and reject unknown reasons", () => {
  assert.throws(
    () =>
      buildSyntheticImportPlan({
        scope,
        sourceFingerprint: M26_SYNTHETIC_SOURCE_FINGERPRINT,
        manifestChecksum: M26_SYNTHETIC_MANIFEST_CHECKSUM,
        entries: entries().map((entry, index) =>
          index === 8 ? { ...entry, reasonCode: "not-reviewed" } : entry,
        ),
      }),
    /unknown-reason-code/,
  );
  const plan = buildSyntheticImportPlan({
    scope,
    sourceFingerprint: M26_SYNTHETIC_SOURCE_FINGERPRINT,
    manifestChecksum: M26_SYNTHETIC_MANIFEST_CHECKSUM,
    entries: entries(),
  });
  const ambiguous = plan.entries.filter(
    (entry) => entry.decision === "unresolved",
  );
  assert.equal(ambiguous.length, 2);
  assert.ok(
    ambiguous.every((entry) => entry.candidateDestinations?.length === 2),
  );
  assert.equal(
    receiptChecksum({
      batchId: plan.batch.id,
      operation: "apply",
      sequence: ambiguous[0].sequence,
      entryId: ambiguous[0].id,
      result: "unresolved",
      reasonCode: "ambiguous-link",
    }),
    receiptChecksum({
      batchId: plan.batch.id,
      operation: "apply",
      sequence: ambiguous[0].sequence,
      entryId: ambiguous[0].id,
      result: "unresolved",
      reasonCode: "ambiguous-link",
    }),
  );
});
