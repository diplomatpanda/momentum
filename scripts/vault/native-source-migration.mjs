import { createHash, randomUUID } from "node:crypto";
import {
  copyFile,
  mkdir,
  readFile,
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
  const rel = relativePath(entry.path);
  const filename = path.resolve(root, ...rel.split("/"));
  const rootPath = path.resolve(root) + path.sep;
  if (!filename.startsWith(rootPath))
    throw new Error(`Source escapes root: ${rel}`);
  const bytes = await readFile(filename);
  const actual = sha256(bytes);
  const expected = validateChecksum(
    entry.sha256 ?? entry.checksum,
    `Checksum for ${rel}`,
  );
  if (actual !== expected) throw new Error(`Checksum mismatch for ${rel}.`);
  return { path: rel, sha256: actual, size: bytes.byteLength };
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
    const pathValue = relativePath(
      typeof reference === "string" ? reference : reference?.path,
    );
    if (references.has(pathValue))
      throw new Error(`Duplicate referenced path: ${pathValue}`);
    references.set(pathValue, typeof reference === "string" ? {} : reference);
  }
  const entries = [];
  const seen = new Set();
  for (const item of files) {
    const itemPath = relativePath(item.path);
    const reference = references.get(itemPath);
    const entry = normalizeEntry(
      { ...item, ...(reference ?? {}) },
      Boolean(reference),
    );
    if (seen.has(entry.path))
      throw new Error(`Duplicate source path: ${entry.path}`);
    seen.add(entry.path);
    if (entry.referenced && !UUID.test(String(entry.contentItemId ?? "")))
      throw new Error(
        `Referenced source ${entry.path} must name a valid native content item ID.`,
      );
    entries.push(await fileEvidence(snapshot, entry));
    Object.assign(entries.at(-1), entry);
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
  if (!sql) throw new Error("A database client is required to derive reviewed references.");
  const rows = await sql`
    SELECT e.source_path AS path, e.source_checksum AS sha256,
           e.destination_id::text AS content_item_id,
           NULL::text AS occurrence_locator, e.entry_kind,
           CASE WHEN e.entry_kind IN ('attachment') THEN 'attachment' ELSE 'source' END AS evidence_kind,
           NULL::text AS original_reference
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
           a.original_reference
    FROM import_ledger_entries l
    JOIN import_batches b ON b.id=l.batch_id AND b.owner_key='local'
    JOIN import_scope_acceptances accepted ON accepted.batch_id=b.id
    LEFT JOIN content_item_attachments a ON a.owner_key='local' AND a.id=l.destination_id
    WHERE b.state='applied' AND l.status IN ('committed','unchanged')
      AND (l.destination_kind IN ('note','content-item-attachment') OR l.entry_kind IN ('note','attachment'))
      AND (l.destination_id IS NOT NULL OR l.destination_kind='content-item-attachment')
    UNION ALL
    SELECT s.source_path AS path, s.source_checksum AS sha256,
           s.native_source_item_id::text AS content_item_id,
           NULL::text AS occurrence_locator, 'source' AS entry_kind,
           'source' AS evidence_kind, NULL::text AS original_reference
    FROM movement_review_sources s
    WHERE s.owner_key='local' AND s.native_source_item_id IS NOT NULL
    ORDER BY path, content_item_id`;
  const references = new Map();
  for (const row of rows) {
    const reference = {
      path: String(row.path),
      sha256: String(row.sha256).toLowerCase(),
      contentItemId: row.content_item_id ? String(row.content_item_id) : null,
      occurrenceLocator: row.occurrence_locator ? String(row.occurrence_locator) : null,
      evidenceKind: String(row.evidence_kind),
      ...(row.original_reference ? { originalReference: String(row.original_reference) } : {}),
    };
    const prior = references.get(reference.path);
    if (prior && (prior.sha256 !== reference.sha256 || prior.contentItemId !== reference.contentItemId))
      throw new Error(`Reviewed source path maps to conflicting native records: ${reference.path}`);
    if (!prior) references.set(reference.path, reference);
  }
  return [...references.values()];
}

async function copyEntries(root, entries, destination) {
  for (const entry of entries) {
    const source = path.resolve(root, ...entry.path.split("/"));
    const target = path.join(destination, ...entry.path.split("/"));
    await mkdir(path.dirname(target), { recursive: true });
    try {
      const existing = await readFile(target);
      if (sha256(existing) === entry.sha256) continue;
    } catch {
      // New destination.
    }
    await copyFile(source, target);
    const copied = await readFile(target);
    if (sha256(copied) !== entry.sha256)
      throw new Error(`Copied checksum mismatch for ${entry.path}.`);
  }
}

async function verifyEntries(entries, destination) {
  for (const entry of entries) {
    const target = path.join(destination, ...entry.path.split("/"));
    const bytes = await readFile(target);
    if (sha256(bytes) !== entry.sha256)
      throw new Error(`Destination checksum mismatch for ${entry.path}.`);
  }
}

export async function checkNativeSourceMigration(plan, output) {
  if (!plan || plan.format !== NATIVE_SOURCE_MIGRATION_FORMAT)
    throw new Error("Unsupported native source migration plan.");
  if (plan.planChecksum !== planIdentity(plan))
    throw new Error(
      "Native source migration plan checksum does not match its contents.",
    );
  await verifyEntries(plan.referenced, path.join(output, "native"));
  await verifyEntries(plan.recovery, path.join(output, "recovery"));
  return { ok: true, planChecksum: plan.planChecksum, counts: plan.counts };
}

export async function applyNativeSourceMigration(plan, { snapshot, output }) {
  if (!snapshot || !output)
    throw new Error("Provide snapshot and output directories.");
  try {
    const existing = await checkNativeSourceMigration(plan, output);
    return { ...existing, applied: false };
  } catch {
    try {
      await readFile(path.join(output, "manifest.json"), "utf8");
      throw new Error(
        `Destination exists but does not match the reviewed plan: ${output}`,
      );
    } catch (readError) {
      if (readError.message.startsWith("Destination exists")) throw readError;
      // A missing destination can be published atomically below.
    }
  }
  const staging = `${output}.native-source-${process.pid}.partial`;
  await rm(staging, { recursive: true, force: true });
  await mkdir(staging, { recursive: true });
  try {
    await copyEntries(snapshot, plan.referenced, path.join(staging, "native"));
    await copyEntries(snapshot, plan.recovery, path.join(staging, "recovery"));
    await writeManifest(staging, plan);
    await rename(staging, output);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
  return {
    ok: true,
    applied: true,
    planChecksum: plan.planChecksum,
    counts: plan.counts,
  };
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Persist only reviewed, exact evidence links; repeated plans are no-ops. */
export async function persistNativeSourceProvenance(sql, plan) {
  if (!sql || !plan || plan.format !== NATIVE_SOURCE_MIGRATION_FORMAT)
    throw new Error(
      "Provide a native source migration plan and database client.",
    );
  return sql.begin(async (tx) => {
    let inserted = 0;
    for (const entry of plan.referenced) {
      if (!UUID.test(String(entry.contentItemId ?? "")))
        throw new Error(
          `Referenced source ${entry.path} must name a valid native content item ID.`,
        );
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
      await tx`
        UPDATE movement_review_sources
        SET native_source_item_id=${entry.contentItemId}
        WHERE owner_key='local' AND source_path=${entry.path}
          AND source_checksum=${entry.sha256}
          AND native_source_item_id IS NULL`;
    }
    return { inserted };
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
  return sql.begin(async (tx) => {
    let inserted = 0;
    for (const [index, entry] of plan.referenced.entries()) {
      if (entry.evidenceKind !== "attachment") continue;
      if (!UUID.test(String(entry.contentItemId ?? "")))
        throw new Error(
          `Attachment ${entry.path} must name a valid native content item ID.`,
        );
      if (!entry.originalReference)
        throw new Error(
          `Attachment ${entry.path} must preserve its original reference.`,
        );
      const bytes = await readFile(
        path.resolve(snapshot, ...entry.path.split("/")),
      );
      const digest = sha256(bytes);
      if (digest !== entry.sha256)
        throw new Error(`Attachment checksum mismatch for ${entry.path}.`);
      const blobDirectory = path.join(assetRoot, digest.slice(0, 2));
      const blobPath = path.join(blobDirectory, digest);
      await mkdir(blobDirectory, { recursive: true, mode: 0o700 });
      try {
        const existing = await readFile(blobPath);
        if (sha256(existing) !== digest)
          throw new Error(`Managed attachment bytes differ for ${entry.path}.`);
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
        const temporary = path.join(
          blobDirectory,
          `.native-${digest}-${process.pid}-${index}.partial`,
        );
        await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
        await rename(temporary, blobPath);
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
    return { inserted };
  });
}

/** Validate that current native rows still contain every reviewed source proof. */
export async function validateNativeSourceDatabase(sql, plan) {
  if (!sql || !plan || plan.format !== NATIVE_SOURCE_MIGRATION_FORMAT)
    throw new Error("Provide a native source migration plan and database client.");
  let provenance = 0;
  let attachments = 0;
  for (const entry of plan.referenced) {
    const contentItemId = String(entry.contentItemId ?? "");
    if (!UUID.test(contentItemId)) throw new Error(`Referenced source ${entry.path} has no valid native content item ID.`);
    const occurrenceLocator = entry.occurrenceLocator ?? "";
    const [proof] = await sql`
      SELECT 1 FROM native_source_provenance
      WHERE owner_key='local' AND content_item_id=${contentItemId}
        AND source_path=${entry.path} AND source_checksum=${entry.sha256}
        AND occurrence_locator=${occurrenceLocator}
    `;
    if (!proof) throw new Error(`Missing native provenance for ${entry.path}.`);
    provenance += 1;
    if (entry.evidenceKind === "attachment") {
      const [attachment] = await sql`
        SELECT 1 FROM content_item_attachments
        WHERE owner_key='local' AND content_item_id=${contentItemId}
          AND checksum_sha256=${entry.sha256}
          AND original_reference=${entry.originalReference}`;
      if (!attachment) throw new Error(`Missing native attachment for ${entry.path}.`);
      attachments += 1;
    }
  }
  return { ok: true, provenance, attachments };
}

export async function writeManifest(output, plan) {
  await mkdir(output, { recursive: true });
  await writeFile(
    path.join(output, "manifest.json"),
    JSON.stringify(plan, null, 2) + "\n",
    { flag: "w", mode: 0o600 },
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
        result.provenance = await persistNativeSourceProvenance(sql, plan);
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
