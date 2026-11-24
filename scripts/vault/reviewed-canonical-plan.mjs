import { createHash } from "node:crypto";
import { prepareVaultImportPlan } from "./preflight.mjs";
import { canonicalJson } from "../m20-canonical-json.mjs";

const RELATIVE = /^(?!\/)(?![A-Za-z]:)[^\\\0]+$/;
const HASH = /^[0-9a-f]{64}$/i;
const MAX_REVIEWED_FILES = 64;
const MAX_REVIEWED_BYTES = 128 * 1024 * 1024;

export class ReviewedCanonicalPlanError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function fail(code) {
  throw new ReviewedCanonicalPlanError(code);
}

function checksum(value) {
  return createHash("sha256")
    .update(canonicalJson(value), "utf8")
    .digest("hex");
}

function validateSelection(selection) {
  if (!Array.isArray(selection) || !selection.length || selection.length > 32)
    fail("invalid-selection");
  const normalized = selection.map((value) => {
    if (
      typeof value !== "string" ||
      !RELATIVE.test(value) ||
      value
        .split("/")
        .some((part) => part === "" || part === "." || part === "..")
    )
      fail("invalid-selection-path");
    return value;
  });
  if (new Set(normalized).size !== normalized.length)
    fail("duplicate-selection");
  return normalized.sort();
}

/**
 * Revalidates an approved private dry-run against the same snapshot and emits
 * a provider-neutral canonical plan. It intentionally does not return a
 * SyntheticImportPlan: synthetic-only writer contracts remain unchanged, and
 * no database or workspace mutation is authorized by this module.
 */
export async function prepareReviewedCanonicalPlan(input) {
  const selection = validateSelection(input?.selection);
  const manifestBytes = input?.manifestBytes;
  if (
    (!Buffer.isBuffer(manifestBytes) && typeof manifestBytes !== "string") ||
    Buffer.byteLength(manifestBytes) > 16 * 1024 * 1024
  )
    fail("invalid-reviewed-manifest");
  const manifest = JSON.parse(manifestBytes.toString());
  const declared = manifest?.source?.files;
  if (
    !Array.isArray(declared) ||
    declared.length > MAX_REVIEWED_FILES ||
    declared.some(
      (file) => !Number.isSafeInteger(file?.size) || file.size < 0,
    ) ||
    declared.reduce((bytes, file) => bytes + file.size, 0) > MAX_REVIEWED_BYTES
  )
    fail("reviewed-source-closure-limit");
  const preflight = await prepareVaultImportPlan(input);
  const selected = new Set(selection);
  // A pilot manifest records the verified source closure separately from the
  // explicit root project selection. Include that closure in the review plan
  // so linked notes and supported attachment occurrences are admitted without
  // allowing the caller to broaden the snapshot implicitly. Generic dry-run
  // manifests have no closure and retain root-only selection semantics.
  const closure = manifest.review?.closure;
  const closurePaths = Array.isArray(closure)
    ? new Set(
        closure.map((item) => {
          if (
            !item ||
            typeof item.relative !== "string" ||
            !RELATIVE.test(item.relative) ||
            item.relative
              .split("/")
              .some((part) => part === "" || part === "." || part === "..")
          )
            fail("invalid-review-closure");
          return item.relative;
        }),
      )
    : selected;
  if (!selection.every((sourcePath) => closurePaths.has(sourcePath)))
    fail("selection-not-in-approved-closure");
  const files = preflight.files.filter((file) =>
    closurePaths.has(file.sourcePath),
  );
  if (!files.length) fail("selection-not-in-approved-manifest");
  if (!files.some((file) => selected.has(file.sourcePath)))
    fail("selection-not-in-approved-manifest");
  const entries = [];
  const seenSourceKeys = new Set();
  for (const file of files) {
    for (const record of file.records) {
      if (!record?.key || !record.sourcePath) fail("invalid-canonical-record");
      const kind =
        record.kind === "task"
          ? "quest"
          : record.destination?.type === "project"
            ? "project"
            : record.kind;
      if (!["project", "quest", "note"].includes(kind)) continue;
      if (seenSourceKeys.has(record.key)) fail("duplicate-canonical-key");
      seenSourceKeys.add(record.key);
      entries.push({
        sourceKey: record.key,
        entryKind: kind,
        sourcePath: file.sourcePath,
        sourceChecksum: file.sha256,
        occurrenceLocator: record.occurrenceLocator ?? null,
        decision: record.status === "unresolved" ? "unresolved" : "create",
        mapping: {
          identity: record.identity ?? null,
          destination: record.destination ?? null,
        },
      });
    }
    for (const attachment of file.attachmentRefs) {
      if (!attachment.sourceKey || !HASH.test(file.sha256))
        fail("invalid-canonical-attachment");
      const attachmentKey = `${attachment.sourceKey}:attachment:${attachment.occurrenceLocator}`;
      if (seenSourceKeys.has(attachmentKey)) fail("duplicate-canonical-key");
      seenSourceKeys.add(attachmentKey);
      entries.push({
        sourceKey: attachmentKey,
        entryKind: "attachment",
        sourcePath: file.sourcePath,
        sourceChecksum: file.sha256,
        occurrenceLocator: attachment.occurrenceLocator,
        decision:
          attachment.delivery?.kind === "managed" ? "create" : "unresolved",
        mapping: {
          ownerSourceKey: attachment.sourceKey,
          blobPath: attachment.sourcePath,
          blobChecksum: attachment.sha256 ?? null,
          byteSize: attachment.size ?? null,
        },
      });
    }
  }
  if (!entries.length) fail("selection-has-no-canonical-records");
  if (entries.length > 64) fail("reviewed-entry-limit");
  entries.sort((left, right) => left.sourceKey.localeCompare(right.sourceKey));
  const contract = {
    ...preflight.contract,
    selection,
    selectionFingerprint: checksum(selection),
  };
  const sourceClosure = files.map(({ sourcePath, size, sha256 }) => ({
    sourcePath,
    size,
    sha256,
  }));
  const planChecksum = checksum({
    contract,
    entries,
    sourceClosure,
  });
  return {
    status: "review-required",
    writerAuthorized: false,
    contract: { ...contract, planChecksum },
    report: preflight.report,
    entries,
    sourceClosure,
    planChecksum,
    revalidateBeforeWrite: true,
    syntheticWriterCompatible: false,
    fileCount: preflight.files.length,
  };
}
