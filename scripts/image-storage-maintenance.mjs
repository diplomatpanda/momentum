import { readFile, writeFile, rm, lstat, mkdir, rename } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import postgres from "postgres";

const { assetRoot, blobPath } = await import("../worker-dist/lib/asset-storage.js");
const { verifyManagedImage, estimateManagedImage } = await import(
  "../worker-dist/lib/image-storage.js"
);
const { publishManagedImage } = await import("../worker-dist/lib/image-storage.js");

const MAX_STATE_BYTES = 8 * 1024 * 1024;
const DEFAULT_BATCH = 25;

function fail(message) {
  const error = new Error(message);
  error.code = "image_maintenance_invalid";
  throw error;
}

function args(argv) {
  const values = new Map();
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!["--phase", "--state", "--batch-size", "--backup-manifest", "--backup-receipt", "--dry-run"].includes(key))
      fail(`unsupported option: ${key}`);
    if (key === "--dry-run") values.set(key, true);
    else {
      const value = argv[++i];
      if (!value || value.startsWith("--")) fail(`${key} requires a value`);
      values.set(key, value);
    }
  }
  const phase = values.get("--phase");
  if (!["inventory", "backfill", "verify", "reclaim"].includes(phase))
    fail("--phase must be inventory, backfill, verify or reclaim");
  const batchSize = Number(values.get("--batch-size") ?? DEFAULT_BATCH);
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 100)
    fail("--batch-size must be between 1 and 100");
  return {
    phase,
    statePath: resolve(values.get("--state") ?? "image-storage-maintenance.json"),
    batchSize,
    backupManifest: values.get("--backup-manifest"),
    backupReceipt: values.get("--backup-receipt"),
    dryRun: Boolean(values.get("--dry-run")),
  };
}

async function loadState(file) {
  try {
    const bytes = await readFile(file);
    if (bytes.byteLength > MAX_STATE_BYTES) fail("maintenance state exceeds the size limit");
    const value = JSON.parse(bytes.toString("utf8"));
    if (!value || typeof value !== "object") fail("maintenance state is invalid");
    return value;
  } catch (error) {
    if (error?.code === "ENOENT") return { version: 1, phases: {}, inventory: {} };
    throw error;
  }
}

async function saveState(file, state) {
  const bytes = Buffer.from(`${JSON.stringify(state, null, 2)}\n`);
  if (bytes.byteLength > MAX_STATE_BYTES) fail("maintenance state exceeds the size limit");
  await writeFile(file, bytes, { flag: "w", mode: 0o600 });
}

function increment(state, key, amount = 1) {
  state.counts ??= {};
  state.counts[key] = (state.counts[key] ?? 0) + amount;
}

function representation(row, mediaType) {
  return {
    originalChecksumSha256: String(row.checksum_sha256),
    originalByteSize: Number(row.byte_size),
    originalMediaType: String(row.original_media_type ?? mediaType ?? "application/octet-stream"),
    storageFormat: String(row.storage_format ?? "raw"),
    storedChecksumSha256: String(row.stored_checksum_sha256 ?? row.checksum_sha256),
    storedByteSize: Number(row.stored_byte_size ?? row.byte_size),
  };
}

async function queryBatch(sql, phase, cursor, limit) {
  if (phase === "inventory")
    return sql`SELECT checksum_sha256, byte_size, state, storage_format,
      stored_checksum_sha256, stored_byte_size, original_media_type, updated_at
      FROM content_asset_blobs WHERE owner_key='local' AND checksum_sha256 > ${cursor}
      ORDER BY checksum_sha256 LIMIT ${limit}`;
  return sql`SELECT b.checksum_sha256, b.byte_size, b.state, b.storage_format,
      b.stored_checksum_sha256, b.stored_byte_size, b.original_media_type,
      b.updated_at, max(a.detected_media_type) AS detected_media_type
      FROM content_asset_blobs b
      LEFT JOIN content_item_attachments a ON a.owner_key=b.owner_key
        AND a.checksum_sha256=b.checksum_sha256
      WHERE b.owner_key='local' AND b.checksum_sha256 > ${cursor}
      GROUP BY b.checksum_sha256, b.byte_size, b.state, b.storage_format,
        b.stored_checksum_sha256, b.stored_byte_size, b.original_media_type, b.updated_at
      ORDER BY b.checksum_sha256 LIMIT ${limit}`;
}

function validateBackupManifest(value) {
  if (!value || !Array.isArray(value.attachments))
    fail("backup manifest must contain attachment records");
  const checksums = value.attachments
    .map((entry) => entry && entry.sha256)
    .filter((value) => typeof value === "string");
  return new Set(checksums);
}

async function main(options) {
  if (!process.env.DATABASE_URL) fail("DATABASE_URL is required");
  const root = assetRoot();
  if (!root) fail("MOMENTUM_ASSET_ROOT is required");
  const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false });
  const state = await loadState(options.statePath);
  state.phases ??= {};
  state.phases[options.phase] ??= { cursor: "", counts: {} };
  const phaseState = state.phases[options.phase];
  state.startedAt ??= new Date().toISOString();
  let backupChecksums;
  if (options.phase === "reclaim") {
    if (!options.backupManifest || !options.backupReceipt)
      fail("reclaim requires --backup-manifest and --backup-receipt");
    const manifestPath = resolve(options.backupManifest);
    const manifestBytes = await readFile(manifestPath);
    const backup = JSON.parse(manifestBytes.toString("utf8"));
    backupChecksums = validateBackupManifest(backup);
    const [receipt] = await sql`SELECT verified, restored_at, checksum_sha256
      FROM verified_backup_receipts WHERE id=${options.backupReceipt}`;
    if (!receipt || receipt.verified !== true || !receipt.restored_at)
      fail("backup receipt must be verified and restore-drilled before reclaim");
    const manifestHash = createHash("sha256").update(manifestBytes).digest("hex");
    if (String(receipt.checksum_sha256) !== manifestHash)
      fail("backup manifest does not match the verified receipt");
    backupChecksums = { checksums: backupChecksums, directory: resolve(manifestPath, "..") };
  }
  const rollbackWindowMs = Number(process.env.MOMENTUM_IMAGE_ROLLBACK_WINDOW_MS ?? 24 * 60 * 60 * 1000);
  if (!Number.isSafeInteger(rollbackWindowMs) || rollbackWindowMs < 0 || rollbackWindowMs > 30 * 24 * 60 * 60 * 1000)
    fail("MOMENTUM_IMAGE_ROLLBACK_WINDOW_MS must be between 0 and 30 days");
  try {
    const rows = await queryBatch(sql, options.phase, phaseState.cursor ?? "", options.batchSize);
    if (!rows.length) {
      phaseState.complete = true;
      phaseState.completedAt = new Date().toISOString();
      await saveState(options.statePath, state);
      return { phase: options.phase, complete: true, counts: phaseState.counts ?? {} };
    }
    for (const row of rows) {
      const checksum = String(row.checksum_sha256);
      phaseState.cursor = checksum;
      if (options.phase === "inventory") {
        state.inventory ??= {};
        state.inventory[checksum] = {
          byteSize: Number(row.byte_size),
          state: String(row.state),
          storageFormat: String(row.storage_format ?? "raw"),
          storedByteSize: Number(row.stored_byte_size ?? row.byte_size),
          updatedAt: row.updated_at,
        };
        increment(phaseState, "inventoried");
        continue;
      }
      const mediaType = row.detected_media_type ?? row.original_media_type;
      const current = representation(row, mediaType);
      if (options.phase === "backfill") {
        if (current.storageFormat !== "raw" || row.state !== "published") {
          increment(phaseState, "skipped");
          continue;
        }
        const rawPath = blobPath(checksum, root);
        const bytes = await readFile(rawPath);
        const published = options.dryRun
          ? await estimateManagedImage(bytes, {
              originalChecksumSha256: checksum,
              originalMediaType: mediaType,
            })
          : await publishManagedImage(bytes, {
              originalChecksumSha256: checksum,
              originalMediaType: mediaType,
            });
        if (!options.dryRun)
          await sql`UPDATE content_asset_blobs SET storage_format=${published.storageFormat},
            stored_checksum_sha256=${published.storedChecksumSha256}, stored_byte_size=${published.storedByteSize},
            original_media_type=${published.originalMediaType}, updated_at=now()
            WHERE owner_key='local' AND checksum_sha256=${checksum} AND storage_format='raw'`;
        phaseState.projectedBytes = (phaseState.projectedBytes ?? 0) + published.storedByteSize;
        increment(
          phaseState,
          options.dryRun
            ? "projected"
            : published.storageFormat === "raw"
              ? "unchanged"
              : "backfilled",
        );
      } else if (options.phase === "verify") {
        if (row.state !== "published") {
          increment(phaseState, "skipped");
          continue;
        }
        await verifyManagedImage(current);
        increment(phaseState, "verified");
      } else if (options.phase === "reclaim") {
        if (current.storageFormat === "raw" || row.state !== "published") {
          increment(phaseState, "skipped");
          continue;
        }
        if (row.updated_at && Date.now() - Date.parse(String(row.updated_at)) < rollbackWindowMs) {
          increment(phaseState, "rollbackWindow");
          continue;
        }
        if (!backupChecksums.checksums.has(checksum)) fail(`backup does not cover ${checksum}`);
        const backupPath = resolve(backupChecksums.directory, "attachments", checksum);
        const backupEntry = await lstat(backupPath).catch((error) => (error?.code === "ENOENT" ? null : Promise.reject(error)));
        if (!backupEntry || !backupEntry.isFile()) fail(`verified backup bytes are missing for ${checksum}`);
        const backupBytes = await readFile(backupPath);
        if (backupBytes.byteLength !== Number(row.byte_size) || createHash("sha256").update(backupBytes).digest("hex") !== checksum)
          fail(`verified backup bytes do not match ${checksum}`);
        await verifyManagedImage(current);
        const rawPath = blobPath(checksum, root);
        const entry = await lstat(rawPath).catch((error) => (error?.code === "ENOENT" ? null : Promise.reject(error)));
        if (!entry) {
          increment(phaseState, "alreadyReclaimed");
          continue;
        }
        if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1)
          fail(`raw asset is not a private regular file: ${checksum}`);
        phaseState.releasedBytes = (phaseState.releasedBytes ?? 0) + entry.size;
        if (!options.dryRun) {
          const rollbackPath = resolve(root, ".rollback", checksum.slice(0, 2), checksum);
          await mkdir(resolve(root, ".rollback", checksum.slice(0, 2)), { recursive: true, mode: 0o700 });
          await rename(rawPath, rollbackPath);
        }
        // The original is archived on the same volume for rollback, so no
        // physical bytes are freed by this phase. Report this explicitly;
        // a later, separately attested rollback purge can reclaim space.
        phaseState.freedBytes = phaseState.freedBytes ?? 0;
        increment(phaseState, options.dryRun ? "wouldReclaim" : "reclaimed");
      }
    }
    await saveState(options.statePath, state);
    return { phase: options.phase, complete: false, cursor: phaseState.cursor, counts: phaseState.counts ?? {} };
  } finally {
    await sql.end({ timeout: 5 });
  }
}

try {
  const result = await main(args(process.argv.slice(2)));
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(JSON.stringify({ error: error?.message ?? "image maintenance failed" }));
  process.exitCode = 1;
}
