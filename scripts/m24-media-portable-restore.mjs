import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  NOTE_RELATION_RECORD_ORDER,
  canonicalJson,
  sha256,
  validateBundle,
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
}) {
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
  const bundleDirectory = await mkdtemp(join(tmpdir(), "momentum-m24-media-"));
  try {
    const attachmentDirectory = join(bundleDirectory, "attachments");
    await mkdir(attachmentDirectory, { recursive: true });
    await writeFile(join(bundleDirectory, "records.jsonl"), recordsBytes, {
      flag: "wx",
    });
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
      await writeFile(join(bundleDirectory, row.record.path), bytes, {
        flag: "wx",
      });
    }
    await writeFile(
      join(bundleDirectory, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      { encoding: "utf8", flag: "wx" },
    );
    await validateBundle(bundleDirectory);
    return await restoreToDisposable({
      sandbox,
      bundleDirectory,
      disposable: true,
      assetRoot,
      mediaProfile: validated,
    });
  } finally {
    await rm(bundleDirectory, { recursive: true, force: true });
  }
}

export { MEDIA_PORTABLE_SCHEMA_VERSION };
