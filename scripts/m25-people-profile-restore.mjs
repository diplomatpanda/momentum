import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import postgres from "postgres";
import { canonicalJson } from "./m20-canonical-json.mjs";
import {
  assertConfinedDirectory,
  assertFreeBytes,
  assertSafeAncestors,
  assertSafeEntry,
} from "./m20-export.mjs";
import {
  expectedMigrations,
  PEOPLE_FOLLOW_UP_MIGRATION,
  supportsBundleMigrations,
  verifyBundledAsset,
} from "./m20-selection.mjs";
import {
  exactRecoveryKeys,
  insertRecoveryRow,
} from "./m20-selection-contract.mjs";
import {
  assertRecoverySandbox,
  inspectAssets,
  publishAssets,
  readRecoveryTableRows,
} from "./m20-selection-restore.mjs";
import { insertGalleryOccurrenceRow } from "./m24-gallery-occurrence-storage.mjs";
import {
  assertOwnerExportPrerequisites,
  copyPublishedAsset,
  publishNoReplace,
} from "./m20-project-export-publish.mjs";
import { requireRestoreSandboxCapability } from "./m20-disposable-destination.mjs";
import { readSelectedPeopleGraphInTransaction } from "./m25-people-profile-read.mjs";

import {
  PEOPLE_PROFILE_ID,
  PEOPLE_PROFILE_RECORD_TYPES,
  peopleRecoveryRestorePlan,
  peopleRecoverySelection,
  validatePeopleProfile,
} from "./m25-people-profile.mjs";

export const PEOPLE_BUNDLE_FORMAT = "momentum-people-recovery";
export const PEOPLE_BUNDLE_VERSION = 1;

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

function recordsBytes(records) {
  return Buffer.from(
    `${records.map((row) => canonicalJson(row)).join("\n")}\n`,
    "utf8",
  );
}

function bundleAttachments(records) {
  const attachments = new Map();
  for (const { type, record } of records) {
    if (type !== "attachment") continue;
    const sha256 = record.checksumSha256;
    const size = Number(record.byteSize);
    if (
      !/^[a-f0-9]{64}$/.test(sha256) ||
      !Number.isSafeInteger(size) ||
      size < 1 ||
      size > 536_870_912 ||
      (attachments.has(sha256) && attachments.get(sha256).size !== size)
    )
      fail("invalid_attachment", "People attachment metadata is invalid");
    attachments.set(sha256, {
      sha256,
      size,
      path: "attachments/" + sha256.slice(0, 2) + "/" + sha256,
    });
  }
  return [...attachments.values()].sort((a, b) =>
    a.sha256.localeCompare(b.sha256),
  );
}

function countsFor(records) {
  const counts = Object.fromEntries(
    PEOPLE_PROFILE_RECORD_TYPES.map((type) => [type, 0]),
  );
  for (const { type } of records) counts[type]++;
  return counts;
}

function same(first, second) {
  return canonicalJson(first) === canonicalJson(second);
}

export class PeopleProfileRestoreError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "PeopleProfileRestoreError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new PeopleProfileRestoreError(code, message);
}

export async function publishPeopleProfileBundle({
  profile,
  assets = [],
  exportRoot,
  output,
  assetRoot,
  generatedAt = new Date().toISOString(),
  sourceMigrations,
}) {
  validatePeopleProfile(profile);
  const paths = await assertOwnerExportPrerequisites({
    exportRoot,
    out: output,
    assetRoot,
  });
  const bytes = recordsBytes(profile.records);
  const attachments = bundleAttachments(profile.records);
  const ledger = new Map(
    assets.map((row) => [row.checksumSha256, row.byteSize]),
  );
  if (
    ledger.size !== attachments.length ||
    attachments.some(({ sha256, size }) => ledger.get(sha256) !== size)
  )
    fail(
      "invalid_attachment",
      "People attachment scope differs from its published ledger",
    );
  await assertFreeBytes(
    dirname(paths.out),
    bytes.length + attachments.reduce((total, row) => total + row.size, 0),
    "People export staging",
  );
  const manifest = {
    format: PEOPLE_BUNDLE_FORMAT,
    schemaVersion: PEOPLE_BUNDLE_VERSION,
    profileId: PEOPLE_PROFILE_ID,
    profileVersion: profile.profile.version,
    profile: profile.profile,
    generatedAt,
    sourceMigrations: sourceMigrations ?? (await expectedMigrations()),
    recordCounts: countsFor(profile.records),
    recordsSha256: digest(bytes),
    attachments,
  };
  const stage = join(dirname(paths.out), `.m25-people-${randomUUID()}`);
  await mkdir(join(stage, "attachments"), { recursive: true, mode: 0o700 });
  try {
    await writeFile(join(stage, "records.jsonl"), bytes, {
      flag: "wx",
      mode: 0o600,
    });
    await writeFile(
      join(stage, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      { flag: "wx", mode: 0o600 },
    );
    for (const attachment of attachments) {
      const target = join(stage, attachment.path);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await copyPublishedAsset(paths.assetRoot, attachment, target);
    }
    await readPeopleProfileBundle(stage);
    await publishNoReplace(stage, paths.out);
    return {
      mode: "exported",
      profileId: PEOPLE_PROFILE_ID,
      recordsSha256: manifest.recordsSha256,
      recordCounts: manifest.recordCounts,
    };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function readBounded(path, maxBytes) {
  const info = await assertSafeEntry(path);
  if (info.size > maxBytes)
    fail("bundle_too_large", "People recovery file exceeds its bound");
  const bytes = await readFile(path);
  if (bytes.length > maxBytes)
    fail("bundle_too_large", "People recovery file exceeds its bound");
  return bytes;
}

function exactNames(actual, expected) {
  if (!same([...actual].sort(), [...expected].sort()))
    fail("invalid_bundle", "People bundle contains missing or unlisted paths");
}

async function validatePeopleBundleDirectory(bundlePath) {
  if (typeof bundlePath !== "string" || !isAbsolute(bundlePath))
    fail("invalid_bundle_path", "People bundle must be an absolute path");
  const root = resolve(bundlePath);
  await assertSafeAncestors(root);
  await assertSafeEntry(root, { directory: true });
  exactNames(await readdir(root), [
    "manifest.json",
    "records.jsonl",
    "attachments",
  ]);
  const decode = (value) =>
    new TextDecoder("utf-8", { fatal: true }).decode(value);
  const manifest = JSON.parse(
    decode(await readBounded(join(root, "manifest.json"), 1_048_576)),
  );
  exactRecoveryKeys(
    manifest,
    [
      "format",
      "schemaVersion",
      "profileId",
      "profileVersion",
      "profile",
      "generatedAt",
      "sourceMigrations",
      "recordCounts",
      "recordsSha256",
      "attachments",
    ],
    "People recovery manifest",
  );
  if (
    manifest.format !== PEOPLE_BUNDLE_FORMAT ||
    manifest.schemaVersion !== PEOPLE_BUNDLE_VERSION ||
    manifest.profileId !== PEOPLE_PROFILE_ID ||
    manifest.profileVersion !== manifest.profile?.version ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(
      manifest.generatedAt,
    ) ||
    Number.isNaN(Date.parse(manifest.generatedAt)) ||
    !(await supportsBundleMigrations(manifest.sourceMigrations))
  )
    fail(
      "unsupported_manifest",
      "People recovery manifest shape is unsupported",
    );

  const bytes = await readBounded(
    join(root, "records.jsonl"),
    64 * 1024 * 1024,
  );
  const lines = decode(bytes).split("\n");
  if (
    lines.pop() !== "" ||
    lines.length > 20_000 ||
    digest(bytes) !== manifest.recordsSha256
  )
    fail("invalid_records", "People records framing or checksum differs");
  const bundle = validatePeopleProfile({
    profile: manifest.profile,
    recordsSha256: manifest.recordsSha256,
    records: lines.map((line) => JSON.parse(line)),
  });
  const attachments = bundleAttachments(bundle.records);
  if (
    !same(manifest.recordCounts, countsFor(bundle.records)) ||
    !same(manifest.attachments, attachments) ||
    (!manifest.sourceMigrations.includes(PEOPLE_FOLLOW_UP_MIGRATION) &&
      bundle.records.some(({ type }) => type === "person_follow_up_action"))
  )
    fail(
      "invalid_manifest",
      "People record counts, media, or schema evidence differ",
    );
  const assetDirectory = join(root, "attachments");
  await assertConfinedDirectory(root, assetDirectory);
  const shards = Map.groupBy(attachments, ({ sha256 }) => sha256.slice(0, 2));
  exactNames(await readdir(assetDirectory), shards.keys());
  for (const [shard, media] of shards) {
    const path = join(assetDirectory, shard);
    await assertConfinedDirectory(root, path);
    exactNames(
      await readdir(path),
      media.map(({ sha256 }) => sha256),
    );
    for (const attachment of media) await verifyBundledAsset(root, attachment);
  }
  return { root, manifest, bundle, recordsSha256: manifest.recordsSha256 };
}

export async function readPeopleProfileBundle(bundlePath) {
  return (await validatePeopleBundleDirectory(bundlePath)).bundle;
}

export async function preparePeopleProfileRestore(bundlePath) {
  const bundle = await readPeopleProfileBundle(bundlePath);
  return {
    ...peopleRecoveryRestorePlan(bundle),
    recordsSha256: bundle.recordsSha256,
  };
}

export async function exportPeopleProfileFromDatabase({
  selectionFile,
  exportRoot,
  output,
  assetRoot,
  databaseUrl = process.env.DATABASE_URL,
}) {
  if (typeof selectionFile !== "string" || !isAbsolute(selectionFile))
    fail("invalid_selection_path", "People selection file must be absolute");
  await assertSafeAncestors(selectionFile);
  const input = JSON.parse(await readBounded(selectionFile, 32_768));
  exactRecoveryKeys(
    input,
    ["kind", "personIds", "includePrivateContacts"],
    "People selection",
  );
  if (input.kind !== "people")
    fail("invalid_selection", "People recovery requires a People selection");
  const selection = peopleRecoverySelection(input);
  if (typeof databaseUrl !== "string" || !databaseUrl.trim())
    fail("missing_database", "People export requires DATABASE_URL");
  const sql = postgres(databaseUrl, {
    prepare: false,
    max: 1,
    connect_timeout: 5,
  });
  try {
    const projection = await sql.begin(
      "isolation level repeatable read read only",
      async (tx) => {
        const sourceMigrations = (
          await tx`SELECT id FROM schema_migrations ORDER BY id`
        ).map(({ id }) => id);
        if (!(await supportsBundleMigrations(sourceMigrations)))
          fail(
            "unsupported_source_schema",
            "People export source ledger is unsupported",
          );
        const graph = await readSelectedPeopleGraphInTransaction(
          tx,
          selection.personIds,
          { includePrivateContacts: selection.includePrivateContacts },
        );
        return { ...graph, sourceMigrations };
      },
    );
    return publishPeopleProfileBundle({
      profile: projection.bundle,
      assets: projection.assets,
      exportRoot,
      output,
      assetRoot,
      sourceMigrations: projection.sourceMigrations,
    });
  } finally {
    await sql.end({ timeout: 5 });
  }
}

export async function runPeopleProfileExportCli(argv = process.argv.slice(2)) {
  const values = new Map();
  const allowed = [
    "--people",
    "--selection",
    "--export-root",
    "--out",
    "--asset-root",
  ];
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!allowed.includes(key) || values.has(key))
      fail(
        "invalid_arguments",
        "People export arguments are not recognized or duplicated",
      );
    if (key === "--people") values.set(key, true);
    else {
      const value = argv[++index];
      if (!value || value.startsWith("--"))
        fail("invalid_arguments", `${key} requires a value`);
      values.set(key, value);
    }
  }
  for (const key of ["--selection", "--export-root", "--out", "--asset-root"])
    if (!values.has(key))
      fail("invalid_arguments", `${key} is required for People export`);
  if (!values.has("--people"))
    fail("invalid_arguments", "People export requires --people");
  return exportPeopleProfileFromDatabase({
    selectionFile: values.get("--selection"),
    exportRoot: values.get("--export-root"),
    output: values.get("--out"),
    assetRoot: values.get("--asset-root"),
  });
}

const recordTables = new Map([
  ["content_item", "content_items"],
  ["project", "projects"],
  ["milestone", "project_milestones"],
  ["quest", "quests"],
  ["attachment", "content_item_attachments"],
  ["gallery_occurrence", "content_item_gallery_occurrences"],
  ["person", "people"],
  ["person_alias", "person_aliases"],
  ["person_field_source", "person_field_sources"],
  ["person_version", "person_versions"],
  ["person_merge_candidate", "person_merge_candidates"],
  ["person_identity_decision", "person_identity_decisions"],
  ["person_interaction", "person_interactions"],
  ["person_interaction_version", "person_interaction_versions"],
  ["person_interaction_source", "person_interaction_sources"],
  ["person_relationship", "person_relationships"],
  ["person_relationship_removal", "person_relationship_removals"],
  ["person_follow_up_action", "person_follow_up_actions"],
]);
const recordOrder = [...recordTables.keys()];
const nonPersistentFields = new Set([
  "sourceChecksumSha256",
  "sourceChecksumStatus",
]);

function orderedPeopleRows(records) {
  const grouped = Map.groupBy(records, ({ type }) => type);
  if ([...grouped.keys()].some((type) => !recordTables.has(type)))
    fail(
      "unsupported_restore_record",
      "People bundle includes evidence outside the writable profile",
    );
  const quests = grouped.get("quest") ?? [];
  const idMap = new Map(quests.map((row) => [row.id, row]));
  const seen = new Set();
  const visiting = new Set();
  const orderedQuests = [];
  function visit(row) {
    if (seen.has(row.id)) return;
    if (visiting.has(row.id))
      fail("invalid_quest_order", "linked quests contain a parent cycle");
    visiting.add(row.id);
    const parentId = row.record.parentQuestId;
    if (parentId) {
      const parent = idMap.get(parentId);
      if (!parent)
        fail("invalid_quest_order", "linked quest parent is missing");
      visit(parent);
    }
    visiting.delete(row.id);
    seen.add(row.id);
    orderedQuests.push(row);
  }
  for (const quest of quests) visit(quest);
  grouped.set("quest", orderedQuests);
  return recordOrder.flatMap((type) => grouped.get(type) ?? []);
}

async function insertPeopleRow(tx, { type, record }) {
  if (type === "gallery_occurrence") {
    await insertGalleryOccurrenceRow(tx, record);
    return;
  }
  const entries = Object.entries(record)
    .filter(([key]) => !nonPersistentFields.has(key))
    .map(([key, value]) => [
      key.replace(/[A-Z]/g, (char) => "_" + char.toLowerCase()),
      value,
    ]);
  const data = Object.fromEntries(entries);
  await insertRecoveryRow(
    tx,
    { table: recordTables.get(type), fields: data },
    data,
  );
}

async function inspectPeopleDestination(tx, state, rows, attachments) {
  const targetCounts = new Map();
  for (const { type } of rows) {
    const table = recordTables.get(type);
    targetCounts.set(table, (targetCounts.get(table) ?? 0) + 1);
  }
  if (attachments.length)
    targetCounts.set("content_asset_blobs", attachments.length);
  if (
    [...targetCounts.keys()].some(
      (name) => !state.baseline.inventory.includes(name),
    )
  )
    fail(
      "missing_destination_table",
      "a required People destination table is absent",
    );
  let fresh = true;
  let replay = true;
  for (const table of state.baseline.inventory) {
    const data = await readRecoveryTableRows(tx, table);
    const initial = state.baseline.seeded.get(table) ?? [];
    const expectedCount = targetCounts.get(table);
    if (!expectedCount) {
      if (
        !same(data.map(canonicalJson).sort(), initial.map(canonicalJson).sort())
      )
        fail(
          "destination_conflict",
          "People destination contains unrelated state",
        );
      continue;
    }
    fresh &&= data.length === 0;
    replay &&= data.length === expectedCount;
  }
  if (!fresh && !replay)
    fail(
      "destination_conflict",
      "People destination contains conflicting state",
    );
  return !fresh && replay;
}

export async function restorePeopleProfileToDisposable({
  sandbox,
  bundleDirectory,
  assetRoot,
}) {
  const state = requireRestoreSandboxCapability(sandbox);
  const validated = await validatePeopleBundleDirectory(bundleDirectory);
  const { bundle, manifest } = validated;
  const { attachments } = manifest;
  const rows = orderedPeopleRows(bundle.records);
  return state.begin(async (tx) => {
    await tx`SET LOCAL TIME ZONE 'UTC'`;
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${"momentum:m20:restore:" + state.name}, 0))`;
    if (!(await assertRecoverySandbox(tx, state)))
      fail(
        "unsupported_destination_schema",
        "People restore requires the reviewed follow-up schema",
      );
    const replay = await inspectPeopleDestination(tx, state, rows, attachments);
    const assets = await inspectAssets(
      assetRoot,
      manifest,
      manifest.recordsSha256,
    );
    if (!replay) {
      await tx`SET LOCAL momentum.follow_up_writer = 'm25_restore'`;
      for (const { sha256, size } of attachments)
        await tx`INSERT INTO content_asset_blobs
          (owner_key, checksum_sha256, byte_size, state, published_at)
          VALUES ('local', ${sha256}, ${size}, 'published', transaction_timestamp())`;
      for (const row of rows) await insertPeopleRow(tx, row);
    }
    const restored = await readSelectedPeopleGraphInTransaction(
      tx,
      bundle.profile.selection.personIds,
      { includePrivateContacts: bundle.profile.includePrivateContacts },
    );
    if (
      restored.bundle.recordsSha256 !== bundle.recordsSha256 ||
      !same(bundleAttachments(restored.bundle.records), attachments)
    )
      fail(
        "destination_conflict",
        "restored People records differ from the selected bundle",
      );
    await publishAssets(assetRoot, validated, assets);
    return {
      mode: replay ? "replay" : "restored",
      profileId: PEOPLE_PROFILE_ID,
      recordsSha256: bundle.recordsSha256,
      restoredRecords: rows.length,
    };
  });
}

export async function runPeopleProfileRestoreCli(argv = process.argv.slice(2)) {
  const allowed = new Set([
    "--people",
    "--restore-disposable",
    "--dry-run",
    "--bundle",
    "--asset-root",
  ]);
  let bundle;
  let restore = false;
  let dryRun = false;
  let assetRoot;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!allowed.has(arg))
      fail("invalid_arguments", "unrecognized People restore argument");
    if (arg === "--people") {
      // Marker only; the parent restore CLI routes by this flag.
      continue;
    }
    if (arg === "--dry-run") {
      if (dryRun) fail("invalid_arguments", "duplicate --dry-run");
      dryRun = true;
      continue;
    }
    if (arg === "--restore-disposable") {
      if (restore) fail("invalid_arguments", "duplicate --restore-disposable");
      restore = true;
    } else {
      if (arg === "--asset-root") {
        if (assetRoot) fail("invalid_arguments", "duplicate --asset-root");
        assetRoot = argv[++index];
        if (!assetRoot || assetRoot.startsWith("--"))
          fail("invalid_arguments", "--asset-root requires a value");
        continue;
      }
      if (bundle) fail("invalid_arguments", "duplicate --bundle");
      bundle = argv[++index];
      if (!bundle || bundle.startsWith("--"))
        fail("invalid_arguments", "--bundle requires a value");
    }
  }
  if ((!restore && !dryRun) || !bundle || (restore && dryRun))
    fail(
      "invalid_arguments",
      "use exactly one of --dry-run or --restore-disposable with --bundle <absolute-path>",
    );
  if (dryRun) {
    const plan = await preparePeopleProfileRestore(bundle);
    return {
      mode: "dry-run",
      profile: plan.profile,
      recordOrder: plan.recordOrder,
      recordsSha256: plan.recordsSha256,
    };
  }
  if (!process.env.TEST_DATABASE_URL)
    fail(
      "missing_database",
      "People disposable restore requires TEST_DATABASE_URL",
    );
  const { createDisposableDestination } =
    await import("./m20-disposable-destination.mjs");
  const destination = await createDisposableDestination(
    "momentum_m20_people_cli",
    { assetRoot },
  );
  try {
    return await restorePeopleProfileToDisposable({
      sandbox: destination.restoreSandbox,
      bundleDirectory: bundle,
      assetRoot: assetRoot ?? destination.assetRoot,
    });
  } finally {
    await destination.close();
  }
}

if (process.argv[1]?.endsWith("m25-people-profile-restore.mjs")) {
  runPeopleProfileRestoreCli()
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      console.error(
        JSON.stringify({ error: error?.code ?? "people_restore_failed" }),
      );
      process.exitCode = 1;
    });
}
