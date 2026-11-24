import {
  assertOwnerExportPrerequisites,
  publishNoReplace,
} from "./m20-project-export-publish.mjs";
import {
  assertConfinedDirectory,
  assertConfinedFile,
  assertSafeAncestors,
  assertSafeEntry,
  assertFreeBytes,
  canonicalJson,
  copyFileVerified,
  isWithin,
  safeAttachmentPath,
  sha256,
  streamFileDigest,
} from "./m20-export.mjs";
import { makeMediaPortableProjection } from "./m24-media-portable-profile.mjs";
import {
  hasGalleryOccurrenceSchema,
  readGalleryOccurrenceRows,
} from "./m24-gallery-occurrence-storage.mjs";
import { dirname, join, resolve, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { mkdir, lstat, rm, writeFile } from "node:fs/promises";

const OWNER_KEY = "local";
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const POSTGRESQL_INT32_MAX = 2_147_483_647;

function fail(code, message, details) {
  const error = new MediaPortableReadError(code, message, details);
  throw error;
}

export class MediaPortableReadError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "MediaPortableReadError";
    this.code = code;
    this.details = details;
  }
}

function assertGeneratedAt(value) {
  if (
    typeof value !== "string" ||
    !UTC_TIMESTAMP.test(value) ||
    Number.isNaN(Date.parse(value))
  )
    fail(
      "invalid_generated_at",
      "generatedAt must be an exact UTC ISO timestamp",
    );
}

function iso(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  fail("invalid_timestamp", "database timestamp is not a date or string");
}

function contentRecord(row) {
  return {
    id: String(row.id),
    requestId: String(row.request_id),
    kind: String(row.kind),
    title: String(row.title),
    body: String(row.body),
    originalUrl: row.original_url == null ? null : String(row.original_url),
    userComment: row.user_comment == null ? null : String(row.user_comment),
    originalBody: row.original_body == null ? null : String(row.original_body),
    originalUserComment:
      row.original_user_comment == null
        ? null
        : String(row.original_user_comment),
    tags: row.tags ?? [],
    status: String(row.status),
    capturedAt: iso(row.captured_at),
    archivedAt: iso(row.archived_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    version: Number(row.version),
  };
}

function attachmentFixture(row) {
  const checksum = String(row.checksum_sha256);
  const byteSize = Number(row.byte_size);
  return {
    id: String(row.id),
    path: `attachments/${checksum}`,
    sha256: checksum,
    size: byteSize,
    mediaType: String(row.detected_media_type),
    sourceRefs: [
      {
        type: "content_item",
        id: String(row.content_item_id),
        field: "attachment",
      },
    ],
    sourceKey: String(row.source_key),
    originalReference: String(row.original_reference),
    sourceMediaType:
      row.source_media_type == null ? null : String(row.source_media_type),
    detectedMediaType: String(row.detected_media_type),
    checksumSha256: checksum,
    byteSize,
    position: Number(row.position),
    caption: row.caption == null ? null : String(row.caption),
  };
}

function validateAttachmentVersion(row) {
  const version = Number(row.version);
  if (
    !Number.isSafeInteger(version) ||
    version < 1 ||
    version > POSTGRESQL_INT32_MAX
  )
    fail(
      "invalid_attachment_version",
      "attachment version is not a positive PostgreSQL int32",
      {
        attachmentId: String(row.id),
      },
    );
  return version;
}

/** Read one owner-local Library gallery under a repeatable read-only snapshot. */
export async function readSelectedMediaGallery(
  sql,
  sourceItemId,
  { assetRoot, generatedAt, ownerKey = OWNER_KEY } = {},
) {
  if (ownerKey !== OWNER_KEY)
    fail("unsupported_owner", "only the local owner is exportable", {
      ownerKey,
    });
  if (typeof sourceItemId !== "string" || !UUID.test(sourceItemId))
    fail("invalid_source_item", "selected source item id must be a UUID", {
      sourceItemId,
    });
  if (typeof assetRoot !== "string" || !assetRoot)
    fail(
      "asset_root_required",
      "assetRoot is required for verified gallery reads",
    );
  assertGeneratedAt(generatedAt);
  const assets = await assertPrivateDirectory(assetRoot, "asset root");

  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const [item] = await tx`
        SELECT id, owner_key, request_id, kind, title, body, original_url,
               user_comment, original_body, original_user_comment, tags, status,
               captured_at, archived_at, created_at, updated_at, version
        FROM content_items
        WHERE owner_key = ${OWNER_KEY} AND id = ${sourceItemId}
      `;
    if (!item)
      fail(
        "source_item_not_found",
        "selected local Library item was not found",
        {
          sourceItemId,
        },
      );

    const attachments = await tx`
        SELECT id, content_item_id, source_key, original_reference,
               source_media_type, detected_media_type, checksum_sha256,
               byte_size, position, caption, version
        FROM content_item_attachments
        WHERE owner_key = ${OWNER_KEY} AND content_item_id = ${sourceItemId}
        ORDER BY position, created_at, id
      `;
    const occurrences = (await hasGalleryOccurrenceSchema(tx))
      ? await readGalleryOccurrenceRows(tx, sourceItemId)
      : [];
    if (!attachments.length && !occurrences.length)
      fail("gallery_empty", "selected Library item has no media attachments", {
        sourceItemId,
      });

    const checksums = [
      ...new Set(attachments.map((row) => row.checksum_sha256)),
    ];
    const blobs = await tx`
        SELECT checksum_sha256, byte_size, state
        FROM content_asset_blobs
        WHERE owner_key = ${OWNER_KEY}
          AND checksum_sha256 = ANY(${checksums}::text[])
      `;
    const blobByChecksum = new Map(
      blobs.map((row) => [String(row.checksum_sha256), row]),
    );
    const fixtureAttachments = [];
    const attachmentVersions = new Map();
    for (const row of attachments) {
      const checksum = String(row.checksum_sha256);
      const byteSize = Number(row.byte_size);
      const blob = blobByChecksum.get(checksum);
      if (!blob)
        fail(
          "missing_asset_ledger",
          "gallery attachment has no asset ledger row",
          {
            attachmentId: String(row.id),
          },
        );
      if (blob.state !== "published")
        fail(
          "unpublished_asset_blob",
          "gallery attachment asset is not published",
          {
            checksum,
          },
        );
      if (Number(blob.byte_size) !== byteSize)
        fail(
          "asset_size_mismatch",
          "asset ledger and attachment sizes disagree",
          {
            checksum,
          },
        );
      const version = validateAttachmentVersion(row);
      const digest = await streamFileDigest(
        join(assets, checksum.slice(0, 2), checksum),
        {
          expectedSha256: checksum,
          expectedSize: byteSize,
          label: "published asset",
        },
      );
      if (digest.size !== byteSize)
        fail(
          "asset_size_mismatch",
          "published asset size does not match attachment",
          {
            attachmentId: String(row.id),
          },
        );
      fixtureAttachments.push(attachmentFixture(row));
      attachmentVersions.set(String(row.id), version);
    }

    return makeMediaPortableProjection({
      fixture: {
        generatedAt,
        projects: [],
        contentItems: [contentRecord(item)],
        milestones: [],
        quests: [],
        prerequisites: [],
        sourceLinks: [],
        projectEvents: [],
        companions: [],
        attempts: [],
        runEvents: [],
        artifacts: [],
        attachments: fixtureAttachments,
        noteRelations: [],
      },
      generatedAt,
      sourceItemId,
      attachmentVersions,
      galleryOccurrences: occurrences.length ? occurrences : undefined,
    });
  });
}

function assertPrivateOwned(stat, label) {
  if (process.platform !== "win32") {
    if ((stat.mode & 0o077) !== 0)
      fail(
        "directory_not_private",
        `${label} must not be group/world accessible`,
      );
    if (typeof process.getuid === "function" && stat.uid !== process.getuid())
      fail("directory_not_owned", `${label} must be owned by the exporter`);
  }
}

async function assertPrivateDirectory(path, label) {
  if (!isAbsolute(path))
    fail("absolute_path_required", `${label} must be absolute`);
  await assertSafeAncestors(path);
  const stat = await assertSafeEntry(path, { directory: true });
  assertPrivateOwned(stat, label);
  return resolve(path);
}

async function assertOutputTarget(exportRoot, output) {
  const destination = resolve(output);
  if (!isWithin(exportRoot, destination) || destination === exportRoot)
    fail("output_outside_root", "output must be inside the export root");
  await assertSafeAncestors(destination);
  const parent = dirname(destination);
  const parentStat = await assertSafeEntry(parent, { directory: true });
  assertPrivateOwned(parentStat, "output parent");
  if (!isWithin(exportRoot, parent))
    fail(
      "output_parent_outside_root",
      "output parent must be inside the export root",
    );
  try {
    await lstat(destination);
    fail("output_exists", "output destination already exists");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  return destination;
}

export async function publishMediaPortableProjection(
  projection,
  { exportRoot, out, assetRoot },
) {
  const { validateMediaPortableProjection } =
    await import("./m24-media-portable-profile.mjs");
  const validated = validateMediaPortableProjection(projection);
  const root = await assertPrivateDirectory(exportRoot, "export root");
  const assets = await assertPrivateDirectory(assetRoot, "asset root");
  const destination = await assertOutputTarget(root, out);
  const parent = dirname(destination);
  const stage = join(parent, `.m24-media-stage-${randomUUID()}`);
  let staged = false;
  try {
    await mkdir(stage, { mode: 0o700 });
    staged = true;
    const stageStat = await assertSafeEntry(stage, { directory: true });
    assertPrivateOwned(stageStat, "staging directory");
    const recordsBytes = Buffer.from(
      `${validated.rows.map((row) => canonicalJson(row)).join("\n")}\n`,
      "utf8",
    );
    if (sha256(recordsBytes) !== validated.recordsSha256)
      fail(
        "records_checksum_mismatch",
        "named media records checksum mismatch",
      );
    const recordsPath = join(stage, "records.jsonl");
    await writeFile(recordsPath, recordsBytes, { flag: "wx" });
    const attachmentsDirectory = join(stage, "attachments");
    await mkdir(attachmentsDirectory, { mode: 0o700 });
    const attachmentsStat = await assertSafeEntry(attachmentsDirectory, {
      directory: true,
    });
    assertPrivateOwned(attachmentsStat, "staging attachments directory");
    await assertConfinedDirectory(stage, attachmentsDirectory);
    const unique = new Map();
    for (const attachment of validated.manifest.attachments)
      unique.set(attachment.sha256, attachment.size);
    await assertFreeBytes(
      parent,
      [...unique.values()].reduce((sum, size) => sum + size, 0),
      "export staging",
    );
    for (const attachment of validated.manifest.attachments) {
      if (
        !safeAttachmentPath(attachment.path) ||
        attachment.path !== `attachments/${attachment.sha256}`
      )
        fail(
          "unsafe_attachment_path",
          "named media attachment path is not canonical",
        );
      const target = join(stage, attachment.path);
      try {
        await lstat(target);
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
        const source = join(
          assets,
          attachment.sha256.slice(0, 2),
          attachment.sha256,
        );
        await assertConfinedFile(assets, source);
        await copyFileVerified(source, target, {
          expectedSha256: attachment.sha256,
          expectedSize: attachment.size,
          label: "published asset",
        });
      }
      await assertConfinedFile(stage, target);
    }
    await writeFile(
      join(stage, "manifest.json"),
      `${JSON.stringify(validated.manifest, null, 2)}\n`,
      { encoding: "utf8", flag: "wx" },
    );
    await publishNoReplace(stage, destination);
    staged = false;
    return {
      profileId: validated.manifest.profile.id,
      profileVersion: validated.manifest.profile.version,
      schemaVersion: validated.manifest.schemaVersion,
      sourceItemId: validated.sourceItemId,
      attachmentCount: validated.manifest.attachments.length,
      recordsSha256: validated.recordsSha256,
    };
  } finally {
    if (staged) await rm(stage, { recursive: true, force: true });
  }
}

export function parseMediaPortableGalleryArgs(argv) {
  const values = new Map();
  const supported = [
    "--note",
    "--export-root",
    "--out",
    "--asset-root",
    "--generated-at",
  ];
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!supported.includes(key) || values.has(key))
      fail(
        "invalid_arguments",
        "arguments must be recognized unique named options",
      );
    const value = argv[++index];
    if (!value || value.startsWith("--"))
      fail("invalid_arguments", `${key} requires a value`);
    values.set(key, value);
  }
  for (const key of ["--note", "--export-root", "--out", "--asset-root"])
    if (!values.has(key)) fail("invalid_arguments", `${key} is required`);
  return {
    noteId: values.get("--note"),
    exportRoot: values.get("--export-root"),
    out: values.get("--out"),
    assetRoot: values.get("--asset-root"),
    generatedAt: values.get("--generated-at") ?? new Date().toISOString(),
  };
}

export async function runMediaPortableGalleryCli(argv = process.argv.slice(2)) {
  const requested = parseMediaPortableGalleryArgs(argv);
  if (!process.env.DATABASE_URL)
    fail("database_url_required", "DATABASE_URL is required for media export");
  const options = await assertOwnerExportPrerequisites(requested);
  const { default: postgres } = await import("postgres");
  const sql = postgres(process.env.DATABASE_URL, { max: 2, prepare: false });
  try {
    const projection = await readSelectedMediaGallery(sql, options.noteId, {
      assetRoot: options.assetRoot,
      generatedAt: options.generatedAt,
    });
    return await publishMediaPortableProjection(projection, options);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

export function mediaPortableGalleryFailureCode(error) {
  return typeof error?.code === "string" &&
    /^[a-z][a-z0-9_]{1,63}$/.test(error.code)
    ? error.code
    : "media_portable_gallery_export_failed";
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  runMediaPortableGalleryCli()
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      console.error(
        JSON.stringify({ error: mediaPortableGalleryFailureCode(error) }),
      );
      process.exitCode = 1;
    });
}
