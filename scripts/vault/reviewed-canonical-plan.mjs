import { createHash } from "node:crypto";
import { prepareVaultImportPlan, VaultPreflightError } from "./preflight.mjs";

const RELATIVE = /^(?!\/)(?![A-Za-z]:)(?!.*(?:^|\/)\.\.\/?)[^\\\0]+$/;
const HASH = /^[0-9a-f]{64}$/i;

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
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

function validateSelection(selection) {
  if (!Array.isArray(selection) || !selection.length || selection.length > 32)
    fail("invalid-selection");
  const normalized = selection.map((value) => {
    if (typeof value !== "string" || !RELATIVE.test(value))
      fail("invalid-selection-path");
    return value.replaceAll("\\", "/");
  });
  if (new Set(normalized).size !== normalized.length)
    fail("duplicate-selection");
  return normalized;
}

/**
 * Revalidates an approved private dry-run against the same snapshot and emits
 * a provider-neutral canonical plan. It intentionally does not return a
 * SyntheticImportPlan: synthetic-only writer contracts remain unchanged, and
 * no database or workspace mutation is authorized by this module.
 */
export async function prepareReviewedCanonicalPlan(input) {
  const selection = validateSelection(input?.selection);
  let preflight;
  try {
    preflight = await prepareVaultImportPlan(input);
  } catch (error) {
    if (error instanceof VaultPreflightError) throw error;
    throw error;
  }
  const selected = new Set(selection);
  const files = preflight.files.filter((file) => selected.has(file.sourcePath));
  if (files.length !== selection.length)
    fail("selection-not-in-approved-manifest");
  const fileByPath = new Map(
    preflight.files.map((file) => [file.sourcePath, file]),
  );
  const entries = [];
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
      entries.push({
        sourceKey: attachment.sourceKey,
        entryKind: "attachment",
        sourcePath: file.sourcePath,
        sourceChecksum: file.sha256,
        occurrenceLocator: attachment.occurrenceLocator,
        decision:
          attachment.delivery?.kind === "managed" ? "create" : "unresolved",
        mapping: {
          blobPath: attachment.sourcePath,
          blobChecksum: attachment.sha256 ?? null,
          byteSize: attachment.size ?? null,
        },
      });
    }
  }
  if (!entries.length) fail("selection-has-no-canonical-records");
  entries.sort((left, right) => left.sourceKey.localeCompare(right.sourceKey));
  return {
    status: "review-required",
    writerAuthorized: false,
    contract: {
      ...preflight.contract,
      selection,
      selectionFingerprint: checksum(selection),
    },
    report: preflight.report,
    entries,
    sourceClosure: files.map(({ sourcePath, size, sha256 }) => ({
      sourcePath,
      size,
      sha256,
    })),
    revalidateBeforeWrite: true,
    syntheticWriterCompatible: false,
    fileCount: fileByPath.size,
  };
}
