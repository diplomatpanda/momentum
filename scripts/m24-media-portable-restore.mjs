import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import {
  NOTE_RELATION_RECORD_ORDER,
  assertFreeBytes,
  assertConfinedFile,
  assertSafeAncestors,
  assertSafeEntry,
  canonicalJson,
  copyFileVerified,
  detectFixtureMediaType,
  readUtf8Lines,
  sha256,
  safeAttachmentPath,
  streamFileDigest,
  validateBundle,
  writeUtf8Lines,
} from "./m20-export.mjs";
import { restoreToDisposable } from "./m20-restore.mjs";
import {
  MEDIA_PORTABLE_SCHEMA_VERSION,
  validateMediaPortableProjection,
} from "./m24-media-portable-profile.mjs";

function genericRecord(row) {
  if (row.type !== "attachment") return row;
  const record = { ...row.record };
  delete record.version;
  const genericRow = { ...row, record };
  return {
    ...genericRow,
    recordSha256: sha256(
      canonicalJson({
        type: genericRow.type,
        id: genericRow.id,
        record: genericRow.record,
      }),
    ),
  };
}

function genericManifest(projection, rows) {
  const manifest = { ...projection.manifest };
  delete manifest.profile;
  delete manifest.galleryOccurrences;
  return {
    ...manifest,
    recordOrder: NOTE_RELATION_RECORD_ORDER,
    recordCounts: Object.fromEntries(
      NOTE_RELATION_RECORD_ORDER.map((type) => [
        type,
        rows.filter((row) => row.type === type).length,
      ]),
    ),
    attachments: rows
      .filter((row) => row.type === "attachment")
      .map((row) => row.record),
  };
}

/**
 * Restore only an already validated M24 named profile through the existing
 * disposable M20 restore boundary. The temporary generic envelope is an
 * adapter for the frozen v3 restore contract; attachment versions remain
 * bound through the named profile argument and are checked before restore.
 */
export async function restoreMediaPortableToDisposable({
  sandbox,
  projection,
  attachments,
  assetRoot,
  bundleDirectory,
}) {
  if (bundleDirectory)
    return restoreMediaPortableBundleToDisposable({
      sandbox,
      bundleDirectory,
      assetRoot,
    });
  const validated = validateMediaPortableProjection(projection);
  if (!Array.isArray(attachments))
    throw new Error("media portable attachment bytes are required");
  const bytesById = new Map();
  for (const attachment of attachments) {
    if (
      !attachment ||
      typeof attachment.id !== "string" ||
      bytesById.has(attachment.id)
    )
      throw new Error("media portable attachment bytes are not unique");
    if (!(attachment.bytes instanceof Uint8Array))
      throw new Error("media portable attachment bytes must be Uint8Array");
    bytesById.set(attachment.id, attachment.bytes);
  }
  const profileAttachments = validated.rows.filter(
    (row) => row.type === "attachment",
  );
  if (
    attachments.length !== profileAttachments.length ||
    profileAttachments.some(
      (row) =>
        !bytesById.has(row.id) ||
        bytesById.get(row.id).byteLength !== row.record.byteSize ||
        sha256(bytesById.get(row.id)) !== row.record.checksumSha256,
    )
  )
    throw new Error("media portable attachment bytes do not match profile");

  const rows = validated.rows.map(genericRecord);
  const recordsBytes = Buffer.from(
    `${rows.map((row) => canonicalJson(row)).join("\n")}\n`,
    "utf8",
  );
  const manifest = genericManifest(validated, rows);
  manifest.recordsSha256 = sha256(recordsBytes);
  const genericBundleDirectory = await mkdtemp(
    join(tmpdir(), "momentum-m24-media-"),
  );
  try {
    const attachmentDirectory = join(genericBundleDirectory, "attachments");
    await mkdir(attachmentDirectory, { recursive: true });
    await writeFile(
      join(genericBundleDirectory, "records.jsonl"),
      recordsBytes,
      {
        flag: "wx",
      },
    );
    const writtenAttachmentBytes = new Map();
    for (const row of profileAttachments) {
      const bytes = bytesById.get(row.id);
      const previous = writtenAttachmentBytes.get(row.record.path);
      if (previous) {
        if (!Buffer.from(previous).equals(Buffer.from(bytes)))
          throw new Error(
            "duplicate media attachment path has different bytes",
          );
        continue;
      }
      writtenAttachmentBytes.set(row.record.path, bytes);
      await writeFile(join(genericBundleDirectory, row.record.path), bytes, {
        flag: "wx",
      });
    }
    await writeFile(
      join(genericBundleDirectory, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      { encoding: "utf8", flag: "wx" },
    );
    await validateBundle(genericBundleDirectory);
    return await restoreToDisposable({
      sandbox,
      bundleDirectory: genericBundleDirectory,
      disposable: true,
      assetRoot,
      mediaProfile: validated,
    });
  } finally {
    await rm(genericBundleDirectory, { recursive: true, force: true });
  }
}

/** Read a named M24 v1/v2 bundle without loading attachment bytes. */
export async function readMediaPortableProjectionBundle(bundleDirectory) {
  if (typeof bundleDirectory !== "string" || !isAbsolute(bundleDirectory))
    throw new Error("media bundle must be an absolute path");
  const root = resolve(bundleDirectory);
  await assertSafeAncestors(root);
  await assertSafeEntry(root, { directory: true });
  const rootEntries = await readdir(root);
  if (
    rootEntries.length !== 3 ||
    ["attachments", "manifest.json", "records.jsonl"].some(
      (name) => !rootEntries.includes(name),
    )
  )
    throw new Error("media bundle contains an unlisted root entry");
  const manifestPath = join(root, "manifest.json");
  const manifestStat = await assertSafeEntry(manifestPath);
  if (manifestStat.size > 1_048_576)
    throw new Error("media manifest exceeds its byte limit");
  await assertConfinedFile(root, manifestPath);
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (manifest.recordFile !== "records.jsonl")
    throw new Error("media record file must be records.jsonl");
  const rows = [];
  const recordsPath = join(root, manifest.recordFile);
  await assertConfinedFile(root, recordsPath);
  const digest = await readUtf8Lines(recordsPath, {
    maxBytes: 64 * 1024 * 1024,
    onLine(line) {
      rows.push(JSON.parse(line));
    },
  });
  const projection = {
    manifest,
    rows,
    recordsSha256: digest.sha256,
    sourceItemId: rows.find((row) => row.type === "content_item")?.id,
  };
  const validated = validateMediaPortableProjection(projection);
  const attachmentRoot = join(root, "attachments");
  await assertSafeEntry(attachmentRoot, { directory: true });
  const names = new Set(await readdir(attachmentRoot));
  const expected = new Set();
  for (const attachment of validated.manifest.attachments) {
    if (
      !safeAttachmentPath(attachment.path) ||
      attachment.path !== `attachments/${attachment.sha256}`
    )
      throw new Error("media attachment path is not canonical");
    expected.add(attachment.sha256);
    const path = join(root, attachment.path);
    await assertConfinedFile(root, path);
    const digest = await streamFileDigest(path, {
      expectedSha256: attachment.sha256,
      expectedSize: attachment.size,
      prefixBytes: 12,
      label: "media attachment",
    });
    if (
      attachment.sourceKey !== undefined &&
      detectFixtureMediaType(digest.prefix) !== attachment.detectedMediaType
    )
      throw new Error("attachment detected media type mismatch");
  }
  if (
    names.size !== expected.size ||
    [...names].some((name) => !expected.has(name))
  )
    throw new Error("media attachment directory contains unlisted bytes");
  return validated;
}

export const validateMediaPortableBundle = readMediaPortableProjectionBundle;

/** Restore a named on-disk M24 profile; attachment bytes are streamed one at a time. */
export async function restoreMediaPortableBundleToDisposable({
  sandbox,
  bundleDirectory,
  assetRoot,
}) {
  const validated = await readMediaPortableProjectionBundle(bundleDirectory);
  const rows = validated.rows.map(genericRecord);
  const bundle = await mkdtemp(join(tmpdir(), "momentum-m24-media-file-"));
  try {
    const attachments = rows
      .filter((row) => row.type === "attachment")
      .map((row) => row.record);
    const unique = new Map(
      attachments.map((attachment) => [
        attachment.checksumSha256,
        attachment.byteSize,
      ]),
    );
    await assertFreeBytes(
      bundle,
      [...unique.values()].reduce((sum, size) => sum + size, 0),
      "media restore staging",
    );
    await mkdir(join(bundle, "attachments"), { mode: 0o700 });
    const recordsPath = join(bundle, "records.jsonl");
    const recordsResult = await writeUtf8Lines(
      recordsPath,
      rows.map((row) => canonicalJson(row)),
      { mode: 0o600 },
    );
    const copied = new Set();
    for (const attachment of attachments) {
      if (
        !safeAttachmentPath(attachment.path) ||
        copied.has(attachment.checksumSha256)
      )
        continue;
      copied.add(attachment.checksumSha256);
      const source = join(bundleDirectory, attachment.path);
      const target = join(bundle, attachment.path);
      await assertConfinedFile(bundleDirectory, source);
      await copyFileVerified(source, target, {
        expectedSha256: attachment.checksumSha256,
        expectedSize: attachment.byteSize,
        label: "media attachment",
      });
    }
    const manifest = genericManifest(validated, rows);
    manifest.recordsSha256 = recordsResult.sha256;
    await writeFile(
      join(bundle, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      { flag: "wx", mode: 0o600 },
    );
    await validateBundle(bundle);
    return await restoreToDisposable({
      sandbox,
      bundleDirectory: bundle,
      disposable: true,
      assetRoot,
      mediaProfile: validated,
    });
  } finally {
    await rm(bundle, { recursive: true, force: true });
  }
}

export async function runMediaPortableRestoreCli(argv = process.argv.slice(2)) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (
      !["--restore-disposable", "--bundle", "--asset-root"].includes(key) ||
      values.has(key)
    )
      throw new Error(
        "media restore arguments are not recognized or duplicated",
      );
    const value = key === "--restore-disposable" ? true : argv[++index];
    if (!value || (typeof value === "string" && value.startsWith("--")))
      throw new Error(`${key} requires a value`);
    values.set(key, value);
  }
  const bundleDirectory = values.get("--bundle");
  if (
    !values.has("--restore-disposable") ||
    !bundleDirectory ||
    !process.env.TEST_DATABASE_URL
  )
    throw new Error(
      "media restore requires --restore-disposable, --bundle and TEST_DATABASE_URL",
    );
  const { createDisposableDestination } =
    await import("./m20-disposable-destination.mjs");
  const destination = await createDisposableDestination(
    "momentum_m20_m24_media_cli",
    {
      assetRoot: values.get("--asset-root"),
    },
  );
  try {
    return await restoreMediaPortableBundleToDisposable({
      sandbox: destination.restoreSandbox,
      bundleDirectory,
      assetRoot: values.get("--asset-root") ?? destination.assetRoot,
    });
  } finally {
    await destination.close();
  }
}

if (
  process.argv[1] &&
  process.argv[1].endsWith("m24-media-portable-restore.mjs")
) {
  runMediaPortableRestoreCli()
    .then((result) => console.log(JSON.stringify(result)))
    .catch(() => {
      console.error(JSON.stringify({ error: "media_portable_restore_failed" }));
      process.exitCode = 1;
    });
}

export { MEDIA_PORTABLE_SCHEMA_VERSION };
