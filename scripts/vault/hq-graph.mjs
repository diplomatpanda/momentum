import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { canonicalJson } from "../m20-canonical-json.mjs";
import { destinationId } from "./pilot-destinations.mjs";
import { validateHqPlan } from "./hq-apply.mjs";
import {
  assertNoSymlinkAncestors,
  readVerifiedSource,
  VerifiedSourceError,
} from "./verified-source.mjs";

export const HQ_GRAPH_MIGRATION_FORMAT = "momentum-hq-graph-migration-v1";
const HASH = /^[0-9a-f]{64}$/iu;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[45][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SOURCE_PATH = /^[^\\\0]+$/u;

export class HqGraphMigrationError extends Error {
  constructor(code, message = code) {
    super(message);
    this.name = "HqGraphMigrationError";
    this.code = code;
  }
}
const fail = (code, message = code) => {
  throw new HqGraphMigrationError(code, message);
};
const sha = (value) => createHash("sha256").update(value).digest("hex");
const checksum = (value) => sha(canonicalJson(value));
const stripUndefined = (value) => {
  if (Array.isArray(value)) return value.map(stripUndefined);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .map(([key, item]) => [key, stripUndefined(item)]),
    );
  return value;
};
const planChecksum = (plan) =>
  checksum({
    ...plan,
    contract: { ...plan.contract, planChecksum: "0".repeat(64) },
  });
const clean = (value) => (value == null ? null : String(value));

function checkedPath(value) {
  if (
    typeof value !== "string" ||
    !value ||
    value.includes("\\") ||
    value.includes("\0") ||
    path.posix.isAbsolute(value) ||
    value.split("/").some((part) => !part || part === "." || part === "..")
  )
    fail("invalid-source-path");
  return value;
}

function stableSourcePath(value) {
  if (typeof value !== "string" || !SOURCE_PATH.test(value))
    fail("invalid-source-path");
  return checkedPath(value.replaceAll("\\", "/"));
}

function graphEvidence(preview) {
  const evidence = preview?.dryRunEvidence;
  if (
    !evidence ||
    !Array.isArray(evidence.relationships) ||
    !Array.isArray(evidence.attachments)
  )
    fail("graph-evidence-missing");
  return evidence;
}

function noteDestinationMap(canonicalPlan) {
  if (!canonicalPlan) fail("canonical-plan-missing");
  const reviewed = validateHqPlan(canonicalPlan);
  const result = new Map();
  for (const entry of reviewed.entries) {
    // Review rows are checkbox records owned by a review list, not authored
    // whole-file Notes. They must never become graph sources by parent path.
    if (entry.entryKind !== "note") continue;
    if (
      entry.decision === "unresolved" ||
      entry.decision === "skip" ||
      !entry.destinationId
    )
      continue;
    if (!UUID.test(entry.destinationId)) fail("invalid-note-destination");
    result.set(entry.sourceKey, {
      id: entry.destinationId,
      path: entry.sourcePath,
      checksum: entry.sourceChecksum,
    });
  }
  if (!result.size) fail("graph-note-scope-empty");
  return result;
}

function sourceManifest(preview) {
  const result = new Map();
  for (const row of preview.sourceFiles ?? []) {
    if (!row?.path || !HASH.test(row.sha256 ?? ""))
      fail("invalid-preview-source-file");
    const file = {
      path: stableSourcePath(row.path),
      sha256: row.sha256.toLowerCase(),
      size: Number(row.size ?? -1),
    };
    if (!Number.isSafeInteger(file.size) || file.size < 0)
      fail("invalid-preview-source-size");
    result.set(file.path, file);
  }
  return result;
}

function sourcePathFor(
  relation,
  notesByKey,
  destinations,
  sourceKeyToPath = {},
) {
  const value =
    relation.sourcePath ??
    notesByKey.get(relation.sourceKey)?.path ??
    destinations.get(relation.sourceKey)?.path ??
    sourceKeyToPath[relation.sourceKey] ??
    sourcePathAlias(relation.sourceKey, sourceKeyToPath);
  if (!value) fail("graph-source-path-missing");
  return stableSourcePath(value);
}

function pathKey(value) {
  return String(value ?? "")
    .replaceAll("\\", "/")
    .replace(/^\/+/, "")
    .toLocaleLowerCase("en-US");
}

function sourcePathAlias(sourceKey, explicitMap) {
  const mapped = explicitMap?.[sourceKey];
  if (mapped) return mapped;
  if (sourceKey.startsWith("note:path:"))
    return sourceKey.slice("note:path:".length);
  return null;
}

function resolveDestination(sourceKey, sourcePath, context) {
  const direct = context.destinations.get(sourceKey);
  if (direct) return direct;
  const alias =
    sourcePathAlias(sourceKey, context.sourceKeyToPath) ?? sourcePath;
  const pathDestination = context.destinationsByPath.get(pathKey(alias));
  if (pathDestination) return pathDestination;
  return null;
}

function relationId(batchId, sourceKey, locator) {
  return destinationId(
    "hq-graph-relation",
    `${batchId}:${sourceKey}:${locator}`,
  );
}
function galleryId(batchId, sourceKey, locator) {
  return destinationId(
    "hq-graph-gallery",
    `${batchId}:${sourceKey}:${locator}`,
  );
}
function attachmentId(batchId, sourceKey, locator) {
  return destinationId(
    "hq-graph-attachment",
    `${batchId}:${sourceKey}:${locator}`,
  );
}
function occurrenceKey(batchId, sourceKey, locator) {
  const key = `hq:${batchId}:${sha(`${sourceKey}\0${locator}`)}`;
  return key.slice(0, 256);
}
function attachmentSourceKey(batchId, sourceKey, locator) {
  return `hq-${sha(`${batchId}\0${sourceKey}\0${locator}`)}`.slice(0, 200);
}

function relationEntry(relation, context) {
  const sourcePathHint = sourcePathFor(
    relation,
    context.notesByKey,
    context.destinations,
    context.sourceKeyToPath,
  );
  const source = resolveDestination(
    relation.sourceKey,
    sourcePathHint,
    context,
  );
  if (!source) fail("graph-source-note-not-in-approved-scope");
  const sourcePath = source.path;
  const manifest = context.manifest.get(sourcePath);
  if (
    !manifest ||
    manifest.sha256 !== String(relation.sourceChecksum ?? "").toLowerCase()
  )
    fail("graph-source-checksum-not-in-manifest");
  if (source.checksum.toLowerCase() !== manifest.sha256)
    fail("graph-source-changed");
  const candidates = Array.isArray(relation.candidates)
    ? relation.candidates.filter((item) => typeof item === "string")
    : [];
  const candidateIds = candidates
    .map((key, index) => {
      const candidatePath = Array.isArray(relation.candidatePaths)
        ? relation.candidatePaths[index]
        : null;
      return resolveDestination(key, candidatePath, context)?.id;
    })
    .filter(Boolean);
  if (candidateIds.length > 20) fail("graph-candidate-limit");
  const resolved =
    relation.status === "resolved" &&
    candidates.length === 1 &&
    candidateIds.length === 1;
  const targetStatus = resolved
    ? "resolved"
    : relation.status === "ambiguous"
      ? "ambiguous"
      : "unresolved";
  const targetItemId = resolved ? candidateIds[0] : null;
  const mapping = stripUndefined({
    sourceItemId: source.id,
    sourceVersion: 1,
    occurrenceLocator: relation.occurrenceLocator,
    rawTarget:
      clean(relation.rawTarget ?? relation.target ?? relation.rawReference) ||
      relation.rawReference ||
      "[empty-target]",
    rawFragment: relation.rawFragment ?? relation.fragment ?? null,
    rawLabel: relation.rawLabel ?? relation.label ?? null,
    relationType: relation.relationType === "embed" ? "embed" : "link",
    targetItemId,
    targetStatus,
    anchorStatus: relation.anchorStatus ?? "none",
    targetCandidateIds: candidateIds,
    candidateSourceKeys: candidates,
    candidatePaths: Array.isArray(relation.candidatePaths)
      ? relation.candidatePaths
      : [],
    reason: relation.reason ?? null,
  });
  return {
    sourceKey: `relation:${relation.sourceKey}:${relation.occurrenceLocator}`,
    sourcePath,
    sourceChecksum: manifest.sha256,
    entryKind: "relation",
    destinationId: relationId(
      context.batchId,
      relation.sourceKey,
      relation.occurrenceLocator,
    ),
    decision: "create",
    mapping,
  };
}

function attachmentEntries(attachment, context) {
  // Attachment evidence's sourcePath is the media file; the owning note path
  // comes from the preview/source-key mapping (or a legacy dry-run record).
  const notePathHint = stableSourcePath(
    context.notesByKey.get(attachment.sourceKey)?.path ??
      sourcePathAlias(attachment.sourceKey, context.sourceKeyToPath) ??
      "",
  );
  const source = resolveDestination(
    attachment.sourceKey,
    notePathHint,
    context,
  );
  if (!source) fail("graph-source-note-not-in-approved-scope");
  const notePath = source.path;
  const noteManifest = context.manifest.get(notePath);
  if (
    !noteManifest ||
    noteManifest.sha256 !==
      String(attachment.sourceChecksum ?? "").toLowerCase()
  )
    fail("graph-source-checksum-not-in-manifest");
  if (source.checksum.toLowerCase() !== noteManifest.sha256)
    fail("graph-source-changed");
  const rawAssetPath = attachment.sourcePath ?? "";
  const candidateAssetPath =
    typeof rawAssetPath === "string" && SOURCE_PATH.test(rawAssetPath)
      ? checkedPath(rawAssetPath)
      : null;
  const sourceManifestRow = candidateAssetPath
    ? context.manifest.get(candidateAssetPath)
    : null;
  const hashed =
    attachment.status === "hashed" &&
    HASH.test(attachment.sha256 ?? "") &&
    candidateAssetPath &&
    sourceManifestRow?.sha256 === attachment.sha256.toLowerCase();
  const sourcePath = hashed ? candidateAssetPath : notePath;
  const baseMapping = stripUndefined({
    sourceItemId: source.id,
    sourceChecksum: noteManifest.sha256,
    sourceVersion: 1,
    occurrenceKey: occurrenceKey(
      context.batchId,
      attachment.sourceKey,
      attachment.occurrenceLocator,
    ),
    occurrenceLocator: attachment.occurrenceLocator,
    sourcePosition: Number(attachment.position ?? 0),
    rawReference: attachment.rawReference ?? attachment.rawTarget,
    rawTarget: attachment.rawTarget ?? null,
    rawFragment: attachment.rawFragment ?? null,
    rawPipe: attachment.rawPipe ?? null,
    caption: attachment.caption ?? attachment.rawLabel ?? null,
    altText: attachment.altText ?? null,
    confirmedWidth: attachment.displayWidthPx ?? null,
    blobChecksum: hashed ? attachment.sha256.toLowerCase() : null,
    byteSize: hashed ? Number(attachment.size) : null,
    blobPath: hashed ? sourcePath : null,
    originalReference: sourcePath,
    candidateSourceKeys: Array.isArray(attachment.candidates)
      ? attachment.candidates
      : [],
    reason: attachment.reason ?? (hashed ? null : "unresolved-asset"),
  });
  const gallery = {
    sourceKey: `gallery:${attachment.sourceKey}:${attachment.occurrenceLocator}`,
    sourcePath: notePath,
    sourceChecksum: noteManifest.sha256,
    entryKind: "gallery",
    destinationId: galleryId(
      context.batchId,
      attachment.sourceKey,
      attachment.occurrenceLocator,
    ),
    decision: hashed ? "create" : "skip",
    mapping: baseMapping,
    reasonCode: hashed
      ? null
      : (attachment.reason ?? attachment.status ?? "unresolved"),
  };
  if (!hashed) return [gallery];
  return [
    {
      sourceKey: `attachment:${attachment.sourceKey}:${attachment.occurrenceLocator}`,
      sourcePath,
      sourceChecksum: sourceManifestRow.sha256,
      entryKind: "attachment",
      destinationId: attachmentId(
        context.batchId,
        attachment.sourceKey,
        attachment.occurrenceLocator,
      ),
      decision: "create",
      mapping: {
        ...baseMapping,
        sourceKey: attachmentSourceKey(
          context.batchId,
          attachment.sourceKey,
          attachment.occurrenceLocator,
        ),
      },
    },
    gallery,
  ];
}

export function buildHqGraphMigrationPlan(
  preview,
  {
    batchId,
    canonicalPlan,
    includeUnresolved = true,
    sourceKeyToPath = {},
  } = {},
) {
  if (preview?.format !== "momentum-hq-migration-preview-v1")
    fail("invalid-preview-format");
  if (!UUID.test(batchId ?? "")) fail("invalid-batch-id");
  if (!HASH.test(preview.source?.fingerprint ?? ""))
    fail("preview-source-fingerprint-missing");
  const evidence = graphEvidence(preview);
  const manifest = sourceManifest(preview);
  const destinations = noteDestinationMap(canonicalPlan);
  const destinationsByPath = new Map(
    [...destinations.values()].map((item) => [pathKey(item.path), item]),
  );
  const notesByKey = new Map(
    (preview.notes ?? [])
      .filter((item) => item?.key)
      .map((item) => [item.key, item]),
  );
  const context = {
    batchId,
    manifest,
    destinations,
    destinationsByPath,
    notesByKey,
    sourceKeyToPath,
  };
  const entries = [];
  for (const relation of evidence.relationships) {
    if (!relation?.sourceKey || !relation.occurrenceLocator)
      fail("invalid-relationship-evidence");
    if (!includeUnresolved && relation.status !== "resolved") continue;
    // Media embeds are represented by gallery occurrences. Note embeds and links
    // remain in the canonical note graph.
    if (relation.relationType === "embed" && !relation.candidates?.length)
      continue;
    try {
      entries.push(relationEntry(relation, context));
    } catch (error) {
      // Dry-run evidence also contains task/dashboard/review-store sources.
      // Only a canonical whole-file Note may own graph rows.
      if (
        [
          "graph-source-note-not-in-approved-scope",
          "graph-source-path-missing",
          "invalid-source-path",
        ].includes(error?.code)
      )
        continue;
      throw error;
    }
  }
  for (const attachment of evidence.attachments) {
    if (!attachment?.sourceKey || !attachment.occurrenceLocator)
      fail("invalid-attachment-evidence");
    if (!includeUnresolved && attachment.status !== "hashed") continue;
    try {
      entries.push(...attachmentEntries(attachment, context));
    } catch (error) {
      if (
        [
          "graph-source-note-not-in-approved-scope",
          "graph-source-path-missing",
          "invalid-source-path",
        ].includes(error?.code)
      )
        continue;
      throw error;
    }
  }
  if (!entries.length) fail("graph-scope-empty");
  entries.sort((a, b) => a.sourceKey.localeCompare(b.sourceKey, "en-US"));
  const numbered = entries.map((entry, index) => ({
    ...entry,
    sequence: index + 1,
  }));
  const contract = {
    sourceFingerprint: preview.source.fingerprint,
    manifestChecksum: checksum(preview.sourceFiles ?? []),
    planChecksum: "0".repeat(64),
    batchId,
  };
  const plan = {
    format: HQ_GRAPH_MIGRATION_FORMAT,
    version: 1,
    status: "preview",
    writerAuthorized: false,
    batchId,
    contract,
    entries: numbered,
  };
  contract.planChecksum = planChecksum(plan);
  return { ...plan, contract };
}

export function approveHqGraphMigrationPlan(plan) {
  if (!plan || plan.format !== HQ_GRAPH_MIGRATION_FORMAT)
    fail("invalid-plan-format");
  const approved = { ...plan, status: "approved", writerAuthorized: true };
  return {
    ...approved,
    contract: { ...approved.contract, planChecksum: planChecksum(approved) },
  };
}

function normalizeEntry(entry, sequence) {
  if (
    !entry ||
    !["relation", "gallery", "attachment"].includes(entry.entryKind)
  )
    fail("invalid-entry-kind");
  if (typeof entry.sourceKey !== "string" || !entry.sourceKey.trim())
    fail("invalid-source-key");
  checkedPath(entry.sourcePath);
  if (!HASH.test(entry.sourceChecksum ?? "")) fail("invalid-source-checksum");
  if (!UUID.test(entry.destinationId ?? "") && entry.decision === "create")
    fail("invalid-destination-id");
  if (!["create", "unresolved", "skip"].includes(entry.decision))
    fail("invalid-entry-decision");
  return {
    ...entry,
    sequence,
    mapping:
      entry.mapping && typeof entry.mapping === "object" ? entry.mapping : {},
  };
}

export function validateHqGraphPlan(plan) {
  if (!plan || plan.format !== HQ_GRAPH_MIGRATION_FORMAT)
    fail("invalid-plan-format");
  const contract = plan.contract ?? plan;
  for (const key of ["sourceFingerprint", "manifestChecksum", "planChecksum"])
    if (!HASH.test(contract[key] ?? "")) fail(`invalid-plan-${key}`);
  if (plan.writerAuthorized !== true && plan.status !== "approved")
    fail("plan-not-approved");
  if (!UUID.test(plan.batchId ?? contract.batchId ?? ""))
    fail("invalid-batch-id");
  if (
    !Array.isArray(plan.entries) ||
    !plan.entries.length ||
    plan.entries.length > 20000
  )
    fail("invalid-plan-entries");
  const seen = new Set();
  const entries = plan.entries.map((entry, index) => {
    const normalized = normalizeEntry(entry, index + 1);
    if (seen.has(`${normalized.entryKind}:${normalized.sourceKey}`))
      fail("duplicate-source-key");
    seen.add(`${normalized.entryKind}:${normalized.sourceKey}`);
    return normalized;
  });
  if (contract.planChecksum !== planChecksum({ ...plan, contract }))
    fail("plan-checksum-mismatch");
  return { ...plan, contract, entries };
}

async function readVerified(snapshot, sourcePath, expectedChecksum) {
  try {
    return await readVerifiedSource(snapshot, {
      sourcePath,
      sourceChecksum: expectedChecksum,
    });
  } catch (error) {
    if (error instanceof VerifiedSourceError) fail(error.code, error.message);
    throw error;
  }
}

function detectMediaType(bytes) {
  if (
    bytes.length >= 8 &&
    Buffer.from(bytes.subarray(0, 8)).equals(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    )
  )
    return "image/png";
  if (
    bytes.length >= 3 &&
    bytes[0] === 255 &&
    bytes[1] === 216 &&
    bytes[2] === 255
  )
    return "image/jpeg";
  if (
    bytes.length >= 6 &&
    Buffer.from(bytes.subarray(0, 6)).toString() === "GIF89a"
  )
    return "image/gif";
  if (
    bytes.length >= 5 &&
    Buffer.from(bytes.subarray(0, 5)).toString() === "%PDF-"
  )
    return "application/pdf";
  return "application/octet-stream";
}

async function publishAsset(assetRoot, digest, bytes) {
  if (!assetRoot) fail("asset-root-required");
  const root = path.resolve(assetRoot);
  const target = path.resolve(root, digest.slice(0, 2), digest);
  const relative = path.relative(root, target);
  if (relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
    fail("asset-path-escape");
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  await assertNoSymlinkAncestors(root, target, "asset-path-symlink");
  const bucket = path.dirname(target);
  const bucketStat = await fs.lstat(bucket).catch(() => null);
  if (bucketStat?.isSymbolicLink()) fail("asset-path-symlink");
  if (bucketStat && !bucketStat.isDirectory()) fail("asset-path-invalid");
  if (!bucketStat) {
    try {
      await fs.mkdir(bucket, { recursive: false, mode: 0o700 });
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      const racedBucket = await fs.lstat(bucket).catch(() => null);
      if (racedBucket?.isSymbolicLink() || !racedBucket?.isDirectory())
        fail("asset-path-symlink");
    }
  }
  const existing = await fs.lstat(target).catch(() => null);
  if (existing) {
    if (
      !existing.isFile() ||
      existing.isSymbolicLink() ||
      existing.nlink !== 1 ||
      sha(await fs.readFile(target)) !== digest
    )
      fail("asset-existing-mismatch");
    return;
  }
  const temporary = path.join(
    path.dirname(target),
    `.${digest}-${randomUUID()}.tmp`,
  );
  await fs.writeFile(temporary, bytes, { mode: 0o600, flag: "wx" });
  try {
    // Hard-linking the completed private temp file makes publication
    // no-clobber and race-safe: neither writer can replace an existing blob.
    await fs.link(temporary, target);
  } catch (error) {
    if (!["EEXIST", "EPERM"].includes(error?.code)) throw error;
    const raced = await fs.lstat(target).catch(() => null);
    if (
      !raced?.isFile() ||
      raced.isSymbolicLink() ||
      raced.nlink < 1 ||
      sha(await fs.readFile(target)) !== digest
    )
      fail("asset-existing-mismatch");
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

/** Publish already source-verified bytes under their content address. */
export async function publishHqAsset(assetRoot, digest, bytes) {
  if (!HASH.test(digest ?? "")) fail("invalid-asset-checksum");
  if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array))
    fail("invalid-asset-bytes");
  if (sha(bytes) !== digest.toLowerCase()) fail("asset-checksum-mismatch");
  await publishAsset(assetRoot, digest.toLowerCase(), bytes);
}

async function row(tx, table, id) {
  const [result] = await tx.unsafe(
    `SELECT to_jsonb(t) AS data FROM "${table}" t WHERE t.id=$1 AND t.owner_key='local'`,
    [id],
  );
  return result?.data ?? null;
}
async function note(tx, id) {
  const [result] =
    await tx`SELECT id, version FROM content_items WHERE id=${id} AND owner_key='local' FOR SHARE`;
  if (!result) fail("graph-source-note-missing");
  return result;
}

async function applyRelation(tx, entry, batchId) {
  const map = entry.mapping;
  const source = await note(tx, map.sourceItemId);
  const existing = await row(tx, "note_relations", entry.destinationId);
  if (existing) return { row: existing, result: "unchanged" };
  const [reused] =
    await tx`SELECT to_jsonb(r) AS data FROM note_relations r WHERE r.owner_key='local' AND r.caller_id=${entry.sourceKey} AND r.source_item_id=${map.sourceItemId} AND r.occurrence_locator=${map.occurrenceLocator} AND r.source_checksum=${entry.sourceChecksum}`;
  if (reused?.data) return { row: reused.data, result: "unchanged" };
  const candidateIds = Array.isArray(map.targetCandidateIds)
    ? map.targetCandidateIds.filter((id) => UUID.test(id))
    : [];
  await tx`
    INSERT INTO note_relations
      (id, owner_key, request_id, caller_id, import_id, source_item_id, source_version,
       source_checksum, occurrence_locator, raw_target, raw_fragment, raw_label, relation_type,
       target_item_id, target_status, anchor_status, target_candidate_ids)
    VALUES
      (${entry.destinationId}, 'local', ${destinationId("hq-graph-request", `${batchId}:${entry.sourceKey}`)},
       ${entry.sourceKey}, ${batchId}, ${map.sourceItemId}, ${Number(source.version)},
       ${entry.sourceChecksum}, ${map.occurrenceLocator ?? entry.sourceKey}, ${map.rawTarget},
       ${map.rawFragment ?? null}, ${map.rawLabel ?? null}, ${map.relationType ?? "link"},
       ${map.targetItemId ?? null}, ${map.targetStatus}, ${map.anchorStatus ?? "none"}, ${candidateIds}::uuid[])
  `;
  return {
    row: await row(tx, "note_relations", entry.destinationId),
    result: "created",
  };
}

async function applyAttachment(tx, entry, context) {
  const map = entry.mapping;
  const bytes = await readVerified(
    context.snapshot,
    entry.sourcePath,
    entry.sourceChecksum,
  );
  if (
    Number(map.byteSize) !== bytes.byteLength ||
    map.blobChecksum !== entry.sourceChecksum
  )
    fail("asset-evidence-mismatch");
  if (context.assetRoot)
    await publishAsset(context.assetRoot, entry.sourceChecksum, bytes);
  else {
    const [existingBlob] =
      await tx`SELECT state, byte_size FROM content_asset_blobs WHERE owner_key='local' AND checksum_sha256=${entry.sourceChecksum}`;
    if (
      existingBlob?.state !== "published" ||
      Number(existingBlob.byte_size) !== bytes.byteLength
    )
      fail("asset-root-required");
  }
  await tx`
    INSERT INTO content_asset_blobs (owner_key, checksum_sha256, byte_size, state, published_at, updated_at)
    VALUES ('local', ${entry.sourceChecksum}, ${bytes.byteLength}, 'published', now(), now())
    ON CONFLICT (owner_key, checksum_sha256) DO UPDATE SET
      byte_size=EXCLUDED.byte_size, state='published', published_at=COALESCE(content_asset_blobs.published_at, now()), updated_at=now()
  `;
  const existing = await row(
    tx,
    "content_item_attachments",
    entry.destinationId,
  );
  if (existing) {
    if (
      String(existing.checksum_sha256).toLowerCase() !== entry.sourceChecksum ||
      Number(existing.byte_size) !== bytes.byteLength
    )
      fail("attachment-destination-mismatch");
    return { row: existing, result: "unchanged" };
  }
  const [reused] = await tx`
      SELECT to_jsonb(a) AS data
      FROM content_item_attachments a
      LEFT JOIN content_item_gallery_occurrences g
        ON g.owner_key='local' AND g.attachment_id=a.id
      WHERE a.owner_key='local' AND a.content_item_id=${map.sourceItemId}
        AND a.checksum_sha256=${entry.sourceChecksum}
        AND (a.position=${Number(map.sourcePosition)}
          OR (g.occurrence_locator=${map.occurrenceLocator}
            AND g.source_checksum_sha256=${map.sourceChecksum}))
      ORDER BY (a.position=${Number(map.sourcePosition)}) DESC
      LIMIT 1`;
  if (reused?.data) return { row: reused.data, result: "unchanged" };
  const mediaType = detectMediaType(bytes);
  await tx`
    INSERT INTO content_item_attachments
      (id, owner_key, content_item_id, source_key, original_reference, detected_media_type,
       checksum_sha256, byte_size, position, caption)
    VALUES
      (${entry.destinationId}, 'local', ${map.sourceItemId}, ${map.sourceKey}, ${map.originalReference},
       ${mediaType}, ${entry.sourceChecksum}, ${bytes.byteLength}, ${Number(map.sourcePosition)}, ${map.caption ?? null})
  `;
  return {
    row: await row(tx, "content_item_attachments", entry.destinationId),
    result: "created",
  };
}

async function applyGallery(tx, entry) {
  const map = entry.mapping;
  const source = await note(tx, map.sourceItemId);
  const existing =
    await tx`SELECT to_jsonb(g) AS data FROM content_item_gallery_occurrences g WHERE g.owner_key='local' AND g.occurrence_key=${map.occurrenceKey}`;
  if (existing[0]) return { row: existing[0].data, result: "unchanged" };
  const [reused] =
    await tx`SELECT to_jsonb(g) AS data FROM content_item_gallery_occurrences g WHERE g.owner_key='local' AND g.content_item_id=${map.sourceItemId} AND g.occurrence_locator=${map.occurrenceLocator} AND g.source_checksum_sha256=${entry.sourceChecksum}`;
  if (reused?.data) return { row: reused.data, result: "unchanged" };
  let attachment = entry.decision === "create" ? entry.attachmentId : null;
  if (attachment) {
    const [planned] =
      await tx`SELECT id FROM content_item_attachments WHERE id=${attachment} AND owner_key='local'`;
    if (!planned) {
      const [linked] =
        await tx`SELECT id FROM content_item_attachments WHERE owner_key='local' AND content_item_id=${map.sourceItemId} AND position=${Number(map.sourcePosition)} AND checksum_sha256=${entry.mapping.blobChecksum}`;
      attachment = linked?.id ?? null;
    }
  }
  await tx`
    INSERT INTO content_item_gallery_occurrences
      (owner_key, occurrence_key, content_item_id, source_version, source_checksum_sha256,
       occurrence_locator, source_position, raw_reference, raw_target, raw_fragment, raw_pipe,
       caption, alt_text, confirmed_width, status, attachment_id)
    VALUES
       ('local', ${map.occurrenceKey}, ${map.sourceItemId}, ${Number(source.version)},
       ${entry.sourceChecksum}, ${map.occurrenceLocator}, ${Number(map.sourcePosition)}, ${map.rawReference},
       ${map.rawTarget ?? null}, ${map.rawFragment ?? null}, ${map.rawPipe ?? null}, ${map.caption ?? null},
       ${map.altText ?? null}, ${map.confirmedWidth ?? null}, ${attachment ? "resolved" : entry.decision === "unresolved" ? "unresolved" : "ambiguous"}, ${attachment})
  `;
  const [result] =
    await tx`SELECT to_jsonb(g) AS data FROM content_item_gallery_occurrences g WHERE g.owner_key='local' AND g.occurrence_key=${map.occurrenceKey}`;
  return { row: result?.data ?? null, result: "created" };
}

function counts(entries) {
  return entries.reduce((result, entry) => {
    result[entry.entryKind] = (result[entry.entryKind] ?? 0) + 1;
    return result;
  }, {});
}

async function currentSnapshot(tx, entry) {
  if (entry.entryKind === "relation")
    return row(tx, "note_relations", entry.destinationId);
  if (entry.entryKind === "attachment") {
    const attachment = await row(
      tx,
      "content_item_attachments",
      entry.destinationId,
    );
    const [gallery] =
      await tx`SELECT to_jsonb(g) AS data FROM content_item_gallery_occurrences g WHERE g.owner_key='local' AND g.attachment_id=${entry.destinationId}`;
    return attachment ? { attachment, gallery: gallery?.data ?? null } : null;
  }
  const [gallery] =
    await tx`SELECT to_jsonb(g) AS data FROM content_item_gallery_occurrences g WHERE g.owner_key='local' AND g.occurrence_key=${entry.mapping.occurrenceKey}`;
  return gallery?.data ?? null;
}

async function verifyPlanSources(reviewed, snapshot) {
  const verified = new Map();
  for (const entry of reviewed.entries) {
    if (entry.decision !== "create") continue;
    if (verified.has(entry.sourcePath)) {
      if (verified.get(entry.sourcePath) !== entry.sourceChecksum)
        fail("conflicting-source-checksums");
      continue;
    }
    await readVerified(snapshot, entry.sourcePath, entry.sourceChecksum);
    verified.set(entry.sourcePath, entry.sourceChecksum);
  }
  return verified;
}

export async function rehearseHqGraphMigration(
  sql,
  plan,
  { snapshot, assetRoot = null } = {},
) {
  const reviewed = validateHqGraphPlan(plan);
  await verifyPlanSources(reviewed, snapshot);
  return sql.begin("read only", async (tx) => {
    const ids = new Set(
      reviewed.entries
        .filter((e) => e.decision === "create")
        .flatMap((e) => [e.mapping.sourceItemId, e.mapping.targetItemId])
        .filter(Boolean),
    );
    if (ids.size) {
      const present =
        await tx`SELECT id FROM content_items WHERE owner_key='local' AND id=ANY(${[...ids]}::uuid[])`;
      if (present.length !== ids.size) fail("graph-source-note-missing");
    }
    for (const entry of reviewed.entries) {
      if (entry.entryKind === "attachment" && !assetRoot) {
        const [blob] =
          await tx`SELECT state, byte_size FROM content_asset_blobs WHERE owner_key='local' AND checksum_sha256=${entry.sourceChecksum}`;
        if (
          blob?.state !== "published" ||
          Number(blob.byte_size) !== Number(entry.mapping.byteSize)
        )
          fail("asset-root-required");
      }
    }
    return {
      mode: "rehearsed",
      batchId: reviewed.batchId,
      counts: counts(reviewed.entries),
    };
  });
}

export async function applyHqGraphMigration(
  sql,
  plan,
  { snapshot, assetRoot = null } = {},
) {
  const reviewed = validateHqGraphPlan(plan);
  const contract = reviewed.contract;
  const batchId = reviewed.batchId;
  await verifyPlanSources(reviewed, snapshot);
  return sql.begin("isolation level serializable", async (tx) => {
    const [batch] = await tx`
      INSERT INTO hq_graph_migration_batches (id, source_fingerprint, manifest_checksum, plan_checksum, expected_counts)
      VALUES (${batchId}, ${contract.sourceFingerprint}, ${contract.manifestChecksum}, ${contract.planChecksum}, ${tx.json(counts(reviewed.entries))})
      ON CONFLICT (id) DO UPDATE SET updated_at=now() RETURNING *
    `;
    if (
      batch.source_fingerprint !== contract.sourceFingerprint ||
      batch.manifest_checksum !== contract.manifestChecksum ||
      batch.plan_checksum !== contract.planChecksum
    )
      fail("hq-graph-batch-plan-mismatch");
    if (batch.state === "applied")
      return { mode: "replay", batchId, counts: batch.actual_counts };
    for (const entry of reviewed.entries) {
      await tx`
        INSERT INTO hq_graph_migration_entries
          (id, batch_id, sequence, source_key, source_path, source_checksum, entry_kind, destination_id, decision, mapping)
        VALUES (${destinationId("hq-graph-entry", `${batchId}:${entry.entryKind}:${entry.sourceKey}`)}, ${batchId}, ${entry.sequence}, ${entry.sourceKey}, ${entry.sourcePath}, ${entry.sourceChecksum}, ${entry.entryKind}, ${entry.destinationId ?? null}, ${entry.decision}, ${tx.json(stripUndefined(entry.mapping))})
        ON CONFLICT (batch_id, source_key, entry_kind) DO NOTHING
      `;
    }
    const countsOut = {};
    for (const entry of reviewed.entries) {
      const [ledger] =
        await tx`SELECT * FROM hq_graph_migration_entries WHERE batch_id=${batchId} AND source_key=${entry.sourceKey} AND entry_kind=${entry.entryKind} FOR UPDATE`;
      if (
        !ledger ||
        ledger.source_path !== entry.sourcePath ||
        ledger.source_checksum !== entry.sourceChecksum ||
        canonicalJson(ledger.mapping) !==
          canonicalJson(stripUndefined(entry.mapping))
      )
        fail("hq-graph-entry-plan-mismatch");
      if (["committed", "unchanged", "unresolved"].includes(ledger.status)) {
        countsOut[entry.entryKind] = (countsOut[entry.entryKind] ?? 0) + 1;
        continue;
      }
      let result;
      if (entry.decision === "unresolved" || entry.decision === "skip")
        result = {
          row: null,
          result: "unresolved",
          reason: entry.reasonCode ?? "review-required",
        };
      else if (entry.entryKind === "relation")
        result = await applyRelation(tx, entry, batchId);
      else if (entry.entryKind === "attachment")
        result = await applyAttachment(tx, entry, { snapshot, assetRoot });
      else {
        const attachment = reviewed.entries.find(
          (candidate) =>
            candidate.entryKind === "attachment" &&
            candidate.sourceKey ===
              entry.sourceKey.replace(/^gallery:/u, "attachment:"),
        );
        result = await applyGallery(tx, {
          ...entry,
          attachmentId: attachment?.destinationId ?? null,
        });
      }
      const status = result.result === "created" ? "committed" : result.result;
      const after =
        entry.entryKind === "attachment"
          ? await currentSnapshot(tx, entry)
          : result.row;
      await tx`
        UPDATE hq_graph_migration_entries
        SET status=${status}, after_snapshot=${after ? tx.json(after) : null}, reason_code=${result.reason ?? null}, receipt_checksum=${checksum({ batchId, sequence: entry.sequence, status, after })}, updated_at=now()
        WHERE id=${ledger.id}
      `;
      countsOut[entry.entryKind] = (countsOut[entry.entryKind] ?? 0) + 1;
    }
    // A gallery row is inserted after its attachment. Capture the complete
    // attachment+gallery snapshot so rollback does not treat our own linked
    // occurrence as an owner edit.
    for (const entry of reviewed.entries.filter(
      (item) => item.entryKind === "attachment" && item.decision === "create",
    )) {
      const [ledger] =
        await tx`SELECT id FROM hq_graph_migration_entries WHERE batch_id=${batchId} AND source_key=${entry.sourceKey} AND entry_kind='attachment'`;
      const after = await currentSnapshot(tx, entry);
      if (ledger)
        await tx`UPDATE hq_graph_migration_entries SET after_snapshot=${after ? tx.json(after) : null}, receipt_checksum=${checksum({ batchId, sequence: entry.sequence, status: "committed", after })}, updated_at=now() WHERE id=${ledger.id}`;
    }
    await tx`UPDATE hq_graph_migration_batches SET state='applied', actual_counts=${tx.json(countsOut)}, applied_at=now(), updated_at=now() WHERE id=${batchId}`;
    return { mode: "applied", batchId, counts: countsOut };
  });
}

export async function rollbackHqGraphMigration(sql, batchId) {
  if (!UUID.test(batchId ?? "")) fail("invalid-batch-id");
  return sql.begin("isolation level serializable", async (tx) => {
    const [batch] =
      await tx`SELECT * FROM hq_graph_migration_batches WHERE id=${batchId} FOR UPDATE`;
    if (!batch) fail("hq-graph-batch-not-found");
    if (batch.state === "rolled_back") return { mode: "replay", batchId };
    const rawEntries =
      await tx`SELECT * FROM hq_graph_migration_entries WHERE batch_id=${batchId} AND status='committed' ORDER BY sequence DESC FOR UPDATE`;
    const entries = rawEntries.map((entry) => ({
      ...entry,
      entryKind: entry.entry_kind,
      destinationId: entry.destination_id,
      sourceKey: entry.source_key,
      mapping: entry.mapping ?? {},
    }));
    const changed = [];
    for (const entry of entries) {
      const current = await currentSnapshot(tx, entry);
      if (canonicalJson(current) !== canonicalJson(entry.after_snapshot))
        changed.push(entry.source_key);
    }
    if (changed.length) {
      await tx`UPDATE hq_graph_migration_batches SET state='blocked', updated_at=now() WHERE id=${batchId}`;
      return { mode: "needs-review", batchId, changed };
    }
    for (const entry of entries) {
      if (entry.entry_kind === "relation")
        await tx`DELETE FROM note_relations WHERE id=${entry.destination_id} AND owner_key='local'`;
      if (entry.entry_kind === "gallery")
        await tx`DELETE FROM content_item_gallery_occurrences WHERE owner_key='local' AND occurrence_key=${entry.mapping.occurrenceKey}`;
      if (entry.entry_kind === "attachment")
        await tx`DELETE FROM content_item_attachments WHERE id=${entry.destination_id} AND owner_key='local'`;
      await tx`UPDATE hq_graph_migration_entries SET status='rolled_back', updated_at=now() WHERE id=${entry.id}`;
    }
    await tx`UPDATE hq_graph_migration_batches SET state='rolled_back', rolled_back_at=now(), updated_at=now() WHERE id=${batchId}`;
    return { mode: "rolled-back", batchId, entries: entries.length };
  });
}
