import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  lstat,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import postgres from "postgres";

export const NATIVE_SOURCE_MIGRATION_FORMAT =
  "momentum-native-source-migration-v1";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const checksum = (value) => sha256(Buffer.from(JSON.stringify(value), "utf8"));
const planIdentity = (plan) => {
  const identity = { ...plan };
  delete identity.planChecksum;
  return checksum(identity);
};

const publishLocks = new Map();

function missing(error) {
  return error?.code === "ENOENT";
}

function isLink(stats) {
  // Windows junctions are reported as symbolic links by Node's lstat on
  // supported Node versions.  The real-path check below is retained as a
  // second fence for reparse points and junctions that report differently.
  return stats.isSymbolicLink();
}

function pathInside(root, candidate) {
  const rootValue = path.resolve(root);
  const candidateValue = path.resolve(candidate);
  return (
    candidateValue === rootValue ||
    candidateValue.startsWith(rootValue + path.sep)
  );
}

function deterministicUuid(...parts) {
  const bytes = createHash("sha256").update(parts.join("\0"), "utf8").digest();
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function nativeReviewNoteId(sourcePath, sourceChecksum) {
  return deterministicUuid(
    "momentum-native-review-note-v1",
    sourcePath,
    sourceChecksum,
  );
}

function nativeReviewRequestId(noteId) {
  return deterministicUuid("momentum-native-review-request-v1", noteId);
}

function nativeReviewTitle(sourcePath, sourceName) {
  const name = String(sourceName ?? "").trim();
  if (name) return path.posix.parse(path.posix.basename(name)).name;
  return path.posix.parse(path.posix.basename(String(sourcePath))).name;
}

async function safeDirectory(value, label) {
  const resolved = path.resolve(String(value));
  const root = path.parse(resolved).root;
  let current = root;
  const parts = path.relative(root, resolved).split(path.sep).filter(Boolean);
  for (const part of parts) {
    current = path.join(current, part);
    const stats = await lstat(current);
    if (isLink(stats)) throw new Error(`${label} contains a link: ${current}`);
    if (!stats.isDirectory())
      throw new Error(`${label} is not a directory: ${current}`);
  }
  const stats = await lstat(resolved);
  if (isLink(stats)) throw new Error(`${label} is a link: ${resolved}`);
  if (!stats.isDirectory()) throw new Error(`${label} is not a directory.`);
  return resolved;
}

async function safeOutputTarget(value, allowMissing = false) {
  const resolved = path.resolve(String(value));
  await safeDirectory(path.dirname(resolved), "Output parent");
  try {
    const stats = await lstat(resolved);
    if (isLink(stats)) throw new Error(`Output is a link: ${resolved}`);
    if (!stats.isDirectory()) throw new Error(`Output is not a directory.`);
    return { path: resolved, exists: true };
  } catch (error) {
    if (!allowMissing || !missing(error)) throw error;
    return { path: resolved, exists: false };
  }
}

async function safeSourceFile(root, value) {
  const sourceRoot = await safeDirectory(root, "Source root");
  const rel = relativePath(value);
  const filename = path.resolve(sourceRoot, ...rel.split("/"));
  if (!pathInside(sourceRoot, filename))
    throw new Error(`Source escapes root: ${rel}`);
  let current = sourceRoot;
  for (const part of rel.split("/")) {
    current = path.join(current, part);
    const stats = await lstat(current);
    if (isLink(stats)) throw new Error(`Source path contains a link: ${rel}`);
    if (current === filename && !stats.isFile())
      throw new Error(`Source is not a regular file: ${rel}`);
    if (current !== filename && !stats.isDirectory())
      throw new Error(`Source path is not a directory: ${rel}`);
    if (current === filename && stats.nlink > 1)
      throw new Error(`Source is hardlinked and cannot be verified: ${rel}`);
  }
  const resolved = await realpath(filename);
  if (!pathInside(await realpath(sourceRoot), resolved))
    throw new Error(`Source escapes root through a reparse point: ${rel}`);
  return { filename, rel };
}

function sameFile(before, after) {
  return (
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.size === after.size &&
    before.mtimeMs === after.mtimeMs &&
    before.nlink === after.nlink
  );
}

async function readVerifiedSource(root, entry) {
  const { filename, rel } = await safeSourceFile(root, entry.path);
  const before = await lstat(filename);
  const bytes = await readFile(filename);
  const after = await lstat(filename);
  if (isLink(after) || !sameFile(before, after))
    throw new Error(`Source changed while it was being read: ${rel}`);
  const expected = validateChecksum(
    entry.sha256 ?? entry.checksum,
    `Checksum for ${rel}`,
  );
  const actual = sha256(bytes);
  if (actual !== expected) throw new Error(`Checksum mismatch for ${rel}.`);
  return { bytes, path: rel, sha256: actual, size: bytes.byteLength };
}

function relativePath(value) {
  const raw = String(value ?? "");
  if (/^(?:[A-Za-z]:[\\/]|[\\/]{1,2})/.test(raw))
    throw new Error(`Absolute source path is not allowed: ${value}`);
  const normalized = raw.replaceAll("\\", "/");
  if (
    !normalized ||
    normalized
      .split("/")
      .some(
        (part) =>
          !part || part === "." || part === ".." || /^[A-Za-z]:$/.test(part),
      )
  )
    throw new Error(`Unsafe source path: ${value}`);
  return normalized;
}

function validateChecksum(value, label) {
  if (!/^[a-f0-9]{64}$/i.test(String(value ?? "")))
    throw new Error(`${label} must be a SHA-256 checksum.`);
  return String(value).toLowerCase();
}

async function fileEvidence(root, entry) {
  const evidence = await readVerifiedSource(root, entry);
  return {
    path: evidence.path,
    sha256: evidence.sha256,
    size: evidence.size,
  };
}

function normalizeEntry(entry, referenced) {
  const pathValue = relativePath(entry.path);
  const sha = validateChecksum(
    entry.sha256 ?? entry.checksum,
    `Checksum for ${pathValue}`,
  );
  return {
    path: pathValue,
    sha256: sha,
    referenced: Boolean(referenced),
    contentItemId: entry.contentItemId ?? entry.libraryId ?? null,
    occurrenceLocator: entry.occurrenceLocator ?? null,
    originalReference: entry.originalReference ?? null,
    evidenceKind: entry.evidenceKind ?? (referenced ? "source" : "unresolved"),
    sourceKey: entry.sourceKey ?? null,
    sourceVersion: Number.isSafeInteger(entry.sourceVersion)
      ? entry.sourceVersion
      : 1,
    createNativeRecord: entry.createNativeRecord === true,
    nativeTitle: entry.nativeTitle ?? null,
    sourceMediaType: entry.sourceMediaType ?? null,
    detectedMediaType: entry.detectedMediaType ?? null,
    position: Number.isSafeInteger(entry.position) ? entry.position : null,
    caption: entry.caption ?? null,
  };
}

/**
 * Build a deterministic plan from an acquisition index. `referencedPaths` is
 * deliberately explicit: only owner-reviewed evidence is copied to native
 * storage. Every other acquired file is recovery-only.
 */
export async function buildNativeSourceMigrationPlan({
  snapshot,
  files,
  referencedPaths = [],
}) {
  if (!snapshot || !Array.isArray(files) || !Array.isArray(referencedPaths))
    throw new Error("Provide a source snapshot and its indexed files.");
  const references = new Map();
  for (const reference of referencedPaths) {
    const value = typeof reference === "string" ? {} : (reference ?? {});
    const pathValue = relativePath(
      typeof reference === "string" ? reference : value.path,
    );
    const prior = references.get(pathValue) ?? [];
    const identity = JSON.stringify([
      value.sha256 ?? value.checksum ?? null,
      value.contentItemId ?? value.libraryId ?? null,
      value.occurrenceLocator ?? null,
      value.sourceKey ?? null,
    ]);
    if (prior.some((entry) => entry.identity === identity))
      throw new Error(`Duplicate referenced occurrence: ${pathValue}`);
    prior.push({ identity, value: { ...value, path: pathValue } });
    references.set(pathValue, prior);
  }
  for (const occurrences of references.values()) {
    occurrences.sort((a, b) =>
      a.identity < b.identity ? -1 : a.identity > b.identity ? 1 : 0,
    );
  }
  const entries = [];
  const seen = new Set();
  for (const item of files) {
    const itemPath = relativePath(item.path);
    const referenceEntries = references.get(itemPath) ?? [];
    const reference = referenceEntries[0]?.value;
    const entry = normalizeEntry(
      { ...item, ...(reference ?? {}) },
      referenceEntries.length > 0,
    );
    if (seen.has(entry.path))
      throw new Error(`Duplicate source path: ${entry.path}`);
    seen.add(entry.path);
    const occurrences = referenceEntries.length
      ? referenceEntries.map(({ value }) =>
          normalizeEntry({ ...item, ...value }, true),
        )
      : [];
    for (const occurrence of occurrences)
      if (!UUID.test(String(occurrence.contentItemId ?? "")))
        throw new Error(
          `Referenced source ${entry.path} must name a valid native content item ID.`,
        );
    for (const occurrence of occurrences)
      if (occurrence.createNativeRecord) {
        const expectedId = nativeReviewNoteId(entry.path, occurrence.sha256);
        if (occurrence.contentItemId !== expectedId)
          throw new Error(
            `Native review identity for ${entry.path} is not deterministic.`,
          );
        occurrence.nativeRecord = {
          kind: "Note",
          id: expectedId,
          title: nativeReviewTitle(entry.path, occurrence.nativeTitle),
          bodySha256: occurrence.sha256,
        };
      }
    entries.push(await fileEvidence(snapshot, entry));
    const evidence = entries.at(-1);
    for (const occurrence of occurrences)
      if (occurrence.sha256 !== evidence.sha256)
        throw new Error(`Checksum mismatch for reviewed source ${entry.path}.`);
    Object.assign(evidence, entry, {
      ...(occurrences.length ? { references: occurrences } : {}),
      ...(occurrences.some((occurrence) => occurrence.createNativeRecord)
        ? {
            nativeRecord: occurrences.find(
              (occurrence) => occurrence.createNativeRecord,
            ).nativeRecord,
          }
        : {}),
    });
  }
  for (const pathValue of references.keys())
    if (!seen.has(pathValue))
      throw new Error(
        `Referenced source path is missing from the index: ${pathValue}`,
      );
  entries.sort((a, b) => a.path.localeCompare(b.path, "en-US"));
  const nativeEntries = entries.filter((entry) => entry.referenced);
  const recoveryEntries = entries.filter((entry) => !entry.referenced);
  const plan = {
    format: NATIVE_SOURCE_MIGRATION_FORMAT,
    version: 1,
    source: {
      root: "private-snapshot",
      fingerprint: checksum(entries.map(({ path: p, sha256: s }) => [p, s])),
    },
    referenced: nativeEntries,
    recovery: recoveryEntries,
    counts: {
      referenced: nativeEntries.length,
      recovery: recoveryEntries.length,
      bytes: entries.reduce((sum, entry) => sum + entry.size, 0),
    },
  };
  return { ...plan, planChecksum: checksum(plan) };
}

/** Derive the reviewed source paths already in native ledgers. */
export async function deriveReviewedReferencedPaths(sql) {
  if (!sql)
    throw new Error(
      "A database client is required to derive reviewed references.",
    );
  const rows = await sql`
    SELECT e.source_path AS path, e.source_checksum AS sha256,
           e.destination_id::text AS content_item_id,
           NULL::text AS occurrence_locator, e.entry_kind,
           CASE WHEN e.entry_kind IN ('attachment') THEN 'attachment' ELSE 'source' END AS evidence_kind,
           NULL::text AS original_reference, NULL::text AS source_key,
           FALSE AS create_native_record, NULL::text AS native_title,
           1 AS source_version
    FROM hq_migration_entries e
    JOIN hq_migration_batches b ON b.id=e.batch_id AND b.owner_key='local'
    WHERE b.state='applied' AND e.status IN ('committed','unchanged')
      AND e.entry_kind IN ('note','link','review')
      AND e.destination_id IS NOT NULL
    UNION ALL
    SELECT l.source_path AS path, l.source_checksum AS sha256,
           CASE WHEN l.destination_kind='content-item-attachment'
             THEN a.content_item_id::text ELSE l.destination_id::text END AS content_item_id,
           l.occurrence_locator, l.entry_kind,
           CASE WHEN l.entry_kind='attachment' OR l.destination_kind='content-item-attachment'
             THEN 'attachment' ELSE 'source' END AS evidence_kind,
           a.original_reference, NULL::text AS source_key,
           FALSE AS create_native_record, NULL::text AS native_title,
           COALESCE(l.observed_version, 1) AS source_version
    FROM import_ledger_entries l
    JOIN import_batches b ON b.id=l.batch_id AND b.owner_key='local'
    JOIN import_scope_acceptances accepted ON accepted.batch_id=b.id
    LEFT JOIN content_item_attachments a ON a.owner_key='local' AND a.id=l.destination_id
    WHERE b.state='applied' AND l.status IN ('committed','unchanged')
      AND (l.destination_kind IN ('note','content-item-attachment') OR l.entry_kind IN ('note','attachment'))
      AND (l.destination_id IS NOT NULL OR l.destination_kind='content-item-attachment')
    UNION ALL
    SELECT s.source_path AS path, s.source_checksum AS sha256,
           r.canonical_source_item_id::text AS content_item_id,
           r.occurrence_key AS occurrence_locator, 'source' AS entry_kind,
           'source' AS evidence_kind, NULL::text AS original_reference,
           s.source_id AS source_key, FALSE AS create_native_record,
           s.source_name AS native_title, s.source_version
    FROM movement_review_sources s
    JOIN movement_review_items r
      ON r.owner_key=s.owner_key AND r.source_id=s.source_id
      AND r.source_checksum=s.source_checksum AND r.source_version=s.source_version
    JOIN content_items c
      ON c.owner_key=r.owner_key AND c.id=r.canonical_source_item_id
      AND c.kind <> 'Review'
    WHERE s.owner_key='local' AND r.canonical_source_item_id IS NOT NULL
    UNION ALL
    SELECT s.source_path AS path, s.source_checksum AS sha256,
           NULL::text AS content_item_id,
           r.occurrence_key AS occurrence_locator, 'source' AS entry_kind,
           'source' AS evidence_kind, NULL::text AS original_reference,
           s.source_id AS source_key, TRUE AS create_native_record,
           s.source_name AS native_title, s.source_version
    FROM movement_review_sources s
    JOIN movement_review_items r
      ON r.owner_key=s.owner_key AND r.source_id=s.source_id
      AND r.source_checksum=s.source_checksum AND r.source_version=s.source_version
    WHERE s.owner_key='local' AND r.canonical_source_item_id IS NULL
    UNION ALL
    SELECT s.source_path AS path, s.source_checksum AS sha256,
           s.native_source_item_id::text AS content_item_id,
           NULL::text AS occurrence_locator, 'source' AS entry_kind,
           'source' AS evidence_kind, NULL::text AS original_reference,
           s.source_id AS source_key, FALSE AS create_native_record,
           s.source_name AS native_title, s.source_version
    FROM movement_review_sources s
    WHERE s.owner_key='local' AND s.native_source_item_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1
        FROM movement_review_items r
        WHERE r.owner_key=s.owner_key AND r.source_id=s.source_id
          AND r.source_checksum=s.source_checksum
          AND r.source_version=s.source_version
      )
    ORDER BY path, content_item_id`;
  const references = new Map();
  for (const row of rows) {
    const pathValue = String(row.path);
    // Native review captures store their Library identity in the path column.
    if (
      pathValue === row.source_key &&
      pathValue.startsWith("library:") &&
      UUID.test(pathValue.slice("library:".length))
    )
      continue;
    const sourceChecksum = String(row.sha256).toLowerCase();
    const derivedId = nativeReviewNoteId(pathValue, sourceChecksum);
    const createNativeRecord =
      row.create_native_record === true ||
      (row.entry_kind === "source" && row.content_item_id === derivedId);
    const reference = {
      path: pathValue,
      sha256: sourceChecksum,
      contentItemId: row.content_item_id
        ? String(row.content_item_id)
        : createNativeRecord
          ? derivedId
          : null,
      occurrenceLocator: row.occurrence_locator
        ? String(row.occurrence_locator)
        : null,
      evidenceKind: String(row.evidence_kind),
      createNativeRecord,
      nativeTitle: row.native_title ? String(row.native_title) : null,
      sourceVersion: Number(row.source_version ?? 1),
      ...(row.original_reference
        ? { originalReference: String(row.original_reference) }
        : {}),
      ...(row.source_key ? { sourceKey: String(row.source_key) } : {}),
    };
    const identity = JSON.stringify([
      reference.sha256,
      reference.contentItemId,
      reference.occurrenceLocator,
      reference.sourceKey ?? null,
    ]);
    const prior = references.get(reference.path) ?? [];
    if (!prior.some((entry) => entry.identity === identity))
      prior.push({ identity, reference });
    references.set(reference.path, prior);
  }
  return [...references.values()].flatMap((entries) =>
    entries.map(({ reference }) => reference),
  );
}

async function copyEntries(root, entries, destination) {
  for (const entry of entries) {
    const verified = await readVerifiedSource(root, entry);
    const target = path.join(destination, ...verified.path.split("/"));
    await ensureDestinationParent(destination, verified.path);
    try {
      const stats = await lstat(target);
      if (isLink(stats) || !stats.isFile() || stats.nlink > 1)
        throw new Error(
          `Destination is not a safe regular file: ${entry.path}`,
        );
      const existing = await readFile(target);
      if (sha256(existing) === entry.sha256) continue;
      throw new Error(`Destination already differs for ${entry.path}.`);
    } catch (error) {
      if (!missing(error)) throw error;
    }
    await writeFile(target, verified.bytes, { flag: "wx", mode: 0o600 });
    const copied = await readFile(target);
    const targetStats = await lstat(target);
    if (isLink(targetStats) || !targetStats.isFile() || targetStats.nlink > 1)
      throw new Error(`Destination changed while writing ${entry.path}.`);
    if (sha256(copied) !== entry.sha256)
      throw new Error(`Copied checksum mismatch for ${entry.path}.`);
  }
}

async function ensureDestinationParent(destination, rel, create = true) {
  const rootPath = path.resolve(destination);
  if (create) {
    try {
      await mkdir(rootPath, { mode: 0o700 });
    } catch (error) {
      if (!error || error.code !== "EEXIST") throw error;
    }
  }
  const root = await safeDirectory(rootPath, "Staging directory");
  let current = root;
  const parts = rel.split("/").slice(0, -1);
  for (const part of parts) {
    current = path.join(current, part);
    if (create) {
      try {
        await mkdir(current, { mode: 0o700 });
      } catch (error) {
        if (!error || error.code !== "EEXIST") throw error;
      }
    }
    const stats = await lstat(current);
    if (isLink(stats) || !stats.isDirectory())
      throw new Error(`Destination path contains a link or file: ${rel}`);
  }
}

async function verifyEntries(entries, destination) {
  for (const entry of entries) {
    await ensureDestinationParent(destination, entry.path, false);
    const target = path.join(destination, ...entry.path.split("/"));
    const stats = await lstat(target);
    if (isLink(stats) || !stats.isFile() || stats.nlink > 1)
      throw new Error(`Destination is not a safe regular file: ${entry.path}`);
    const bytes = await readFile(target);
    if (sha256(bytes) !== entry.sha256)
      throw new Error(`Destination checksum mismatch for ${entry.path}.`);
  }
}

export async function checkNativeSourceMigration(plan, output) {
  validatePlan(plan);
  const target = await safeOutputTarget(output);
  const manifest = JSON.parse(
    await readFile(path.join(target.path, "manifest.json"), "utf8"),
  );
  validatePlan(manifest);
  if (manifest.planChecksum !== plan.planChecksum)
    throw new Error("Destination manifest does not match the reviewed plan.");
  await verifyEntries(plan.referenced, path.join(target.path, "native"));
  await verifyEntries(plan.recovery, path.join(target.path, "recovery"));
  return { ok: true, planChecksum: plan.planChecksum, counts: plan.counts };
}

function validatePlan(plan) {
  if (!plan || plan.format !== NATIVE_SOURCE_MIGRATION_FORMAT)
    throw new Error("Unsupported native source migration plan.");
  if (plan.planChecksum !== planIdentity(plan))
    throw new Error(
      "Native source migration plan checksum does not match its contents.",
    );
  if (!Array.isArray(plan.referenced) || !Array.isArray(plan.recovery))
    throw new Error("Native source migration plan entries are invalid.");
  const seen = new Set();
  for (const entry of [...plan.referenced, ...plan.recovery]) {
    const rel = relativePath(entry?.path);
    if (seen.has(rel)) throw new Error(`Duplicate source path: ${rel}`);
    seen.add(rel);
    validateChecksum(entry.sha256, `Checksum for ${rel}`);
    if (!Number.isSafeInteger(entry.size) || entry.size < 0)
      throw new Error(`Source size for ${rel} is invalid.`);
    const occurrences = entry.referenced
      ? Array.isArray(entry.references)
        ? entry.references
        : [entry]
      : [];
    if (entry.referenced && occurrences.length === 0)
      throw new Error(`Referenced source ${rel} has no native occurrence.`);
    for (const occurrence of occurrences) {
      if (relativePath(occurrence?.path) !== rel)
        throw new Error(`Referenced occurrence path differs for ${rel}.`);
      if (
        validateChecksum(occurrence.sha256, `Checksum for ${rel}`) !==
        entry.sha256
      )
        throw new Error(`Referenced occurrence checksum differs for ${rel}.`);
      if (!UUID.test(String(occurrence.contentItemId ?? "")))
        throw new Error(
          `Referenced source ${rel} must name a valid native content item ID.`,
        );
      if (occurrence.createNativeRecord) {
        const expectedId = nativeReviewNoteId(rel, entry.sha256);
        if (occurrence.contentItemId !== expectedId)
          throw new Error(
            `Native review identity for ${rel} is not deterministic.`,
          );
        if (
          !occurrence.nativeRecord ||
          occurrence.nativeRecord.kind !== "Note" ||
          occurrence.nativeRecord.id !== expectedId ||
          occurrence.nativeRecord.bodySha256 !== entry.sha256
        )
          throw new Error(`Native review record for ${rel} is incomplete.`);
      }
    }
  }
}

async function verifyPlanSources(snapshot, plan) {
  await safeDirectory(snapshot, "Source root");
  for (const entry of [...plan.referenced, ...plan.recovery])
    await readVerifiedSource(snapshot, entry);
}

async function acquirePublishLock(output) {
  const lockPath = `${path.resolve(output)}.native-source.publish.lock`;
  await safeDirectory(path.dirname(lockPath), "Output parent");
  await writeFile(
    lockPath,
    `${JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() })}\n`,
    { flag: "wx", mode: 0o600 },
  );
  return async () => {
    try {
      await rm(lockPath);
    } catch (error) {
      if (!missing(error)) throw error;
    }
  };
}

async function withPublishLock(output, operation) {
  const key = path.resolve(output);
  const prior = publishLocks.get(key) ?? Promise.resolve();
  let release;
  const current = prior
    .catch(() => undefined)
    .then(async () => {
      release = await acquirePublishLock(key);
      try {
        return await operation();
      } finally {
        await release();
      }
    });
  publishLocks.set(key, current);
  try {
    return await current;
  } finally {
    if (publishLocks.get(key) === current) publishLocks.delete(key);
  }
}

export async function applyNativeSourceMigration(plan, { snapshot, output }) {
  if (!snapshot || !output)
    throw new Error("Provide snapshot and output directories.");
  validatePlan(plan);
  await verifyPlanSources(snapshot, plan);
  return withPublishLock(output, async () => {
    const destination = await safeOutputTarget(output, true);
    if (destination.exists) {
      const existing = await checkNativeSourceMigration(plan, destination.path);
      return { ...existing, applied: false };
    }
    const staging = `${destination.path}.native-source-${process.pid}-${randomUUID()}.partial`;
    await mkdir(staging, { mode: 0o700 });
    try {
      await safeDirectory(staging, "Staging directory");
      await copyEntries(
        snapshot,
        plan.referenced,
        path.join(staging, "native"),
      );
      await copyEntries(
        snapshot,
        plan.recovery,
        path.join(staging, "recovery"),
      );
      // Verify the snapshot again after staging. A source changed between the
      // initial preflight and its copy must never produce a published bundle.
      await verifyPlanSources(snapshot, plan);
      await writeManifest(staging, plan);
      // Re-read the staged bytes immediately before publication so a partial
      // or tampered staging tree cannot be renamed into the destination.
      await checkNativeSourceMigration(plan, staging);
      await rename(staging, destination.path);
    } catch (error) {
      try {
        await rm(staging, { recursive: true, force: true });
      } catch (cleanupError) {
        if (!missing(cleanupError)) throw cleanupError;
      }
      throw error;
    }
    return {
      ok: true,
      applied: true,
      planChecksum: plan.planChecksum,
      counts: plan.counts,
    };
  });
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Persist only reviewed, exact evidence links; repeated plans are no-ops. */
async function nativeRecordsFromSnapshot(snapshot, plan) {
  const records = new Map();
  for (const file of plan.referenced) {
    const entries = Array.isArray(file.references) ? file.references : [file];
    const pending = entries.filter((entry) => entry.createNativeRecord);
    if (!pending.length) continue;
    if (!snapshot)
      throw new Error(
        "Native review records require the verified source snapshot during apply.",
      );
    const verified = await readVerifiedSource(snapshot, file);
    let body;
    try {
      body = new TextDecoder("utf-8", { fatal: true }).decode(verified.bytes);
    } catch {
      throw new Error(`Native review source is not valid UTF-8: ${file.path}`);
    }
    if (body.includes("\0"))
      throw new Error(
        `Native review source contains an unsupported NUL byte: ${file.path}`,
      );
    for (const entry of pending) {
      const record = entry.nativeRecord;
      if (!record || record.bodySha256 !== verified.sha256)
        throw new Error(
          `Native review record does not match verified bytes: ${file.path}`,
        );
      const prior = records.get(record.id);
      if (prior && (prior.body !== body || prior.title !== record.title))
        throw new Error(
          `Native review identity maps to conflicting source bytes: ${file.path}`,
        );
      records.set(record.id, {
        id: record.id,
        title: String(record.title || nativeReviewTitle(file.path, null)),
        body,
        bodySha256: verified.sha256,
      });
    }
  }
  return records;
}

export async function persistNativeSourceProvenance(
  sql,
  plan,
  { snapshot } = {},
) {
  if (!sql || !plan || plan.format !== NATIVE_SOURCE_MIGRATION_FORMAT)
    throw new Error(
      "Provide a native source migration plan and database client.",
    );
  validatePlan(plan);
  const nativeRecords = await nativeRecordsFromSnapshot(snapshot, plan);
  return sql.begin(async (tx) => {
    let inserted = 0;
    let createdNativeRecords = 0;
    for (const record of nativeRecords.values()) {
      const [existing] = await tx`
        SELECT kind, title, body, status
        FROM content_items
        WHERE owner_key='local' AND id=${record.id}
        FOR UPDATE`;
      if (existing) {
        if (
          String(existing.kind) !== "Note" ||
          String(existing.title) !== record.title ||
          String(existing.body) !== record.body
        )
          throw new Error(
            `Native review identity conflicts with existing content: ${record.id}`,
          );
      } else {
        await tx`
          INSERT INTO content_items
            (id, owner_key, request_id, kind, title, body, status,
             captured_at, created_at, updated_at, version)
          VALUES
            (${record.id}, 'local', ${nativeReviewRequestId(record.id)}, 'Note',
             ${record.title}, ${record.body}, 'active', now(), now(), now(), 1)
        `;
        createdNativeRecords += 1;
      }
    }
    for (const file of plan.referenced) {
      const entries = Array.isArray(file.references) ? file.references : [file];
      for (const entry of entries) {
        if (!UUID.test(String(entry.contentItemId ?? "")))
          throw new Error(
            `Referenced source ${entry.path} must name a valid native content item ID.`,
          );
        if (entry.createNativeRecord) {
          if (!entry.sourceKey || !entry.occurrenceLocator)
            throw new Error(
              `Native review occurrence is incomplete: ${entry.path}`,
            );
          const linked = await tx`
            UPDATE movement_review_items
            SET canonical_source_item_id=${entry.contentItemId}, updated_at=now(), version=version+1
            WHERE owner_key='local' AND source_id=${entry.sourceKey}
              AND source_checksum=${entry.sha256}
              AND source_version=${entry.sourceVersion}
              AND occurrence_key=${entry.occurrenceLocator}
              AND canonical_source_item_id IS NULL
            RETURNING id`;
          if (!linked.length) {
            const [existing] = await tx`
              SELECT canonical_source_item_id
              FROM movement_review_items
              WHERE owner_key='local' AND source_id=${entry.sourceKey}
                AND source_checksum=${entry.sha256}
                AND source_version=${entry.sourceVersion}
                AND occurrence_key=${entry.occurrenceLocator}`;
            if (!existing)
              throw new Error(
                `Native review occurrence is missing: ${entry.path}`,
              );
            if (
              String(existing.canonical_source_item_id) !== entry.contentItemId
            )
              throw new Error(
                `Native review occurrence points to another content item: ${entry.path}`,
              );
          }
        }
        const occurrenceLocator = entry.occurrenceLocator ?? "";
        const rows = await tx`
        INSERT INTO native_source_provenance
          (id, owner_key, content_item_id, source_path, source_checksum,
           occurrence_locator, evidence_kind, original_reference, metadata)
        VALUES
          (${randomUUID()}, 'local', ${entry.contentItemId}, ${entry.path},
           ${entry.sha256}, ${occurrenceLocator}, ${entry.evidenceKind},
           ${entry.originalReference}, ${JSON.stringify({ planChecksum: plan.planChecksum, referenced: entry.referenced })}::jsonb)
        ON CONFLICT (owner_key, content_item_id, source_path, source_checksum, occurrence_locator)
        DO NOTHING
        RETURNING id`;
        inserted += rows.length;
        if (!rows.length) {
          const [existing] = await tx`
          SELECT occurrence_locator, evidence_kind, original_reference
          FROM native_source_provenance
          WHERE owner_key='local' AND content_item_id=${entry.contentItemId}
            AND source_path=${entry.path} AND source_checksum=${entry.sha256}
            AND occurrence_locator=${occurrenceLocator}`;
          if (
            !existing ||
            existing.evidence_kind !== entry.evidenceKind ||
            existing.original_reference !== entry.originalReference
          )
            throw new Error(`Native provenance conflict for ${entry.path}.`);
        }
        if (entry.sourceKey)
          await tx`
          UPDATE movement_review_sources
          SET native_source_item_id=${entry.contentItemId}
          WHERE owner_key='local' AND source_id=${entry.sourceKey}
            AND source_path=${entry.path} AND source_checksum=${entry.sha256}
            AND native_source_item_id IS NULL`;
        else
          await tx`
          UPDATE movement_review_sources
          SET native_source_item_id=${entry.contentItemId}
          WHERE owner_key='local' AND source_path=${entry.path}
            AND source_checksum=${entry.sha256}
            AND native_source_item_id IS NULL`;
      }
    }
    return { inserted, createdNativeRecords };
  });
}

const mediaType = (bytes) => {
  if (
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return "image/png";
  if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])))
    return "image/jpeg";
  if (bytes.subarray(0, 5).toString() === "%PDF-") return "application/pdf";
  return "application/octet-stream";
};

/** Copy reviewed attachment bytes into the managed asset contract and link them once. */
export async function persistNativeAttachments(
  sql,
  plan,
  { snapshot, assetRoot },
) {
  if (!sql || !snapshot || !assetRoot)
    throw new Error(
      "Attachment migration requires a database, snapshot and asset root.",
    );
  validatePlan(plan);
  await safeOutputTarget(assetRoot, true);
  return sql.begin(async (tx) => {
    let inserted = 0;
    for (const [index, file] of plan.referenced.entries()) {
      const entries = Array.isArray(file.references) ? file.references : [file];
      for (const entry of entries) {
        if (entry.evidenceKind !== "attachment") continue;
        if (!UUID.test(String(entry.contentItemId ?? "")))
          throw new Error(
            `Attachment ${entry.path} must name a valid native content item ID.`,
          );
        if (!entry.originalReference)
          throw new Error(
            `Attachment ${entry.path} must preserve its original reference.`,
          );
        const { bytes, sha256: digest } = await readVerifiedSource(
          snapshot,
          file,
        );
        const relativeBlob = digest.slice(0, 2) + "/" + digest;
        await ensureDestinationParent(assetRoot, relativeBlob);
        const blob = { path: relativeBlob, sha256: digest };
        const blobPath = path.join(assetRoot, ...relativeBlob.split("/"));
        try {
          await readVerifiedSource(assetRoot, blob);
        } catch (error) {
          if (!missing(error)) throw error;
          const temporary = path.join(
            path.dirname(blobPath),
            `.native-${randomUUID()}.partial`,
          );
          try {
            await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
            await rename(temporary, blobPath);
            await readVerifiedSource(assetRoot, blob);
          } finally {
            await rm(temporary, { force: true });
          }
        }
        const detected = entry.detectedMediaType ?? mediaType(bytes);
        await tx`
        INSERT INTO content_asset_blobs (owner_key, checksum_sha256, byte_size, state, staging_name, published_at)
        VALUES ('local', ${digest}, ${bytes.byteLength}, 'published', NULL, now())
        ON CONFLICT (owner_key, checksum_sha256) DO UPDATE
          SET byte_size=EXCLUDED.byte_size, state='published', staging_name=NULL,
              published_at=COALESCE(content_asset_blobs.published_at, now()), updated_at=now()`;
        const sourceKey =
          entry.sourceKey ??
          `native:${sha256(`${entry.path}\0${entry.originalReference}`).slice(0, 48)}`;
        const rows = await tx`
        INSERT INTO content_item_attachments
          (id, owner_key, content_item_id, source_key, original_reference,
           source_media_type, detected_media_type, checksum_sha256, byte_size,
           position, caption)
        VALUES (${randomUUID()}, 'local', ${entry.contentItemId}, ${sourceKey},
          ${entry.originalReference}, ${entry.sourceMediaType}, ${detected},
          ${digest}, ${bytes.byteLength}, ${entry.position ?? index}, ${entry.caption})
        ON CONFLICT (owner_key, content_item_id, source_key) DO NOTHING
        RETURNING id`;
        inserted += rows.length;
        if (!rows.length) {
          const [existing] = await tx`
          SELECT original_reference, detected_media_type, checksum_sha256, byte_size, position
          FROM content_item_attachments
          WHERE owner_key='local' AND content_item_id=${entry.contentItemId} AND source_key=${sourceKey}`;
          if (
            !existing ||
            existing.original_reference !== entry.originalReference ||
            existing.detected_media_type !== detected ||
            existing.checksum_sha256 !== digest ||
            Number(existing.byte_size) !== bytes.byteLength ||
            Number(existing.position) !== (entry.position ?? index)
          )
            throw new Error(`Native attachment conflict for ${entry.path}.`);
        }
      }
    }
    return { inserted };
  });
}

/** Validate that current native rows still contain every reviewed source proof. */
export async function validateNativeSourceDatabase(sql, plan) {
  if (!sql || !plan || plan.format !== NATIVE_SOURCE_MIGRATION_FORMAT)
    throw new Error(
      "Provide a native source migration plan and database client.",
    );
  let provenance = 0;
  let attachments = 0;
  for (const file of plan.referenced) {
    const entries = Array.isArray(file.references) ? file.references : [file];
    for (const entry of entries) {
      const contentItemId = String(entry.contentItemId ?? "");
      if (!UUID.test(contentItemId))
        throw new Error(
          `Referenced source ${entry.path} has no valid native content item ID.`,
        );
      const occurrenceLocator = entry.occurrenceLocator ?? "";
      const [proof] = await sql`
      SELECT 1 FROM native_source_provenance
      WHERE owner_key='local' AND content_item_id=${contentItemId}
        AND source_path=${entry.path} AND source_checksum=${entry.sha256}
        AND occurrence_locator=${occurrenceLocator}
    `;
      if (!proof)
        throw new Error(`Missing native provenance for ${entry.path}.`);
      provenance += 1;
      if (entry.evidenceKind === "attachment") {
        const [attachment] = await sql`
        SELECT 1 FROM content_item_attachments
        WHERE owner_key='local' AND content_item_id=${contentItemId}
          AND checksum_sha256=${entry.sha256}
          AND original_reference=${entry.originalReference}`;
        if (!attachment)
          throw new Error(`Missing native attachment for ${entry.path}.`);
        attachments += 1;
      }
    }
  }
  return { ok: true, provenance, attachments };
}

export async function writeManifest(output, plan) {
  validatePlan(plan);
  await safeDirectory(output, "Manifest directory");
  await writeFile(
    path.join(output, "manifest.json"),
    JSON.stringify(plan, null, 2) + "\n",
    { flag: "wx", mode: 0o600 },
  );
}

async function main(argv) {
  const [mode] = argv;
  const { values } = parseArgs({
    args: argv.slice(1),
    options: {
      snapshot: { type: "string" },
      index: { type: "string" },
      acquisition: { type: "string" },
      references: { type: "string" },
      output: { type: "string" },
      database: { type: "string" },
      assets: { type: "string" },
    },
  });
  if (!mode || !["dry-run", "apply", "check"].includes(mode))
    throw new Error("Choose dry-run, apply, or check.");
  if (mode === "check") {
    const plan = JSON.parse(
      await readFile(path.join(values.output, "manifest.json"), "utf8"),
    );
    const result = await checkNativeSourceMigration(plan, values.output);
    if (values.database) {
      const sql = postgres(values.database, { max: 1, prepare: false });
      try {
        result.database = await validateNativeSourceDatabase(sql, plan);
      } finally {
        await sql.end({ timeout: 5 });
      }
    }
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (!values.snapshot || !values.index || !values.output)
    throw new Error("Provide --snapshot, --index, and --output.");
  const sql = values.database
    ? postgres(values.database, { max: 1, prepare: false })
    : null;
  const index = JSON.parse(await readFile(values.index, "utf8"));
  const acquisition = values.acquisition
    ? JSON.parse(await readFile(values.acquisition, "utf8"))
    : null;
  const checksums = new Map(
    (acquisition?.files ?? []).map((entry) => [entry.path, entry]),
  );
  const indexedFiles = index.files.map((entry) => ({
    ...checksums.get(entry.path),
    ...entry,
  }));
  const references = values.references
    ? JSON.parse(await readFile(values.references, "utf8"))
    : sql
      ? await deriveReviewedReferencedPaths(sql)
      : [];
  try {
    const plan = await buildNativeSourceMigrationPlan({
      snapshot: values.snapshot,
      files: indexedFiles,
      referencedPaths: references,
    });
    if (mode === "dry-run") console.log(JSON.stringify(plan, null, 2));
    else {
      const result = await applyNativeSourceMigration(plan, {
        snapshot: values.snapshot,
        output: values.output,
      });
      if (sql) {
        result.provenance = await persistNativeSourceProvenance(sql, plan, {
          snapshot: values.snapshot,
        });
        if (values.assets)
          result.attachments = await persistNativeAttachments(sql, plan, {
            snapshot: values.snapshot,
            assetRoot: values.assets,
          });
      }
      console.log(JSON.stringify(result, null, 2));
    }
  } finally {
    if (sql) await sql.end({ timeout: 5 });
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
)
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
