import { createHash } from "node:crypto";
import { prepareVaultImportPlan } from "./preflight.mjs";
import { canonicalJson } from "../m20-canonical-json.mjs";

const RELATIVE = /^(?!\/)(?![A-Za-z]:)[^\\\0]+$/;
const HASH = /^[0-9a-f]{64}$/i;
const TASK_KEY = /^task:[0-9a-f]{64}$/u;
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

function explicitPilotSelection(review) {
  if (review?.pilotKind === "project-and-task") {
    if (
      !Array.isArray(review.taskKeys) ||
      review.taskKeys.length !== 1 ||
      !TASK_KEY.test(review.taskKeys[0]) ||
      review.attachmentPath !== null ||
      !/^line:\d+:\d+$/u.test(review.projectLinkLocator) ||
      typeof review.projectLinkSourceKey !== "string"
    )
      fail("invalid-reviewed-task-selection");
    return {
      pilotKind: review.pilotKind,
      taskKeys: review.taskKeys,
      attachmentPath: null,
      projectLinkLocator: review.projectLinkLocator,
      projectLinkSourceKey: review.projectLinkSourceKey,
    };
  }
  if (review?.pilotKind === "media") {
    if (
      !Array.isArray(review.taskKeys) ||
      review.taskKeys.length ||
      !/^line:\d+:\d+$/u.test(review.attachmentLocator) ||
      typeof review.attachmentMediaType !== "string"
    )
      fail("invalid-reviewed-attachment-selection");
    return {
      pilotKind: review.pilotKind,
      taskKeys: [],
      attachmentPath: validateSelection([review.attachmentPath])[0],
      attachmentLocator: review.attachmentLocator,
      attachmentMediaType: review.attachmentMediaType,
    };
  }
  if (review?.taskKeys === undefined && review?.attachmentPath === undefined)
    return null;
  const { taskKeys, attachmentPath } = review;
  if (
    review.scopeKind !== "vault-pilot" ||
    !Array.isArray(taskKeys) ||
    taskKeys.length < 1 ||
    taskKeys.length > 2 ||
    taskKeys.some((key) => typeof key !== "string" || !TASK_KEY.test(key)) ||
    new Set(taskKeys).size !== taskKeys.length
  )
    fail("invalid-reviewed-task-selection");
  return {
    taskKeys: [...taskKeys].sort(),
    attachmentPath: validateSelection([attachmentPath])[0],
  };
}

export function pilotNotesAreLinked(projectKey, noteKeys, relationships) {
  const linked = new Set([projectKey]);
  const edges = relationships.filter(
    (edge) =>
      edge.status === "resolved" &&
      edge.relationType === "link" &&
      noteKeys.has(edge.sourceKey) &&
      edge.candidates?.length === 1 &&
      noteKeys.has(edge.candidates[0]),
  );
  for (
    let pass = 0;
    pass < noteKeys.size && linked.size < noteKeys.size;
    pass++
  ) {
    const before = linked.size;
    for (const {
      sourceKey,
      candidates: [targetKey],
    } of edges) {
      if (linked.has(sourceKey) || linked.has(targetKey)) {
        linked.add(sourceKey);
        linked.add(targetKey);
      }
    }
    if (linked.size === before) break;
  }
  return linked.size === noteKeys.size;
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
  const explicit = explicitPilotSelection(manifest.review);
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
  if (
    explicit &&
    (!closure ||
      closurePaths.size !== files.length ||
      (explicit.pilotKind
        ? files.length !== 2
        : files.length < 3 || files.length > 4) ||
      (explicit.attachmentPath !== null &&
        !closurePaths.has(explicit.attachmentPath)))
  )
    fail("invalid-explicit-pilot-closure");
  const entries = [];
  const seenSourceKeys = new Set();
  for (const file of files) {
    for (const record of file.records) {
      if (!record?.key || !record.sourcePath) fail("invalid-canonical-record");
      if (
        explicit &&
        record.kind === "task" &&
        !explicit.taskKeys.includes(record.key)
      )
        continue;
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
      if (
        explicit &&
        (attachment.sourcePath !== explicit.attachmentPath ||
          (explicit.pilotKind === "media" &&
            attachment.occurrenceLocator !== explicit.attachmentLocator))
      )
        continue;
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
  if (explicit) {
    const tasks = entries.filter(({ entryKind }) => entryKind === "quest");
    const attachments = entries.filter(
      ({ entryKind }) => entryKind === "attachment",
    );
    if (
      tasks.length !== explicit.taskKeys.length ||
      tasks.some(({ decision }) => decision !== "create")
    )
      fail("selected-task-not-in-approved-closure");
    const expectedAttachments =
      explicit.pilotKind === "project-and-task" ? 0 : 1;
    if (
      attachments.length !== expectedAttachments ||
      attachments.some(({ decision }) => decision !== "create")
    )
      fail("selected-attachment-not-in-approved-closure");
  }
  entries.sort((left, right) => left.sourceKey.localeCompare(right.sourceKey));
  const contract = {
    ...preflight.contract,
    ...(explicit?.pilotKind
      ? { manifestChecksum: input.approvalManifestChecksum }
      : {}),
    selection,
    ...(explicit ?? {}),
    selectionFingerprint: checksum(
      explicit ? { selection, ...explicit } : selection,
    ),
  };
  if (explicit?.pilotKind && !HASH.test(contract.manifestChecksum))
    fail("invalid-split-approval-checksum");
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
