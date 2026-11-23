import { createHash } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { TextDecoder } from "node:util";

const TOOL = "momentum-vault-dry-run";
const SCHEMA_VERSION = 1;
const MAX_RAW_MARKDOWN_BYTES = 8 * 1024 * 1024;
const MAX_RAW_PLAN_BYTES = 32 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
const DEFAULT_ASSET_BYTES = 50 * 1024 * 1024;
const MAX_ASSET_BYTES = 512 * 1024 * 1024;
const MAX_EMBED_RECONCILIATION = 256;
const EXCLUDED = new Set([
  ".obsidian",
  ".git",
  ".trash",
  "trash",
  ".cache",
  "cache",
  "node_modules",
  "__pycache__",
]);

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const keyText = (value) =>
  String(value ?? "")
    .normalize("NFC")
    .replaceAll("\\", "/")
    .replace(/^\/+/, "")
    .replace(/\/{2,}/g, "/")
    .toLocaleLowerCase("en-US");

export class VaultPreflightError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function fail(code) {
  throw new VaultPreflightError(code);
}

function sha(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function sameFile(first, second) {
  return (
    second?.isFile() &&
    first.dev === second.dev &&
    first.ino === second.ino &&
    first.size === second.size &&
    first.mtimeMs === second.mtimeMs &&
    first.ctimeMs === second.ctimeMs &&
    first.nlink === second.nlink
  );
}

function sameDirectory(first, second) {
  return (
    second?.isDirectory() &&
    first.dev === second.dev &&
    first.ino === second.ino &&
    first.mtimeMs === second.mtimeMs &&
    first.ctimeMs === second.ctimeMs
  );
}

async function assertNoSymlinkAncestors(target) {
  const parsed = path.parse(target);
  let current = parsed.root;
  for (const segment of target
    .slice(parsed.root.length)
    .split(path.sep)
    .filter(Boolean)) {
    current = path.join(current, segment);
    try {
      if ((await fs.lstat(current)).isSymbolicLink())
        fail("symlink-path-ancestor");
    } catch (error) {
      if (error?.code === "ENOENT") break;
      if (error?.code === "symlink-path-ancestor") throw error;
      fail("path-unreadable");
    }
  }
}

function relativePath(value) {
  if (
    typeof value !== "string" ||
    !value ||
    value.includes("\\") ||
    value.includes("\u0000") ||
    value.startsWith("/") ||
    /^[A-Za-z]:/.test(value)
  )
    fail("invalid-source-path");
  const normalized = path.posix.normalize(value);
  if (
    normalized !== value ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../")
  )
    fail("invalid-source-path");
  return normalized;
}

function extensionFor(sourcePath) {
  return (
    path.posix.extname(sourcePath).slice(1).toLocaleLowerCase("en-US") ||
    "[none]"
  );
}

async function hashFile(filename, decodeText, retainBudget = Infinity) {
  const before = await fs.lstat(filename).catch(() => null);
  if (!before?.isFile() || before.isSymbolicLink() || before.nlink > 1)
    fail(before?.nlink > 1 ? "source-hardlink" : "source-not-regular-file");
  if (decodeText && before.size > MAX_RAW_MARKDOWN_BYTES)
    fail("raw-markdown-size-limit");
  if (decodeText && before.size > retainBudget) fail("raw-plan-size-limit");

  const hash = createHash("sha256");
  const decoder = decodeText ? new TextDecoder("utf-8", { fatal: true }) : null;
  const chunks = [];
  let bytes = 0;
  let validUtf8 = true;
  let handle;
  try {
    handle = await fs.open(
      filename,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
    );
    if (!sameFile(before, await handle.stat()))
      fail("source-changed-during-read");
    const stream = handle.createReadStream({ autoClose: false });
    for await (const chunk of stream) {
      hash.update(chunk);
      bytes += chunk.length;
      if (decoder && validUtf8 && bytes <= MAX_RAW_MARKDOWN_BYTES) {
        try {
          chunks.push(decoder.decode(chunk, { stream: true }));
        } catch {
          validUtf8 = false;
        }
      }
    }
    if (decoder && validUtf8) {
      try {
        if (bytes <= MAX_RAW_MARKDOWN_BYTES) chunks.push(decoder.decode());
        else decoder.decode();
      } catch {
        validUtf8 = false;
      }
    }
  } catch (error) {
    if (error?.code === "source-changed-during-read") throw error;
    fail("source-unreadable");
  } finally {
    await handle?.close();
  }
  const after = await fs.lstat(filename).catch(() => null);
  if (!sameFile(before, after) || bytes !== before.size)
    fail("source-changed-during-read");
  return {
    size: bytes,
    sha256: hash.digest("hex"),
    text:
      decoder && validUtf8 && bytes <= MAX_RAW_MARKDOWN_BYTES
        ? chunks.join("")
        : null,
    analysisIssue: !decoder
      ? null
      : bytes > MAX_RAW_MARKDOWN_BYTES
        ? "markdown-analysis-size-limit"
        : validUtf8
          ? null
          : "invalid-markdown-utf8",
  };
}

async function collectSnapshot(snapshot, rawPaths, maxRawPlanBytes) {
  const files = [];
  const excluded = [];
  let retainedBytes = 0;
  const rel = (filename) =>
    path.relative(snapshot, filename).split(path.sep).join("/");

  async function visit(directory) {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    entries.sort((a, b) =>
      cmp(a.name.normalize("NFC"), b.name.normalize("NFC")),
    );
    for (const entry of entries) {
      const filename = path.join(directory, entry.name);
      const sourcePath = rel(filename);
      if (entry.isSymbolicLink()) {
        excluded.push({ path: sourcePath, reason: "symlink" });
        continue;
      }
      if (entry.isDirectory()) {
        const reason =
          EXCLUDED.has(entry.name.toLocaleLowerCase("en-US")) ||
          entry.name.startsWith(".")
            ? "excluded-directory"
            : null;
        if (reason) {
          excluded.push({ path: sourcePath, reason });
          continue;
        }
        await visit(filename);
        continue;
      }
      if (!entry.isFile()) fail("source-not-regular-file");
      const extension = extensionFor(sourcePath);
      const retainRaw =
        rawPaths.has(sourcePath) && ["md", "markdown"].includes(extension);
      const hashed = await hashFile(
        filename,
        retainRaw,
        maxRawPlanBytes - retainedBytes,
      );
      if (retainRaw && hashed.text !== null) retainedBytes += hashed.size;
      files.push({
        path: sourcePath,
        lookupPath: keyText(sourcePath),
        size: hashed.size,
        sha256: hashed.sha256,
        extension,
        text: hashed.text,
        analysisIssue: hashed.analysisIssue,
      });
    }
  }

  await visit(snapshot);
  files.sort((a, b) => cmp(a.lookupPath, b.lookupPath) || cmp(a.path, b.path));
  excluded.sort(
    (a, b) => cmp(keyText(a.path), keyText(b.path)) || cmp(a.reason, b.reason),
  );
  return { files, excluded, retainedBytes };
}

function sourceFingerprint(files, excluded) {
  return sha(
    Buffer.from(
      [
        ...files.map(
          (file) => `file\t${file.lookupPath}\t${file.sha256}\t${file.size}`,
        ),
        ...excluded.map(
          (entry) => `excluded\t${keyText(entry.path)}\t${entry.reason}`,
        ),
      ]
        .sort()
        .join("\n"),
      "utf8",
    ),
  );
}

function stableJson(value) {
  return JSON.stringify(value);
}

function validateHash(value, code) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/i.test(value)) fail(code);
}

function validateEmbedMetadata(attachment) {
  if (!attachment || typeof attachment !== "object")
    fail("invalid-dry-run-attachment");
  if (typeof attachment.sourceKey !== "string" || !attachment.sourceKey)
    fail("invalid-dry-run-attachment");
  if (
    typeof attachment.occurrenceLocator !== "string" ||
    !/^line:\d+:\d+$/.test(attachment.occurrenceLocator)
  )
    fail("invalid-dry-run-attachment-occurrence");
  if (
    typeof attachment.sourceChecksum !== "string" ||
    !/^[a-f0-9]{64}$/i.test(attachment.sourceChecksum)
  )
    fail("invalid-dry-run-attachment-source-checksum");
  if (
    attachment.status !== "hashed" &&
    attachment.status !== "unresolved" &&
    attachment.status !== "ambiguous" &&
    attachment.status !== "missing"
  )
    fail("invalid-dry-run-attachment-status");
  if (attachment.sha256 !== null && attachment.sha256 !== undefined)
    validateHash(attachment.sha256, "invalid-dry-run-attachment-checksum");
  if (
    attachment.size !== null &&
    attachment.size !== undefined &&
    (!Number.isSafeInteger(attachment.size) || attachment.size < 0)
  )
    fail("invalid-dry-run-attachment-size");
  if (
    attachment.position !== undefined &&
    (!Number.isSafeInteger(attachment.position) || attachment.position < 1)
  )
    fail("invalid-dry-run-attachment-position");
  if (
    attachment.displayWidthPx !== null &&
    attachment.displayWidthPx !== undefined &&
    (!Number.isSafeInteger(attachment.displayWidthPx) ||
      attachment.displayWidthPx < 1 ||
      attachment.displayWidthPx > 8192)
  )
    fail("invalid-dry-run-attachment-width");
  if (
    attachment.status === "hashed" &&
    (typeof attachment.sha256 !== "string" ||
      !Number.isSafeInteger(attachment.size) ||
      attachment.size < 0)
  )
    fail("invalid-dry-run-attachment-verification");
  for (const field of [
    "rawReference",
    "rawTarget",
    "rawFragment",
    "rawLabel",
    "rawPipe",
    "altText",
    "caption",
    "sourcePath",
  ]) {
    if (
      attachment[field] !== null &&
      attachment[field] !== undefined &&
      typeof attachment[field] !== "string"
    )
      fail("invalid-dry-run-attachment-metadata");
  }
}

function validateReplacementProposals(value) {
  if (value === undefined) return;
  if (
    !value ||
    !Array.isArray(value.unchanged) ||
    !Array.isArray(value.replacements) ||
    !Array.isArray(value.review) ||
    value.unchanged.length + value.replacements.length + value.review.length >
      MAX_EMBED_RECONCILIATION
  )
    fail("invalid-attachment-reconciliation");
  if (value.truncated !== true && value.truncated !== false)
    fail("invalid-attachment-reconciliation");
}

function verifyAttachmentSource(attachment, files) {
  if (attachment.status !== "hashed") return;
  const sourcePath = relativePath(attachment.sourcePath);
  const file = files.find((candidate) => candidate.path === sourcePath);
  if (!file) fail("attachment-source-not-in-snapshot");
  if (file.size !== attachment.size || file.sha256 !== attachment.sha256)
    fail("attachment-checksum-mismatch");
}

function validateManifest(manifest) {
  if (
    !manifest ||
    manifest.schemaVersion !== SCHEMA_VERSION ||
    manifest.tool !== TOOL ||
    typeof manifest.batch?.id !== "string" ||
    !manifest.source ||
    !Array.isArray(manifest.source.files) ||
    !Array.isArray(manifest.source.exclusions) ||
    !Array.isArray(manifest.records) ||
    !Array.isArray(manifest.relationships) ||
    !Array.isArray(manifest.attachments)
  )
    fail("invalid-dry-run-contract");
  validateHash(manifest.source.fingerprint, "invalid-source-fingerprint");
  for (const attachment of manifest.attachments)
    validateEmbedMetadata(attachment);
  validateReplacementProposals(manifest.replacementProposals);
  const seen = new Set();
  for (const file of manifest.source.files) {
    const sourcePath = relativePath(file?.path);
    if (seen.has(sourcePath)) fail("duplicate-source-path");
    seen.add(sourcePath);
    if (file.lookupPath !== keyText(sourcePath)) fail("invalid-source-lookup");
    if (!Number.isSafeInteger(file.size) || file.size < 0)
      fail("invalid-source-size");
    validateHash(file.sha256, "invalid-source-checksum");
    if (typeof file.extension !== "string") fail("invalid-source-extension");
  }
  for (const exclusion of manifest.source.exclusions) {
    relativePath(exclusion?.path);
    if (typeof exclusion.reason !== "string" || !exclusion.reason)
      fail("invalid-source-exclusion");
  }
  return { sourcePaths: seen };
}

function compareSourceIdentity(expected, actual) {
  const expectedFiles = expected.files.map((file) => ({
    path: relativePath(file.path),
    lookupPath: file.lookupPath,
    size: file.size,
    sha256: file.sha256,
    extension: file.extension,
  }));
  const actualFiles = actual.files.map(
    ({ path: sourcePath, lookupPath, size, sha256, extension }) => ({
      path: sourcePath,
      lookupPath,
      size,
      sha256,
      extension,
    }),
  );
  if (stableJson(expectedFiles) !== stableJson(actualFiles))
    fail("snapshot-file-identity-changed");
  if (stableJson(expected.exclusions) !== stableJson(actual.excluded))
    fail("snapshot-exclusion-identity-changed");
}

function compareApprovedSnapshot(manifest, approvedSnapshot, snapshotRealpath) {
  if (
    !approvedSnapshot ||
    approvedSnapshot.fingerprint !== manifest.source.fingerprint ||
    !Array.isArray(approvedSnapshot.files) ||
    !Array.isArray(approvedSnapshot.exclusions)
  )
    fail("approved-snapshot-mismatch");
  compareSourceIdentity(manifest.source, {
    files: approvedSnapshot.files,
    excluded: approvedSnapshot.exclusions,
  });
  if (approvedSnapshot.path) {
    if (typeof approvedSnapshot.path !== "string")
      fail("approved-snapshot-mismatch");
    return fs
      .realpath(approvedSnapshot.path)
      .then((approvedPath) => {
        if (path.resolve(approvedPath) !== path.resolve(snapshotRealpath))
          fail("approved-snapshot-path-mismatch");
      })
      .catch((error) => {
        if (error?.code === "approved-snapshot-path-mismatch") throw error;
        fail("approved-snapshot-mismatch");
      });
  }
}

function occurrenceOrder(value) {
  const match = /^line:(\d+):(\d+)$/.exec(value ?? "");
  return match
    ? [Number(match[1]), Number(match[2])]
    : [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
}

function compareOccurrences(first, second) {
  const [firstLine, firstColumn] = occurrenceOrder(first.occurrenceLocator);
  const [secondLine, secondColumn] = occurrenceOrder(second.occurrenceLocator);
  return firstLine - secondLine || firstColumn - secondColumn;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * Validate a private dry-run manifest against an approved fixture snapshot and
 * return a bounded read-only plan. This function never writes files, assets,
 * database rows, or an import ledger.
 *
 * @param {{snapshot: string, manifestBytes: Buffer|string, manifestChecksum: string, approvedSnapshot: object}} input
 */
export async function prepareVaultImportPlan(input) {
  if (!input || typeof input.snapshot !== "string") fail("invalid-snapshot");
  if (!(
    Buffer.isBuffer(input.manifestBytes) ||
    typeof input.manifestBytes === "string"
  ))
    fail("invalid-manifest-bytes");
  validateHash(input.manifestChecksum, "invalid-manifest-checksum");
  const maxRawPlanBytes = input.maxRawPlanBytes ?? MAX_RAW_PLAN_BYTES;
  const maxAssetBytes = input.maxAssetBytes ?? DEFAULT_ASSET_BYTES;
  if (
    !Number.isSafeInteger(maxAssetBytes) ||
    maxAssetBytes < 1 ||
    maxAssetBytes > MAX_ASSET_BYTES
  )
    fail("invalid-asset-limit");
  if (
    !Number.isSafeInteger(maxRawPlanBytes) ||
    maxRawPlanBytes < 0 ||
    maxRawPlanBytes > MAX_RAW_PLAN_BYTES
  )
    fail("invalid-raw-plan-limit");
  const manifestByteLength = Buffer.isBuffer(input.manifestBytes)
    ? input.manifestBytes.length
    : Buffer.byteLength(input.manifestBytes, "utf8");
  if (manifestByteLength > MAX_MANIFEST_BYTES) fail("manifest-size-limit");
  const manifestBytes = Buffer.isBuffer(input.manifestBytes)
    ? input.manifestBytes
    : Buffer.from(input.manifestBytes, "utf8");
  if (sha(manifestBytes) !== input.manifestChecksum)
    fail("manifest-checksum-mismatch");
  let manifest;
  try {
    manifest = JSON.parse(manifestBytes.toString("utf8"));
  } catch {
    fail("invalid-manifest-json");
  }
  validateManifest(manifest);

  const snapshot = path.resolve(input.snapshot);
  await assertNoSymlinkAncestors(snapshot);
  const snapshotStat = await fs.lstat(snapshot).catch(() => null);
  if (!snapshotStat?.isDirectory() || snapshotStat.isSymbolicLink())
    fail("snapshot-not-directory");
  const snapshotRealpath = await fs.realpath(snapshot);
  await compareApprovedSnapshot(
    manifest,
    input.approvedSnapshot,
    snapshotRealpath,
  );
  const rawPaths = new Set(
    manifest.source.files
      .filter(({ path: sourcePath }) =>
        manifest.records.some(
          (record) =>
            record?.kind === "note" &&
            typeof record.sourcePath === "string" &&
            relativePath(record.sourcePath) === relativePath(sourcePath),
        ),
      )
      .map(({ path: sourcePath }) => relativePath(sourcePath)),
  );
  const collected = await collectSnapshot(snapshot, rawPaths, maxRawPlanBytes);
  compareSourceIdentity(manifest.source, collected);
  if (
    sourceFingerprint(collected.files, collected.excluded) !==
    manifest.source.fingerprint
  )
    fail("snapshot-fingerprint-mismatch");
  if (!sameDirectory(snapshotStat, await fs.lstat(snapshot)))
    fail("snapshot-changed-during-read");
  for (const attachment of manifest.attachments)
    verifyAttachmentSource(attachment, collected.files);

  const recordsByPath = new Map();
  const sourcePathByKey = new Map();
  for (const record of manifest.records) {
    if (
      !record ||
      typeof record.sourcePath !== "string" ||
      typeof record.key !== "string"
    )
      fail("invalid-dry-run-record");
    const sourcePath = relativePath(record.sourcePath);
    if (!manifest.source.files.some((file) => file.path === sourcePath))
      fail("record-source-not-in-snapshot");
    const records = recordsByPath.get(sourcePath) ?? [];
    records.push(clone(record));
    recordsByPath.set(sourcePath, records);
    sourcePathByKey.set(record.key, sourcePath);
  }

  const attachmentsByPath = new Map();
  for (const attachment of manifest.attachments) {
    validateEmbedMetadata(attachment);
    const sourcePath = sourcePathByKey.get(attachment.sourceKey);
    if (!sourcePath) fail("attachment-source-not-in-snapshot");
    const refs = attachmentsByPath.get(sourcePath) ?? [];
    refs.push(clone(attachment));
    attachmentsByPath.set(sourcePath, refs);
  }

  const files = collected.files.map((file) => {
    const records = (recordsByPath.get(file.path) ?? []).sort((a, b) =>
      cmp(a.key, b.key),
    );
    const attachmentRefs = (attachmentsByPath.get(file.path) ?? [])
      .sort(compareOccurrences)
      .map((attachment) => ({
        ...attachment,
        delivery:
          attachment.status !== "hashed"
            ? { kind: "reference-only", reason: attachment.status }
            : attachment.size > maxAssetBytes
              ? { kind: "reference-only", reason: "asset-size-limit" }
              : { kind: "managed" },
      }));
    if (["md", "markdown"].includes(file.extension)) {
      if (records.length && file.text === null)
        fail(
          file.analysisIssue === "markdown-analysis-size-limit"
            ? "raw-markdown-size-limit"
            : "raw-markdown-unavailable",
        );
      if (file.text !== null) {
        if (Buffer.byteLength(file.text, "utf8") !== file.size)
          fail("raw-markdown-byte-mismatch");
      }
    }
    return {
      sourcePath: file.path,
      lookupPath: file.lookupPath,
      size: file.size,
      sha256: file.sha256,
      extension: file.extension,
      rawMarkdown: ["md", "markdown"].includes(file.extension)
        ? file.text
        : null,
      records,
      attachmentRefs,
    };
  });

  return {
    contract: {
      schemaVersion: manifest.schemaVersion,
      tool: manifest.tool,
      batchId: manifest.batch.id,
      manifestChecksum: input.manifestChecksum,
      sourceFingerprint: manifest.source.fingerprint,
      maxAssetBytes,
    },
    report: {
      status: "ready",
      files: files.length,
      records: manifest.records.length,
      markdownSources: files.filter((file) => file.rawMarkdown !== null).length,
      rawMarkdownBytes: collected.retainedBytes,
      attachments: manifest.attachments.length,
      unresolved: Array.isArray(manifest.unresolved)
        ? manifest.unresolved.length
        : 0,
    },
    files,
    replacementProposals: clone(
      manifest.replacementProposals ?? {
        unchanged: [],
        replacements: [],
        review: [],
        truncated: false,
      },
    ),
  };
}
