import { createHash } from "node:crypto";
import { mkdtemp, mkdir, open, realpath, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  assertConfinedFile,
  assertSafeAncestors,
  assertSafeEntry,
  copyFileVerified,
  isWithin,
} from "../m20-export.mjs";
import { prepareReviewedCanonicalPlan } from "./reviewed-canonical-plan.mjs";
import { reviewedImportDigest } from "./reviewed-authority.mjs";
import {
  CORE_FAMILY_FORMAT,
  materializeCoreFamily,
  requireCoreFamily,
} from "./core-family-plan.mjs";
import {
  reproduceSplitPilot,
  requireSplitPilot,
  SPLIT_PILOT_FORMAT,
} from "./split-pilot-review.mjs";

const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
const MAX_SOURCE_BYTES = 50 * 1024 * 1024;
const MAX_CLOSURE_BYTES = 128 * 1024 * 1024;
const HASH = /^[0-9a-f]{64}$/;

function stableBatchId(planChecksum) {
  const bytes = Buffer.from(
    reviewedImportDigest(["momentum.vault-batch.v1", planChecksum]).slice(
      0,
      32,
    ),
    "hex",
  );
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

function validateSourceClosure(closure) {
  if (!Array.isArray(closure) || !closure.length || closure.length > 64)
    throw new Error("invalid reviewed pilot source closure");
  const unique = new Set();
  let bytes = 0;
  for (const entry of closure) {
    if (
      typeof entry?.relative !== "string" ||
      entry.relative.length > 2048 ||
      entry.relative
        .split("/")
        .some(
          (segment) =>
            !segment ||
            segment.startsWith(".") ||
            /[\\:\u0000-\u001f]/u.test(segment),
        ) ||
      !["selected-project", "linked-note", "linked-attachment"].includes(
        entry.kind,
      ) ||
      !Number.isSafeInteger(entry.size) ||
      entry.size < 1 ||
      entry.size > MAX_SOURCE_BYTES ||
      !HASH.test(entry.sha256)
    )
      throw new Error("invalid reviewed pilot source");
    const key = entry.relative.normalize("NFC").toLowerCase();
    if (unique.has(key)) throw new Error("duplicate reviewed pilot source");
    unique.add(key);
    bytes += entry.size;
  }
  if (bytes > MAX_CLOSURE_BYTES)
    throw new Error("reviewed pilot has an invalid closure");
}

function validateClosure(review, split) {
  const closure = review?.closure;
  const selection = split ? review.selection : review?.explicitProjects;
  const rootKind =
    split && review.pilotKind === "media" ? "linked-note" : "selected-project";
  if (
    (!split && review?.scopeKind !== "vault-pilot") ||
    !Array.isArray(selection) ||
    selection.length !== 1 ||
    !Array.isArray(closure) ||
    (split ? closure.length !== 2 : closure.length < 3) ||
    closure.filter((entry) => entry.kind === rootKind).length !== 1 ||
    !closure.some(
      (entry) => entry.kind === rootKind && entry.relative === selection[0],
    )
  )
    throw new Error("reviewed pilot has an invalid closure");
  validateSourceClosure(closure);
  return { closure, selection };
}

/**
 * Bind an exact private review document to the same immutable source bytes.
 * Use a fresh private staging directory under the evidence root. The caller
 * gets access to those verified bytes only for the duration of its operation.
 */
export async function withReviewedPilot(
  { snapshot, manifestFile, manifestChecksum, maxAssetBytes, acquisitionFile },
  operation,
) {
  if (
    ![snapshot, manifestFile].every(
      (value) => typeof value === "string" && isAbsolute(value),
    ) ||
    !HASH.test(manifestChecksum)
  )
    throw new Error(
      "reviewed pilot requires explicit private paths and a manifest checksum",
    );
  const root = resolve(snapshot);
  const manifest = resolve(manifestFile);
  if (isWithin(root, manifest))
    throw new Error("reviewed manifest must be outside the source snapshot");
  await assertSafeAncestors(root);
  await assertSafeEntry(root, { directory: true });
  await assertSafeAncestors(manifest);
  const stat = await assertSafeEntry(manifest);
  if (stat.size > MAX_MANIFEST_BYTES)
    throw new Error("reviewed pilot manifest exceeds its limit");
  const handle = await open(
    manifest,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  );
  const manifestBytes = await (async () => {
    try {
      const current = await handle.stat();
      if (
        !current.isFile() ||
        current.nlink !== 1 ||
        current.dev !== stat.dev ||
        current.ino !== stat.ino ||
        current.size !== stat.size
      )
        throw new Error("reviewed pilot manifest identity changed");
      const buffer = Buffer.allocUnsafe(stat.size + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(
          buffer,
          offset,
          buffer.length - offset,
          offset,
        );
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset !== stat.size)
        throw new Error("reviewed pilot manifest size changed");
      return buffer.subarray(0, offset);
    } finally {
      await handle.close();
    }
  })();
  if (
    manifestBytes.length > MAX_MANIFEST_BYTES ||
    createHash("sha256").update(manifestBytes).digest("hex") !==
      manifestChecksum
  )
    throw new Error("reviewed pilot manifest has changed");
  const manifestReport = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes),
  );
  const core =
    manifestReport?.format === CORE_FAMILY_FORMAT
      ? requireCoreFamily(manifestReport)
      : null;
  const split =
    manifestReport?.format === SPLIT_PILOT_FORMAT
      ? requireSplitPilot(manifestReport)
      : null;
  const { closure, selection } =
    core ?? validateClosure(split ?? manifestReport.review, Boolean(split));
  if (core) validateSourceClosure(closure);
  const acquisitionFingerprint = acquisitionFile
    ? await verifyAcquisition(acquisitionFile, root, closure)
    : null;
  if (
    (core || split) &&
    acquisitionFingerprint &&
    acquisitionFingerprint !== manifestReport.acquisitionFingerprint
  )
    throw new Error(
      core
        ? "reviewed-import-family-acquisition-mismatch"
        : "reviewed-import-split-acquisition-mismatch",
    );
  const evidence = dirname(manifest);
  const stage = await mkdtemp(join(evidence, ".momentum-pilot-source-"));
  if (dirname(resolve(stage)) !== evidence)
    throw new Error("unexpected pilot staging directory");
  try {
    for (const entry of closure) {
      const from = join(root, entry.relative);
      const to = join(stage, entry.relative);
      await assertSafeAncestors(from);
      await assertConfinedFile(root, from);
      await mkdir(dirname(to), { recursive: true, mode: 0o700 });
      await copyFileVerified(from, to, {
        expectedSize: entry.size,
        expectedSha256: entry.sha256,
        maxBytes: MAX_SOURCE_BYTES,
        label: "reviewed source",
      });
    }
    if (core) {
      const snapshotFingerprint = reviewedImportDigest(
        [...closure].sort((a, b) =>
          a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0,
        ),
      );
      const selectionFingerprint = reviewedImportDigest(
        manifestReport.selection,
      );
      const planChecksum = reviewedImportDigest({
        format: CORE_FAMILY_FORMAT,
        manifestChecksum,
        snapshotFingerprint,
        selectionFingerprint,
        acquisitionFingerprint,
      });
      const scope = {
        batch_id: stableBatchId(planChecksum),
        snapshot_fingerprint: snapshotFingerprint,
        manifest_checksum: manifestChecksum,
        selection_fingerprint: selectionFingerprint,
        plan_checksum: planChecksum,
        acquisition_fingerprint: acquisitionFingerprint,
      };
      return await operation({
        scope,
        destinationPlan: await materializeCoreFamily({
          manifest: manifestReport,
          snapshot: stage,
          scope,
        }),
        snapshot: stage,
      });
    }
    const report = split
      ? await reproduceSplitPilot(stage, manifestReport, split)
      : manifestReport;
    const reportBytes = split
      ? Buffer.from(JSON.stringify(report))
      : manifestBytes;
    const plan = await prepareReviewedCanonicalPlan({
      snapshot: stage,
      manifestBytes: reportBytes,
      manifestChecksum: split
        ? createHash("sha256").update(reportBytes).digest("hex")
        : manifestChecksum,
      ...(split ? { approvalManifestChecksum: manifestChecksum } : {}),
      approvedSnapshot: report.source,
      selection,
      maxAssetBytes,
    });
    const scope = {
      batch_id: stableBatchId(plan.planChecksum),
      snapshot_fingerprint: plan.contract.sourceFingerprint,
      manifest_checksum: manifestChecksum,
      selection_fingerprint: plan.contract.selectionFingerprint,
      plan_checksum: plan.planChecksum,
      acquisition_fingerprint: acquisitionFingerprint,
    };
    return await operation({ scope, plan, report, snapshot: stage });
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function verifyAcquisition(filename, snapshot, closure) {
  if (!isAbsolute(filename))
    throw new Error("acquisition evidence must be absolute");
  const acquisition = resolve(filename);
  await assertSafeAncestors(acquisition);
  const stat = await assertSafeEntry(acquisition);
  if (
    stat.size > MAX_MANIFEST_BYTES ||
    (await realpath(join(dirname(acquisition), "snapshot"))) !==
      (await realpath(snapshot))
  )
    throw new Error(
      "acquisition evidence requires its verified sibling snapshot",
    );
  const handle = await open(
    acquisition,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  );
  let evidence;
  try {
    const current = await handle.stat();
    if (
      !current.isFile() ||
      current.nlink !== 1 ||
      current.dev !== stat.dev ||
      current.ino !== stat.ino ||
      current.size !== stat.size
    )
      throw new Error("acquisition file changed");
    const bytes = Buffer.allocUnsafe(stat.size);
    let read = 0;
    while (read < bytes.length) {
      const { bytesRead } = await handle.read(
        bytes,
        read,
        bytes.length - read,
        read,
      );
      if (!bytesRead) throw new Error("acquisition file changed");
      read += bytesRead;
    }
    const after = await handle.stat();
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs)
      throw new Error("acquisition file changed");
    evidence = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );
  } finally {
    await handle.close();
  }
  if (
    evidence.version !== 1 ||
    !Array.isArray(evidence.files) ||
    !HASH.test(evidence.fingerprint)
  )
    throw new Error("invalid verified acquisition record");
  const files = new Map();
  for (const file of evidence.files) {
    if (
      typeof file?.path !== "string" ||
      !HASH.test(file.sha256) ||
      !Number.isSafeInteger(file.size) ||
      file.size < 0 ||
      files.has(file.path)
    )
      throw new Error("invalid verified acquisition file record");
    files.set(file.path, file);
  }
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify(
        [...files.values()].map(({ path, size, sha256 }) => ({
          path,
          size,
          sha256,
        })),
      ),
    )
    .digest("hex");
  if (
    fingerprint !== evidence.fingerprint ||
    closure.some(
      ({ relative, size, sha256 }) =>
        files.get(relative)?.size !== size ||
        files.get(relative)?.sha256 !== sha256,
    )
  )
    throw new Error("pilot closure disagrees with the verified acquisition");
  return fingerprint;
}
