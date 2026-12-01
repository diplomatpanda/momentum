import {
  readFile,
  writeFile,
  rm,
  lstat,
  mkdir,
  rename,
  utimes,
  readdir,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, isAbsolute, parse, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const { assetRoot, blobPath } =
  await import("../worker-dist/lib/asset-storage.js");
const { verifyManagedImage, estimateManagedImage } =
  await import("../worker-dist/lib/image-storage.js");
const { publishManagedImage } =
  await import("../worker-dist/lib/image-storage.js");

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
    if (
      ![
        "--phase",
        "--state",
        "--batch-size",
        "--backup-manifest",
        "--backup-receipt",
        "--dry-run",
      ].includes(key)
    )
      fail(`unsupported option: ${key}`);
    if (key === "--dry-run") values.set(key, true);
    else {
      const value = argv[++i];
      if (!value || value.startsWith("--")) fail(`${key} requires a value`);
      values.set(key, value);
    }
  }
  const phase = values.get("--phase");
  if (!["inventory", "backfill", "verify", "reclaim", "purge"].includes(phase))
    fail("--phase must be inventory, backfill, verify, reclaim or purge");
  const batchSize = Number(values.get("--batch-size") ?? DEFAULT_BATCH);
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 100)
    fail("--batch-size must be between 1 and 100");
  return {
    phase,
    statePath: resolve(
      values.get("--state") ?? "image-storage-maintenance.json",
    ),
    batchSize,
    backupManifest: values.get("--backup-manifest"),
    backupReceipt: values.get("--backup-receipt"),
    dryRun: Boolean(values.get("--dry-run")),
  };
}

async function loadState(file) {
  await assertNoSymlinkAncestors(file);
  try {
    const bytes = await readFile(file);
    if (bytes.byteLength > MAX_STATE_BYTES)
      fail("maintenance state exceeds the size limit");
    let value;
    try {
      value = JSON.parse(bytes.toString("utf8"));
    } catch {
      fail("maintenance state is corrupted");
    }
    if (!value || typeof value !== "object" || Array.isArray(value))
      fail("maintenance state is invalid");
    if (
      value.version !== 1 ||
      !value.phases ||
      typeof value.phases !== "object"
    )
      fail("maintenance state has an unsupported version");
    for (const phase of Object.values(value.phases)) {
      if (!phase || typeof phase !== "object" || Array.isArray(phase))
        fail("maintenance phase checkpoint is invalid");
      if (phase.cursor !== undefined && typeof phase.cursor !== "string")
        fail("maintenance phase cursor is invalid");
    }
    return value;
  } catch (error) {
    if (error?.code === "ENOENT")
      return { version: 1, phases: {}, inventory: {} };
    throw error;
  }
}

async function saveState(file, state) {
  const bytes = Buffer.from(`${JSON.stringify(state, null, 2)}\n`);
  if (bytes.byteLength > MAX_STATE_BYTES)
    fail("maintenance state exceeds the size limit");
  await assertNoSymlinkAncestors(file);
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.${Date.now()}.partial`;
  try {
    await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

const SHA256 = /^[a-f0-9]{64}$/;

function isWithin(root, target) {
  const child = relative(resolve(root), resolve(target));
  return (
    child === "" ||
    (child !== ".." &&
      !child.startsWith(`..${requirePathSep()}`) &&
      !isAbsolute(child))
  );
}

function requirePathSep() {
  return process.platform === "win32" ? "\\" : "/";
}

async function assertNoSymlinkAncestors(target) {
  const absolute = resolve(target);
  const root = parse(absolute).root;
  const segments = absolute
    .slice(root.length)
    .split(/[\\/]+/)
    .filter(Boolean);
  let current = root;
  for (const segment of segments) {
    current = resolve(current, segment);
    try {
      if ((await lstat(current)).isSymbolicLink())
        fail("managed path contains a symbolic link");
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
}

async function assertRegularPrivateFile(file, label) {
  await assertNoSymlinkAncestors(file);
  const entry = await lstat(file).catch((error) => {
    if (error?.code === "ENOENT") return null;
    throw error;
  });
  if (!entry) return null;
  if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1)
    fail(`${label} is not a private regular file`);
  return entry;
}

function increment(state, key, amount = 1) {
  state.counts ??= {};
  state.counts[key] = (state.counts[key] ?? 0) + amount;
}

function representation(row, mediaType) {
  return {
    originalChecksumSha256: String(row.checksum_sha256),
    originalByteSize: Number(row.byte_size),
    originalMediaType: String(
      row.original_media_type ?? mediaType ?? "application/octet-stream",
    ),
    storageFormat: String(row.storage_format ?? "raw"),
    storedChecksumSha256: String(
      row.stored_checksum_sha256 ?? row.checksum_sha256,
    ),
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

async function queryRow(sql, checksum) {
  const [row] = await sql`SELECT b.checksum_sha256, b.byte_size, b.state,
      b.storage_format, b.stored_checksum_sha256, b.stored_byte_size,
      b.original_media_type, b.updated_at,
      max(a.detected_media_type) AS detected_media_type
      FROM content_asset_blobs b
      LEFT JOIN content_item_attachments a ON a.owner_key=b.owner_key
        AND a.checksum_sha256=b.checksum_sha256
      WHERE b.owner_key='local' AND b.checksum_sha256=${checksum}
      GROUP BY b.checksum_sha256, b.byte_size, b.state, b.storage_format,
        b.stored_checksum_sha256, b.stored_byte_size, b.original_media_type, b.updated_at`;
  return row ?? null;
}

function validateBackupManifest(value) {
  if (!value || !Array.isArray(value.attachments))
    fail("backup manifest must contain attachment records");
  const attachments = new Map();
  for (const entry of value.attachments) {
    const checksum = entry?.sha256;
    if (typeof checksum !== "string" || !SHA256.test(checksum))
      fail("backup manifest contains an invalid attachment checksum");
    const path = entry.path ?? `attachments/${checksum}`;
    if (path !== `attachments/${checksum}` || attachments.has(checksum))
      fail("backup manifest attachment paths are not canonical");
    attachments.set(checksum, path);
  }
  return attachments;
}

async function readBackupEvidence(options, root, sql) {
  if (!options.backupManifest || !options.backupReceipt)
    fail("reclaim and purge require --backup-manifest and --backup-receipt");
  const manifestPath = resolve(options.backupManifest);
  const manifestEntry = await assertRegularPrivateFile(
    manifestPath,
    "backup manifest",
  );
  if (!manifestEntry) fail("verified backup manifest is missing");
  if (manifestEntry.size > 1024 * 1024)
    fail("verified backup manifest exceeds the size limit");
  const backupDirectory = dirname(manifestPath);
  if (isWithin(root, backupDirectory) || isWithin(backupDirectory, root))
    fail("verified backup must be outside the managed asset root");
  const manifestBytes = await readFile(manifestPath);
  let backup;
  try {
    backup = JSON.parse(manifestBytes.toString("utf8"));
  } catch {
    fail("verified backup manifest is corrupted");
  }
  const attachments = validateBackupManifest(backup);
  const [receipt] = await sql`SELECT verified, restored_at, checksum_sha256
    FROM verified_backup_receipts WHERE owner_key='local' AND id=${options.backupReceipt}`;
  if (!receipt || receipt.verified !== true || !receipt.restored_at)
    fail("backup receipt must be verified and restore-drilled before reclaim");
  const manifestHash = createHash("sha256").update(manifestBytes).digest("hex");
  if (String(receipt.checksum_sha256).toLowerCase() !== manifestHash)
    fail("backup manifest does not match the verified receipt");
  return { attachments, directory: backupDirectory };
}

async function verifyBackupBytes(evidence, checksum, row) {
  const relativePath = evidence.attachments.get(checksum);
  if (!relativePath) fail(`backup does not cover ${checksum}`);
  const backupPath = resolve(evidence.directory, relativePath);
  if (!isWithin(evidence.directory, backupPath))
    fail("verified backup path escapes its bundle");
  const entry = await assertRegularPrivateFile(
    backupPath,
    "verified backup bytes",
  );
  if (!entry) fail(`verified backup bytes are missing for ${checksum}`);
  const backupBytes = await readFile(backupPath);
  if (
    backupBytes.byteLength !== Number(row.byte_size) ||
    createHash("sha256").update(backupBytes).digest("hex") !== checksum
  )
    fail(`verified backup bytes do not match ${checksum}`);
}

function rollbackPath(root, checksum) {
  if (!SHA256.test(checksum)) fail("invalid rollback checksum");
  const path = resolve(root, ".rollback", checksum.slice(0, 2), checksum);
  if (!isWithin(resolve(root, ".rollback"), path))
    fail("rollback path escapes managed storage");
  return path;
}

async function listRollbackFiles(root) {
  const rollbackRoot = resolve(root, ".rollback");
  const rootEntry = await lstat(rollbackRoot).catch((error) => {
    if (error?.code === "ENOENT") return null;
    throw error;
  });
  if (!rootEntry) return [];
  if (!rootEntry.isDirectory() || rootEntry.isSymbolicLink())
    fail("rollback root is not a private directory");
  const result = [];
  for (const shard of await readdir(rollbackRoot, { withFileTypes: true })) {
    if (
      !shard.isDirectory() ||
      shard.isSymbolicLink() ||
      !/^[a-f0-9]{2}$/.test(shard.name)
    )
      fail("rollback directory contains an unsafe entry");
    const directory = resolve(rollbackRoot, shard.name);
    for (const file of await readdir(directory, { withFileTypes: true })) {
      if (!file.isFile() || file.isSymbolicLink() || !SHA256.test(file.name))
        fail("rollback directory contains an unsafe file");
      const path = rollbackPath(root, file.name);
      const entry = await assertRegularPrivateFile(path, "rollback bytes");
      result.push({ checksum: file.name, path, entry });
    }
  }
  return result;
}

async function purgeRollbackFiles({
  sql,
  root,
  evidence,
  rollbackWindowMs,
  phaseState,
  state,
  statePath,
  dryRun,
}) {
  for (const rollback of await listRollbackFiles(root)) {
    const age = Date.now() - rollback.entry.mtimeMs;
    if (!Number.isFinite(age) || age < rollbackWindowMs) {
      increment(phaseState, "rollbackWindow");
      continue;
    }
    const row = await queryRow(sql, rollback.checksum);
    if (
      !row ||
      row.state !== "published" ||
      String(row.storage_format ?? "raw") === "raw"
    ) {
      increment(phaseState, "skipped");
      continue;
    }
    const mediaType = row.detected_media_type ?? row.original_media_type;
    const current = representation(row, mediaType);
    await verifyBackupBytes(evidence, rollback.checksum, row);
    await verifyManagedImage(current);
    const rollbackBytes = await readFile(rollback.path);
    if (
      rollbackBytes.byteLength !== Number(row.byte_size) ||
      createHash("sha256").update(rollbackBytes).digest("hex") !==
        rollback.checksum
    )
      fail(`rollback bytes do not match ${rollback.checksum}`);
    if (!dryRun) {
      const before = await assertRegularPrivateFile(
        rollback.path,
        "rollback bytes",
      );
      if (
        !before ||
        before.ino !== rollback.entry.ino ||
        before.size !== rollback.entry.size
      )
        fail(`rollback bytes changed during purge: ${rollback.checksum}`);
      await rm(rollback.path);
      delete state.rollback?.[rollback.checksum];
    }
    if (!dryRun) {
      phaseState.releasedBytes =
        (phaseState.releasedBytes ?? 0) + rollback.entry.size;
      phaseState.freedBytes =
        (phaseState.freedBytes ?? 0) + rollback.entry.size;
    }
    increment(phaseState, dryRun ? "wouldPurge" : "purged");
    await saveState(statePath, state);
  }
}

async function main(options) {
  if (!process.env.DATABASE_URL) fail("DATABASE_URL is required");
  const root = assetRoot();
  if (!root) fail("MOMENTUM_ASSET_ROOT is required");
  await assertNoSymlinkAncestors(root);
  const rootEntry = await lstat(root).catch((error) => {
    if (error?.code === "ENOENT") return null;
    throw error;
  });
  if (!rootEntry || !rootEntry.isDirectory() || rootEntry.isSymbolicLink())
    fail("MOMENTUM_ASSET_ROOT must be a private directory");
  const rollbackWindowMs = Number(
    process.env.MOMENTUM_IMAGE_ROLLBACK_WINDOW_MS ?? 24 * 60 * 60 * 1000,
  );
  if (
    !Number.isSafeInteger(rollbackWindowMs) ||
    rollbackWindowMs < 0 ||
    rollbackWindowMs > 30 * 24 * 60 * 60 * 1000
  )
    fail("MOMENTUM_IMAGE_ROLLBACK_WINDOW_MS must be between 0 and 30 days");
  const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false });
  try {
    const state = await loadState(options.statePath);
    state.phases ??= {};
    const phaseKey = options.dryRun
      ? options.phase + ":dry-run"
      : options.phase;
    state.phases[phaseKey] ??= { cursor: "", counts: {} };
    const phaseState = state.phases[phaseKey];
    state.rollback ??= {};
    state.startedAt ??= new Date().toISOString();
    const evidence =
      options.phase === "reclaim" || options.phase === "purge"
        ? await readBackupEvidence(options, root, sql)
        : null;
    if (options.phase === "purge") {
      await purgeRollbackFiles({
        sql,
        root,
        evidence,
        rollbackWindowMs,
        phaseState,
        state,
        statePath: options.statePath,
        dryRun: options.dryRun,
      });
      phaseState.complete = true;
      phaseState.completedAt = new Date().toISOString();
      await saveState(options.statePath, state);
      return {
        phase: options.phase,
        complete: true,
        counts: phaseState.counts ?? {},
        releasedBytes: phaseState.releasedBytes ?? 0,
        freedBytes: phaseState.freedBytes ?? 0,
      };
    }
    if (options.phase === "reclaim")
      await purgeRollbackFiles({
        sql,
        root,
        evidence,
        rollbackWindowMs,
        phaseState,
        state,
        statePath: options.statePath,
        dryRun: options.dryRun,
      });
    const rows = await queryBatch(
      sql,
      options.phase,
      phaseState.cursor ?? "",
      options.batchSize,
    );
    if (!rows.length) {
      phaseState.complete = true;
      phaseState.completedAt = new Date().toISOString();
      await saveState(options.statePath, state);
      return {
        phase: options.phase,
        complete: true,
        counts: phaseState.counts ?? {},
        releasedBytes: phaseState.releasedBytes ?? 0,
        freedBytes: phaseState.freedBytes ?? 0,
      };
    }
    for (const row of rows) {
      const checksum = String(row.checksum_sha256);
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
      } else {
        const mediaType = row.detected_media_type ?? row.original_media_type;
        const current = representation(row, mediaType);
        if (options.phase === "backfill") {
          if (current.storageFormat !== "raw" || row.state !== "published") {
            increment(phaseState, "skipped");
          } else {
            const rawPath = blobPath(checksum, root);
            await assertRegularPrivateFile(rawPath, "raw asset");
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
            phaseState.projectedBytes =
              (phaseState.projectedBytes ?? 0) + published.storedByteSize;
            increment(
              phaseState,
              options.dryRun
                ? "projected"
                : published.storageFormat === "raw"
                  ? "unchanged"
                  : "backfilled",
            );
          }
        } else if (options.phase === "verify") {
          if (row.state !== "published") {
            increment(phaseState, "skipped");
          } else {
            await verifyManagedImage(current);
            increment(phaseState, "verified");
          }
        } else if (options.phase === "reclaim") {
          if (current.storageFormat === "raw" || row.state !== "published") {
            increment(phaseState, "skipped");
          } else {
            const updatedAt = row.updated_at
              ? Date.parse(String(row.updated_at))
              : NaN;
            if (row.updated_at && !Number.isFinite(updatedAt))
              fail(`asset ledger has an invalid updated_at: ${checksum}`);
            if (
              Number.isFinite(updatedAt) &&
              Date.now() - updatedAt < rollbackWindowMs
            ) {
              increment(phaseState, "rollbackWindow");
            } else {
              await verifyBackupBytes(evidence, checksum, row);
              await verifyManagedImage(current);
              const rawPath = blobPath(checksum, root);
              const entry = await assertRegularPrivateFile(
                rawPath,
                "raw asset",
              );
              if (!entry) {
                const pending = await assertRegularPrivateFile(
                  rollbackPath(root, checksum),
                  "rollback bytes",
                );
                increment(phaseState, pending ? "staged" : "alreadyReclaimed");
              } else if (!options.dryRun) {
                const destination = rollbackPath(root, checksum);
                await mkdir(dirname(destination), {
                  recursive: true,
                  mode: 0o700,
                });
                const existing = await assertRegularPrivateFile(
                  destination,
                  "rollback bytes",
                );
                if (existing)
                  fail(`rollback destination already exists: ${checksum}`);
                await rename(rawPath, destination);
                const now = new Date();
                await utimes(destination, now, now);
                state.rollback[checksum] = {
                  movedAt: now.toISOString(),
                  byteSize: entry.size,
                };
                increment(phaseState, "staged");
              } else {
                increment(phaseState, "wouldStage");
              }
            }
          }
        }
      }
      phaseState.cursor = checksum;
      await saveState(options.statePath, state);
    }
    await saveState(options.statePath, state);
    return {
      phase: options.phase,
      complete: false,
      cursor: phaseState.cursor,
      counts: phaseState.counts ?? {},
      releasedBytes: phaseState.releasedBytes ?? 0,
      freedBytes: phaseState.freedBytes ?? 0,
    };
  } finally {
    await sql.end({ timeout: 5 });
  }
}

export { args, main };

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const result = await main(args(process.argv.slice(2)));
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(
      JSON.stringify({ error: error?.message ?? "image maintenance failed" }),
    );
    process.exitCode = 1;
  }
}
