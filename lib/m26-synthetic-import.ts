import { createHash } from "node:crypto";

export const M26_IMPORT_SCHEMA_VERSION = 1;
export const M26_SOURCE_KIND = "synthetic-vault-fixture";
export const M26_FIXTURE_REVISION = "M26-02-baseline-v1";
export const M26_PERMISSION_VERSION = "M26-02-permission-v1";
export const M26_SYNTHETIC_FIXTURE_ROOT = "tests/fixtures/vault-inventory";
export const M26_SYNTHETIC_PILOT_PATH = "docs/vault-audit/pilot.json";
// Derived from the checked-in fixture and pilot with scripts/vault/dry-run.mjs.
// These are server-side authority pins, not caller-provided claims.
export const M26_SYNTHETIC_SOURCE_FINGERPRINT =
  "963685110c282e52dfad5afc7d05d37a06818898a1ffd0b2715f6bc05d24644b";
export const M26_SYNTHETIC_MANIFEST_CHECKSUM =
  "11c7306090a4480762d60d9ef3c1cfb2d979a0a9efd17a4824b31bc5acbd4ba2";
export const M26_SYNTHETIC_ALLOWED_SOURCE_PATHS = Object.freeze([
  "projects/Project Alpha.md",
  "projects/Project Beta.md",
  "notes/Shared Source.md",
  "notes/Embed Note.md",
] as const);
const ALPHA_PROJECT_CHECKSUM =
  "0f702fa91a5b6d69e3d7c532ddd343501eee5bde5f3b129e0a711f1e1688f3eb";
const BETA_PROJECT_CHECKSUM =
  "9a20a73b777a88b7185cee363ec2520467ae4063bd728b0354c161eac453fd0c";
const SHARED_SOURCE_CHECKSUM =
  "d323ae88affd376663673a553b5434e9706f7faa001aae82fcfb6df428da1b57";
const EMBED_NOTE_CHECKSUM =
  "53c2b27e0e7dcae62a1d092b7aa998c1102271ab7a944ef5560468eab6fe5216";
const PILOT_ATTACHMENT_CHECKSUM =
  "018bec67a07633bea3c096f12539d091e6f69a42e76341d9cec174e50fdbc74c";

export const M26_SYNTHETIC_ALLOWLIST = Object.freeze({
  ownerKey: "local",
  sourceKind: M26_SOURCE_KIND,
  fixtureRevision: M26_FIXTURE_REVISION,
  operation: "synthetic-import",
  externalNetwork: false,
  providers: Object.freeze([] as const),
  mounts: Object.freeze([] as const),
  sockets: Object.freeze([] as const),
  secrets: Object.freeze([] as const),
  fixtureRoot: M26_SYNTHETIC_FIXTURE_ROOT,
  pilotPath: M26_SYNTHETIC_PILOT_PATH,
});

export type SyntheticImportScope = {
  ownerKey: string;
  sourceKind: string;
  fixtureRevision: string;
  operation: string;
  permissionVersion: string;
  externalNetwork: boolean;
  providers: readonly string[];
  mounts: readonly string[];
  sockets: readonly string[];
  secrets: readonly string[];
  fixtureRoot: string;
  pilotPath: string;
};

export type SyntheticPermissionSnapshot = {
  ownerKey: "local";
  operation: "synthetic-import";
  version: typeof M26_PERMISSION_VERSION;
  fixtureRoot: typeof M26_SYNTHETIC_FIXTURE_ROOT;
  pilotPath: typeof M26_SYNTHETIC_PILOT_PATH;
  sourceFingerprint: typeof M26_SYNTHETIC_SOURCE_FINGERPRINT;
  manifestChecksum: typeof M26_SYNTHETIC_MANIFEST_CHECKSUM;
  limits: { maxEntries: 64; maxBlobs: 1 };
  facilities: {
    externalNetwork: false;
    providers: readonly [];
    mounts: readonly [];
    sockets: readonly [];
    secrets: readonly [];
  };
};

export const M26_SYNTHETIC_PERMISSION_SNAPSHOT: SyntheticPermissionSnapshot = {
  ownerKey: "local",
  operation: "synthetic-import",
  version: M26_PERMISSION_VERSION,
  fixtureRoot: M26_SYNTHETIC_FIXTURE_ROOT,
  pilotPath: M26_SYNTHETIC_PILOT_PATH,
  sourceFingerprint: M26_SYNTHETIC_SOURCE_FINGERPRINT,
  manifestChecksum: M26_SYNTHETIC_MANIFEST_CHECKSUM,
  limits: { maxEntries: 64, maxBlobs: 1 },
  facilities: {
    externalNetwork: false,
    providers: [],
    mounts: [],
    sockets: [],
    secrets: [],
  },
};

export type SyntheticImportEntryInput = {
  sourceKey: string;
  entryKind: "project" | "quest" | "note" | "attachment" | "link";
  sourcePath: string;
  sourceChecksum: string;
  occurrenceLocator?: string | null;
  destinationKind?: string | null;
  decision: "create" | "reuse" | "link" | "unresolved" | "skip" | "conflict";
  candidateDestinations?: readonly string[];
  reasonCode?: string | null;
  retryClass?: "safe-retry" | "new-review" | "manual-review" | null;
  mapping: Record<string, unknown>;
};

type SyntheticFixtureDescriptor = {
  sourceKey: string;
  entryKind: SyntheticImportEntryInput["entryKind"];
  sourcePath: string;
  sourceChecksum: string;
  occurrenceLocator: string | null;
  destinationKind: string;
  decision: SyntheticImportEntryInput["decision"];
  mapping: Record<string, unknown>;
};

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>))
      deepFreeze(child);
  }
  return value;
}

// Generated from the checked-in fixture through scripts/vault/dry-run.mjs.
// Callers may select occurrences, but cannot redefine source bytes,
// destination kind, canonical parent, or attachment ownership.
export const M26_SYNTHETIC_FIXTURE_DESCRIPTOR: readonly SyntheticFixtureDescriptor[] =
  deepFreeze([
    {
      sourceKey: "vault:projects/Project Alpha.md",
      entryKind: "project",
      sourcePath: "projects/Project Alpha.md",
      sourceChecksum: ALPHA_PROJECT_CHECKSUM,
      occurrenceLocator: null,
      destinationKind: "project",
      decision: "create",
      mapping: { name: "Project Alpha" },
    },
    {
      sourceKey: "vault:projects/Project Beta.md",
      entryKind: "project",
      sourcePath: "projects/Project Beta.md",
      sourceChecksum: BETA_PROJECT_CHECKSUM,
      occurrenceLocator: null,
      destinationKind: "project",
      decision: "create",
      mapping: { name: "Project Beta" },
    },
    {
      sourceKey: "vault:notes/Shared Source.md",
      entryKind: "note",
      sourcePath: "notes/Shared Source.md",
      sourceChecksum: SHARED_SOURCE_CHECKSUM,
      occurrenceLocator: null,
      destinationKind: "note",
      decision: "create",
      mapping: { title: "Shared Source" },
    },
    {
      sourceKey: "vault:notes/Embed Note.md",
      entryKind: "note",
      sourcePath: "notes/Embed Note.md",
      sourceChecksum: EMBED_NOTE_CHECKSUM,
      occurrenceLocator: null,
      destinationKind: "note",
      decision: "create",
      mapping: { title: "Embed Note" },
    },
    {
      sourceKey: "vault:projects/Project Alpha.md#task:alpha-task",
      entryKind: "quest",
      sourcePath: "projects/Project Alpha.md",
      sourceChecksum: ALPHA_PROJECT_CHECKSUM,
      occurrenceLocator: "line:4:0",
      destinationKind: "quest",
      decision: "create",
      mapping: {
        title: "Draft the first migration task",
        parentSourceKey: "vault:projects/Project Alpha.md",
      },
    },
    {
      sourceKey: "vault:projects/Project Beta.md#task:beta-task",
      entryKind: "quest",
      sourcePath: "projects/Project Beta.md",
      sourceChecksum: BETA_PROJECT_CHECKSUM,
      occurrenceLocator: "line:4:0",
      destinationKind: "quest",
      decision: "create",
      mapping: {
        title: "Verify the second migration task",
        parentSourceKey: "vault:projects/Project Beta.md",
      },
    },
    {
      sourceKey: "vault:notes/Shared Source.md#link:Embed Note:line:10",
      entryKind: "link",
      sourcePath: "notes/Shared Source.md",
      sourceChecksum: SHARED_SOURCE_CHECKSUM,
      occurrenceLocator: "line:10:12",
      destinationKind: "note-relation",
      decision: "link",
      mapping: {
        targetSourceKey: "vault:notes/Embed Note.md",
        relationType: "link",
      },
    },
    {
      sourceKey: "vault:notes/Embed Note.md#attachment:tiny.png:line:5:39",
      entryKind: "attachment",
      sourcePath: "notes/Embed Note.md",
      sourceChecksum: EMBED_NOTE_CHECKSUM,
      occurrenceLocator: "line:5:39",
      destinationKind: "content-item-attachment",
      decision: "create",
      mapping: {
        ownerSourceKey: "vault:notes/Embed Note.md",
        blobPath: "attachments/tiny.png",
        blobChecksum: PILOT_ATTACHMENT_CHECKSUM,
        byteSize: 3752,
      },
    },
    {
      sourceKey: "vault:projects/Project Alpha.md#link:Shared Alias:line:14:69",
      entryKind: "link",
      sourcePath: "projects/Project Alpha.md",
      sourceChecksum: ALPHA_PROJECT_CHECKSUM,
      occurrenceLocator: "line:14:69",
      destinationKind: "note-relation",
      decision: "unresolved",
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
      sourceChecksum: BETA_PROJECT_CHECKSUM,
      occurrenceLocator: "line:12:10",
      destinationKind: "note-relation",
      decision: "unresolved",
      mapping: {
        target: "Shared Alias",
        candidateSourceKeys: [
          "vault:notes/Alias One.md",
          "vault:notes/Alias Two.md",
        ],
      },
    },
  ]);

export type SyntheticImportEntry = SyntheticImportEntryInput & {
  id: string;
  sequence: number;
  requestId: string;
  destinationId: string | null;
  plannedFingerprint: string;
};

export type SyntheticImportPlan = {
  batch: {
    id: string;
    schemaVersion: number;
    sourceKind: typeof M26_SOURCE_KIND;
    fixtureRevision: typeof M26_FIXTURE_REVISION;
    sourceFingerprint: string;
    manifestChecksum: string;
    mappingFingerprint: string;
    permissionVersion: typeof M26_PERMISSION_VERSION;
    permissionSnapshot: SyntheticPermissionSnapshot;
  };
  entries: SyntheticImportEntry[];
};

const COUNT_KEYS = {
  project: "projects",
  quest: "quests",
  note: "notes",
  attachment: "attachments",
  link: "links",
} as const;

export class SyntheticImportBoundaryError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

export function stableJson(value: unknown): string {
  if (Array.isArray(value))
    return "[" + value.map((item) => stableJson(item)).join(",") + "]";
  if (value && typeof value === "object") {
    return (
      "{" +
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => JSON.stringify(key) + ":" + stableJson(item))
        .join(",") +
      "}"
    );
  }
  return JSON.stringify(value);
}

function sha256(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function uuidFrom(value: string) {
  const bytes = Buffer.from(sha256(value).slice(0, 32), "hex");
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return (
    hex.slice(0, 8) +
    "-" +
    hex.slice(8, 12) +
    "-" +
    hex.slice(12, 16) +
    "-" +
    hex.slice(16, 20) +
    "-" +
    hex.slice(20)
  );
}

function phase(entry: SyntheticImportEntryInput) {
  if (entry.entryKind === "project") return 10;
  if (entry.entryKind === "note") return 20;
  if (entry.entryKind === "quest") return 30;
  if (entry.entryKind === "link")
    return entry.decision === "unresolved" ? 90 : 40;
  return 50;
}

function compareEntries(
  left: SyntheticImportEntryInput,
  right: SyntheticImportEntryInput,
) {
  return (
    phase(left) - phase(right) ||
    left.entryKind.localeCompare(right.entryKind) ||
    left.sourceKey.localeCompare(right.sourceKey) ||
    (left.occurrenceLocator ?? "").localeCompare(right.occurrenceLocator ?? "")
  );
}

export function assertSyntheticImportScope(scope: SyntheticImportScope) {
  const expected = M26_SYNTHETIC_ALLOWLIST;
  if (
    scope.ownerKey !== expected.ownerKey ||
    scope.sourceKind !== expected.sourceKind ||
    scope.fixtureRevision !== expected.fixtureRevision ||
    scope.operation !== expected.operation ||
    scope.permissionVersion !== M26_PERMISSION_VERSION ||
    scope.externalNetwork !== expected.externalNetwork ||
    stableJson(scope.providers) !== stableJson(expected.providers) ||
    stableJson(scope.mounts) !== stableJson(expected.mounts) ||
    stableJson(scope.sockets) !== stableJson(expected.sockets) ||
    stableJson(scope.secrets) !== stableJson(expected.secrets) ||
    scope.fixtureRoot !== expected.fixtureRoot ||
    scope.pilotPath !== expected.pilotPath
  )
    throw new SyntheticImportBoundaryError("synthetic-scope-denied");
  return true;
}

function assertHash(value: string, code: string) {
  if (!/^[0-9a-f]{64}$/.test(value))
    throw new SyntheticImportBoundaryError(code);
}

export function expectedSyntheticImportCounts(
  entries: readonly SyntheticImportEntryInput[],
) {
  const counts: Record<string, number> = {};
  for (const entry of entries) {
    const key = COUNT_KEYS[entry.entryKind];
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

function planEntryInput(
  entry: SyntheticImportEntry,
): SyntheticImportEntryInput {
  return {
    sourceKey: entry.sourceKey,
    entryKind: entry.entryKind,
    sourcePath: entry.sourcePath,
    sourceChecksum: entry.sourceChecksum,
    occurrenceLocator: entry.occurrenceLocator,
    destinationKind: entry.destinationKind,
    decision: entry.decision,
    candidateDestinations: entry.candidateDestinations,
    reasonCode: entry.reasonCode,
    retryClass: entry.retryClass,
    mapping: entry.mapping,
  };
}

export function assertSyntheticImportPlanIntegrity(
  plan: SyntheticImportPlan,
  expectedCounts: Record<string, number>,
) {
  if (
    plan.batch.schemaVersion !== M26_IMPORT_SCHEMA_VERSION ||
    plan.batch.sourceKind !== M26_SOURCE_KIND ||
    plan.batch.fixtureRevision !== M26_FIXTURE_REVISION
  )
    throw new SyntheticImportBoundaryError("plan-integrity-mismatch");
  const expected = expectedSyntheticImportCounts(plan.entries);
  if (stableJson(expected) !== stableJson(expectedCounts))
    throw new SyntheticImportBoundaryError("expected-counts-mismatch");
  const scope: SyntheticImportScope = {
    ...M26_SYNTHETIC_ALLOWLIST,
    permissionVersion: M26_PERMISSION_VERSION,
  };
  const rebuilt = buildSyntheticImportPlan({
    scope,
    sourceFingerprint: plan.batch.sourceFingerprint,
    manifestChecksum: plan.batch.manifestChecksum,
    entries: plan.entries.map(planEntryInput),
  });
  if (
    rebuilt.batch.id !== plan.batch.id ||
    rebuilt.batch.schemaVersion !== plan.batch.schemaVersion ||
    rebuilt.batch.sourceKind !== plan.batch.sourceKind ||
    rebuilt.batch.fixtureRevision !== plan.batch.fixtureRevision ||
    rebuilt.batch.mappingFingerprint !== plan.batch.mappingFingerprint ||
    rebuilt.batch.permissionVersion !== plan.batch.permissionVersion ||
    permissionSnapshotChecksum(rebuilt.batch.permissionSnapshot) !==
      permissionSnapshotChecksum(plan.batch.permissionSnapshot) ||
    rebuilt.entries.length !== plan.entries.length
  )
    throw new SyntheticImportBoundaryError("plan-integrity-mismatch");
  const destinationIds = new Set<string>();
  for (let index = 0; index < rebuilt.entries.length; index += 1) {
    const actual = plan.entries[index];
    const expectedEntry = rebuilt.entries[index];
    if (
      actual.sequence !== index + 1 ||
      actual.id !== expectedEntry.id ||
      actual.requestId !== expectedEntry.requestId ||
      actual.destinationId !== expectedEntry.destinationId ||
      actual.plannedFingerprint !== expectedEntry.plannedFingerprint
    )
      throw new SyntheticImportBoundaryError("plan-integrity-mismatch");
    if (actual.destinationId) {
      if (destinationIds.has(actual.destinationId))
        throw new SyntheticImportBoundaryError("duplicate-destination-mapping");
      destinationIds.add(actual.destinationId);
    }
  }
  return true;
}

/** Re-validate a plan received by the DAL; never trust only the caller's map. */
export function assertSyntheticImportPlanEntries(
  entries: readonly SyntheticImportEntryInput[],
) {
  if (!entries.length || entries.length > 64)
    throw new SyntheticImportBoundaryError("synthetic-entry-limit");
  const descriptors = new Map(
    M26_SYNTHETIC_FIXTURE_DESCRIPTOR.map((descriptor) => [
      descriptor.sourceKey,
      descriptor,
    ]),
  );
  const keys = new Set<string>();
  const occurrences = new Set<string>();
  let blobCount = 0;
  for (const entry of entries) {
    const descriptor = descriptors.get(entry.sourceKey);
    if (
      keys.has(entry.sourceKey) ||
      !descriptor ||
      descriptor.entryKind !== entry.entryKind ||
      descriptor.sourcePath !== entry.sourcePath ||
      descriptor.sourceChecksum !== entry.sourceChecksum ||
      descriptor.occurrenceLocator !== (entry.occurrenceLocator ?? null) ||
      descriptor.destinationKind !== (entry.destinationKind ?? null) ||
      descriptor.decision !== entry.decision ||
      stableJson(descriptor.mapping) !== stableJson(entry.mapping) ||
      (entry.decision === "unresolved" &&
        stableJson(entry.candidateDestinations ?? []) !==
          stableJson(descriptor.mapping.candidateSourceKeys ?? []))
    )
      throw new SyntheticImportBoundaryError("fixture-entry-mismatch");
    keys.add(entry.sourceKey);
    const occurrence = `${entry.sourcePath}\u0000${entry.occurrenceLocator ?? ""}`;
    if (occurrences.has(occurrence))
      throw new SyntheticImportBoundaryError("duplicate-source-occurrence");
    occurrences.add(occurrence);
    if (entry.entryKind === "attachment") blobCount += 1;
    if ((entry.candidateDestinations?.length ?? 0) > 20)
      throw new SyntheticImportBoundaryError("synthetic-candidate-limit");
    if (blobCount > 1)
      throw new SyntheticImportBoundaryError("synthetic-blob-limit");
    if (
      Object.keys(entry.mapping).length > 16 ||
      Buffer.byteLength(stableJson(entry.mapping), "utf8") > 4096
    )
      throw new SyntheticImportBoundaryError("synthetic-mapping-limit");
  }
  return true;
}

export function buildSyntheticImportPlan(input: {
  scope: SyntheticImportScope;
  sourceFingerprint: string;
  manifestChecksum: string;
  entries: readonly SyntheticImportEntryInput[];
}): SyntheticImportPlan {
  assertSyntheticImportScope(input.scope);
  assertHash(input.sourceFingerprint, "invalid-source-fingerprint");
  assertHash(input.manifestChecksum, "invalid-manifest-checksum");
  if (input.sourceFingerprint !== M26_SYNTHETIC_SOURCE_FINGERPRINT)
    throw new SyntheticImportBoundaryError("fixture-source-mismatch");
  if (input.manifestChecksum !== M26_SYNTHETIC_MANIFEST_CHECKSUM)
    throw new SyntheticImportBoundaryError("fixture-manifest-mismatch");
  // The checked-in descriptor is the authority for ambiguous-link candidates.
  // Callers selecting the complete descriptor need not copy that derived list;
  // materialize it here before any validation or fingerprinting. Explicit
  // caller-provided candidates are still checked for an exact match below.
  const normalizedInputEntries = input.entries.map((entry) =>
    entry.decision === "unresolved" && entry.candidateDestinations == null
      ? {
          ...entry,
          candidateDestinations: [
            ...((entry.mapping.candidateSourceKeys as string[] | undefined) ??
              []),
          ],
          reasonCode: entry.reasonCode ?? "ambiguous-link",
          retryClass: entry.retryClass ?? "new-review",
        }
      : entry,
  );
  assertSyntheticImportPlanEntries(normalizedInputEntries);
  if (!normalizedInputEntries.length || normalizedInputEntries.length > 64)
    throw new SyntheticImportBoundaryError("synthetic-entry-limit");
  const entries = [...normalizedInputEntries].sort(compareEntries);
  const keys = new Set<string>();
  const occurrences = new Set<string>();
  const descriptors = new Map(
    M26_SYNTHETIC_FIXTURE_DESCRIPTOR.map((descriptor) => [
      descriptor.sourceKey,
      descriptor,
    ]),
  );
  let blobCount = 0;
  for (const entry of entries) {
    if (keys.has(entry.sourceKey))
      throw new SyntheticImportBoundaryError("duplicate-source-key");
    keys.add(entry.sourceKey);
    const descriptor = descriptors.get(entry.sourceKey);
    if (
      !descriptor ||
      descriptor.entryKind !== entry.entryKind ||
      descriptor.sourcePath !== entry.sourcePath ||
      descriptor.sourceChecksum !== entry.sourceChecksum ||
      descriptor.occurrenceLocator !== (entry.occurrenceLocator ?? null) ||
      descriptor.destinationKind !== (entry.destinationKind ?? null) ||
      descriptor.decision !== entry.decision ||
      stableJson(descriptor.mapping) !== stableJson(entry.mapping)
    )
      throw new SyntheticImportBoundaryError("fixture-entry-path-mismatch");
    const occurrence = `${entry.sourcePath}\u0000${entry.occurrenceLocator ?? ""}`;
    if (occurrences.has(occurrence))
      throw new SyntheticImportBoundaryError("duplicate-source-occurrence");
    occurrences.add(occurrence);
    if (entry.entryKind === "attachment") blobCount += 1;
    if (blobCount > 1)
      throw new SyntheticImportBoundaryError("synthetic-blob-limit");
    if (Object.keys(entry.mapping).length > 16)
      throw new SyntheticImportBoundaryError("synthetic-mapping-limit");
    if (Buffer.byteLength(stableJson(entry.mapping), "utf8") > 4096)
      throw new SyntheticImportBoundaryError("synthetic-mapping-limit");
    assertHash(entry.sourceChecksum, "invalid-entry-checksum");
    if (entry.entryKind === "link" && entry.decision === "unresolved") {
      if (!entry.reasonCode || entry.retryClass !== "new-review")
        throw new SyntheticImportBoundaryError("unresolved-link-needs-review");
      if (entry.candidateDestinations?.length !== 2)
        throw new SyntheticImportBoundaryError("unresolved-link-candidates");
    }
    if (
      entry.reasonCode &&
      ![
        "ambiguous-link",
        "unsupported-content-family",
        "unsupported-media-type",
        "missing-source",
        "source-checksum-mismatch",
        "canonical-conflict",
        "permission-denied",
        "lease-expired",
        "stale-fence",
        "asset-publication-failed",
        "transaction-aborted",
      ].includes(entry.reasonCode)
    )
      throw new SyntheticImportBoundaryError("unknown-reason-code");
  }
  const mappingFingerprint = sha256(
    stableJson(
      entries.map((entry) => ({
        sourceKey: entry.sourceKey,
        entryKind: entry.entryKind,
        decision: entry.decision,
        candidateDestinations: [...(entry.candidateDestinations ?? [])].sort(),
        mapping: entry.mapping,
      })),
    ),
  );
  const batchIdentity = [
    M26_IMPORT_SCHEMA_VERSION,
    M26_SOURCE_KIND,
    M26_FIXTURE_REVISION,
    input.sourceFingerprint,
    input.manifestChecksum,
    mappingFingerprint,
  ].join("\u0000");
  return {
    batch: {
      id: uuidFrom("batch:" + batchIdentity),
      schemaVersion: M26_IMPORT_SCHEMA_VERSION,
      sourceKind: M26_SOURCE_KIND,
      fixtureRevision: M26_FIXTURE_REVISION,
      sourceFingerprint: input.sourceFingerprint,
      manifestChecksum: input.manifestChecksum,
      mappingFingerprint,
      permissionVersion: M26_PERMISSION_VERSION,
      permissionSnapshot: M26_SYNTHETIC_PERMISSION_SNAPSHOT,
    },
    entries: entries.map((entry, index) => {
      const destinationId =
        entry.decision === "unresolved" || entry.decision === "skip"
          ? null
          : uuidFrom(
              "destination:" +
                M26_IMPORT_SCHEMA_VERSION +
                ":" +
                entry.entryKind +
                ":" +
                entry.sourceKey,
            );
      const plannedFingerprint = sha256(
        stableJson({
          sourceKey: entry.sourceKey,
          sourceChecksum: entry.sourceChecksum,
          decision: entry.decision,
          mapping: entry.mapping,
        }),
      );
      return {
        ...entry,
        candidateDestinations: [...(entry.candidateDestinations ?? [])],
        id: uuidFrom("entry:" + batchIdentity + ":" + entry.sourceKey),
        sequence: index + 1,
        requestId: uuidFrom("request:" + batchIdentity + ":" + entry.sourceKey),
        destinationId,
        plannedFingerprint,
      };
    }),
  };
}

export function receiptChecksum(input: {
  batchId: string;
  operation: "apply" | "rollback";
  sequence: number;
  entryId: string;
  result: string;
  beforeFingerprint?: string | null;
  afterFingerprint?: string | null;
  reasonCode?: string | null;
}) {
  return sha256(stableJson(input));
}

export function permissionSnapshotChecksum(
  snapshot: SyntheticPermissionSnapshot,
) {
  return sha256(stableJson(snapshot));
}
