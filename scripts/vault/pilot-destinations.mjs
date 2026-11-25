import { createHash } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { canonicalJson } from "../m20-canonical-json.mjs";
import { detectFixtureMediaType } from "../m20-export.mjs";
import { pilotNotesAreLinked } from "./reviewed-canonical-plan.mjs";

const HASH = /^[0-9a-f]{64}$/i;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[45][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RELATIVE = /^(?!\/)(?![A-Za-z]:)[^\\\0]+$/;

export class PilotDestinationError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function fail(code) {
  throw new PilotDestinationError(code);
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function uuidFrom(namespace, value, version = 0x50) {
  const bytes = Buffer.from(
    sha256(`${namespace}\0${value}`).slice(0, 32),
    "hex",
  );
  bytes[6] = (bytes[6] & 0x0f) | version;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function checkedRelative(value, code = "invalid-source-path") {
  if (
    typeof value !== "string" ||
    !RELATIVE.test(value) ||
    value.split("/").some((part) => !part || part === "." || part === "..")
  )
    fail(code);
  return value;
}

function stableEntryKey(kind, sourceKey) {
  return `${kind}:${sourceKey}`;
}

export function destinationId(kind, sourceKey) {
  // Existing workspace routes require the v4 layout. Preserve the stable
  // identity when returning to the previous deployed image.
  return uuidFrom(`momentum:vault:destination:${kind}`, sourceKey, 0x40);
}

function requestId(batchId, kind, sourceKey) {
  return uuidFrom(`momentum:vault:request:${kind}`, `${batchId}:${sourceKey}`);
}

function entryId(batchId, kind, sourceKey) {
  return uuidFrom(`momentum:vault:entry:${kind}`, `${batchId}:${sourceKey}`);
}

function sourceNoteKey(sourceKey) {
  return `${sourceKey}:original-note`;
}

export function titleFor(sourcePath, text) {
  const frontmatter = /^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/.exec(text);
  const titleLine = frontmatter?.[1]
    ?.split(/\r?\n/)
    .find((line) => /^\s*title\s*:/i.test(line));
  const frontTitle = titleLine?.replace(/^\s*title\s*:\s*/i, "").trim();
  if (frontTitle) return frontTitle.replace(/^['"]|['"]$/g, "").trim();
  const heading = text
    .split(/\r?\n/)
    .map((line) => /^\s*#\s+(.+?)\s*$/.exec(line)?.[1]?.trim())
    .find(Boolean);
  if (heading) return heading;
  return path.posix.basename(sourcePath).replace(/\.[^.]+$/, "");
}

function validateInput({ scope, plan, report, snapshot }) {
  if (!scope || typeof scope !== "object") fail("invalid-scope");
  for (const key of [
    "batch_id",
    "snapshot_fingerprint",
    "manifest_checksum",
    "selection_fingerprint",
    "plan_checksum",
  ]) {
    const value = scope[key];
    if (key === "batch_id" ? !UUID.test(value) : !HASH.test(value))
      fail(`invalid-scope-${key}`);
  }
  if (
    !plan ||
    plan.status !== "review-required" ||
    plan.writerAuthorized !== false
  )
    fail("plan-not-review-only");
  if (!Array.isArray(plan.entries) || !plan.entries.length)
    fail("invalid-plan-entries");
  if (
    plan.contract?.manifestChecksum !== scope.manifest_checksum ||
    plan.contract?.sourceFingerprint !== scope.snapshot_fingerprint ||
    plan.contract?.selectionFingerprint !== scope.selection_fingerprint ||
    plan.contract?.planChecksum !== scope.plan_checksum ||
    plan.planChecksum !== scope.plan_checksum
  )
    fail("scope-plan-mismatch");
  if (
    !Array.isArray(plan.contract?.selection) ||
    plan.contract.selection.length !== 1
  )
    fail("invalid-pilot-selection");
  if (!report || typeof report !== "object") fail("invalid-report");
  if (!Array.isArray(report.records) || !Array.isArray(report.relationships))
    fail("invalid-report-records");
  if (!Array.isArray(report.attachments)) fail("invalid-report-attachments");
  if (typeof snapshot !== "string" || !path.isAbsolute(snapshot))
    fail("invalid-staged-snapshot");
}

async function readVerified(
  snapshot,
  sourcePath,
  expectedSize,
  expectedSha256,
) {
  const relative = checkedRelative(sourcePath);
  const root = path.resolve(snapshot);
  const filename = path.resolve(root, relative);
  const relativeCheck = path.relative(root, filename);
  if (
    relativeCheck === ".." ||
    relativeCheck.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeCheck)
  )
    fail("source-path-escape");
  const stat = await fs.lstat(filename).catch(() => null);
  if (!stat?.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
    fail("source-file-boundary");
  if (stat.size !== expectedSize) fail("source-size-mismatch");
  const handle = await fs.open(
    filename,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (
      after.ino !== stat.ino ||
      after.size !== stat.size ||
      after.mtimeMs !== stat.mtimeMs
    )
      fail("source-changed-during-read");
    if (sha256(bytes) !== expectedSha256.toLowerCase())
      fail("source-checksum-mismatch");
    return bytes;
  } finally {
    await handle.close();
  }
}

export function makeEntry({
  batchId,
  entryKind,
  sourceKey,
  sourcePath,
  sourceChecksum,
  occurrenceLocator = null,
  decision,
  destinationKind = null,
  destinationId = null,
  mapping,
  candidateDestinations = [],
  reasonCode = null,
  retryClass = decision === "unresolved" ? "new-review" : "safe-retry",
}) {
  const entry = {
    sourceKey,
    entryKind,
    sourcePath,
    sourceChecksum,
    occurrenceLocator,
    destinationKind,
    destinationId,
    decision,
    candidateDestinations: [...candidateDestinations],
    reasonCode,
    retryClass,
    mapping,
  };
  const id = entryId(batchId, stableEntryKey(entryKind, sourceKey));
  const request = requestId(batchId, stableEntryKey(entryKind, sourceKey));
  const plannedFingerprint = sha256(canonicalJson(entry));
  return { ...entry, id, sequence: 0, requestId: request, plannedFingerprint };
}

export function phase(entry) {
  if (entry.entryKind === "project") return 10;
  if (entry.entryKind === "note") return 20;
  if (entry.entryKind === "quest") return 30;
  if (entry.entryKind === "link")
    return entry.decision === "unresolved" ? 90 : 40;
  return 50;
}

function compareEntries(left, right) {
  return (
    phase(left) - phase(right) ||
    left.entryKind.localeCompare(right.entryKind) ||
    left.sourceKey.localeCompare(right.sourceKey) ||
    (left.occurrenceLocator ?? "").localeCompare(right.occurrenceLocator ?? "")
  );
}

function assertReviewedOccurrence(reference, note, body) {
  const locator = /^line:(\d+):(\d+)$/u.exec(reference.occurrenceLocator);
  if (
    reference.sourceChecksum !== note.sourceChecksum ||
    !locator ||
    typeof reference.rawReference !== "string" ||
    !reference.rawReference ||
    reference.rawReference.length > 4096 ||
    !body
      .split("\n")
      [Number(locator[1]) - 1]?.startsWith(
        reference.rawReference,
        Number(locator[2]),
      )
  )
    throw new PilotDestinationError(
      "source-occurrence-does-not-match-reviewed-bytes",
    );
}

/**
 * Build a deterministic, writer-free destination plan from the verified pilot
 * stage. This function never opens a database, network, provider, or path
 * outside the stage supplied by withReviewedPilot().
 */
export async function materializePilotDestinations(input) {
  validateInput(input ?? {});
  const { scope, plan, report, snapshot } = input;
  const pilotKind = plan.contract.pilotKind;
  const splitProject = pilotKind === "project-and-task";
  const splitMedia = pilotKind === "media";
  if (pilotKind !== undefined && !splitProject && !splitMedia)
    fail("invalid-pilot-kind");
  const taskKeys = plan.contract.taskKeys;
  const attachmentPath = plan.contract.attachmentPath;
  const attachmentLocator = plan.contract.attachmentLocator;
  const attachmentMediaType = plan.contract.attachmentMediaType;
  const projectLinkSourceKey = plan.contract.projectLinkSourceKey;
  const projectLinkLocator = plan.contract.projectLinkLocator;
  if (splitProject || splitMedia) {
    if (
      report.review?.pilotKind !== pilotKind ||
      !Array.isArray(taskKeys) ||
      canonicalJson(taskKeys) !== canonicalJson(report.review?.taskKeys) ||
      attachmentPath !== report.review?.attachmentPath ||
      (splitProject &&
        (projectLinkSourceKey !== report.review?.projectLinkSourceKey ||
          projectLinkLocator !== report.review?.projectLinkLocator)) ||
      (splitMedia &&
        (attachmentLocator !== report.review?.attachmentLocator ||
          attachmentMediaType !== report.review?.attachmentMediaType))
    )
      fail("explicit-pilot-selection-changed");
  } else if (
    taskKeys &&
    (canonicalJson(taskKeys) !==
      canonicalJson(report.review?.taskKeys ?? null) ||
      attachmentPath !== report.review?.attachmentPath)
  )
    fail("explicit-pilot-selection-changed");
  const selection = plan.contract.selection.map((value) =>
    checkedRelative(value),
  );
  const selectedProjectPath = selection[0];
  const planBySourceKey = new Map();
  for (const candidate of plan.entries) {
    if (!candidate || typeof candidate.sourceKey !== "string")
      fail("invalid-plan-entry");
    if (planBySourceKey.has(candidate.sourceKey))
      fail("duplicate-plan-source-key");
    planBySourceKey.set(candidate.sourceKey, candidate);
  }
  const records = report.records.filter((record) => {
    if (
      !record ||
      typeof record.key !== "string" ||
      typeof record.sourcePath !== "string"
    )
      fail("invalid-report-record");
    return planBySourceKey.has(record.key);
  });
  const recordByKey = new Map(records.map((record) => [record.key, record]));
  const projectRecord = records.find(
    (record) =>
      record.kind === "note" &&
      record.destination?.type === "project" &&
      record.sourcePath === selectedProjectPath,
  );
  const mediaNoteRecord = records.find(
    (record) =>
      record.kind === "note" &&
      record.sourcePath === selectedProjectPath &&
      record.destination?.type !== "project",
  );
  if (splitMedia ? !mediaNoteRecord : !projectRecord)
    fail(
      splitMedia
        ? "selected-media-note-missing"
        : "selected-project-record-missing",
    );
  const noteRecords = splitMedia
    ? [mediaNoteRecord]
    : records.filter((record) => record.kind === "note");
  const noteByPath = new Map(
    noteRecords.map((record) => [record.sourcePath, record]),
  );
  const taskRecords = records.filter((record) => {
    if (splitMedia) return false;
    if (record.kind !== "task") return false;
    if (taskKeys)
      return (
        taskKeys.includes(record.key) &&
        record.destination?.parentKey ===
          noteByPath.get(record.sourcePath)?.key &&
        noteByPath.has(record.sourcePath)
      );
    return (
      record.sourcePath === selectedProjectPath &&
      typeof record.destination?.pilotKey === "string" &&
      record.destination.parentKey === projectRecord.key
    );
  });
  if (
    (!splitMedia && !taskRecords.length) ||
    taskRecords.length > 2 ||
    (taskKeys && taskRecords.length !== taskKeys.length)
  )
    fail("selected-task-scope-invalid");
  if (splitProject && (noteRecords.length !== 2 || taskRecords.length !== 1))
    fail("split-project-scope-invalid");
  const noteEntries = new Map();
  const sourceBodies = {};
  const sourceClosure = new Map(
    (plan.sourceClosure ?? []).map((file) => [file.sourcePath, file]),
  );
  for (const record of noteRecords) {
    const file = sourceClosure.get(record.sourcePath);
    if (!file) fail("record-source-not-in-closure");
    const reviewed = planBySourceKey.get(record.key);
    const expectedKind = record.key === projectRecord?.key ? "project" : "note";
    if (reviewed?.entryKind !== expectedKind || reviewed.decision !== "create")
      fail("note-not-reviewed-for-create");
    const bytes = await readVerified(
      snapshot,
      file.sourcePath,
      file.size,
      file.sha256,
    );
    const body = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const noteKey = sourceNoteKey(record.key);
    const noteId = destinationId("note", record.key);
    sourceBodies[noteKey] = body;
    noteEntries.set(record.key, {
      sourceKey: noteKey,
      id: noteId,
      sourcePath: record.sourcePath,
      sourceChecksum: file.sha256,
      title: titleFor(record.sourcePath, body),
    });
  }
  const projectId = projectRecord
    ? destinationId("project", projectRecord.key)
    : null;
  const projectLinks = [...noteEntries.values()]
    .sort((left, right) => left.sourceKey.localeCompare(right.sourceKey))
    .map((note) => ({
      projectId,
      sourceItemId: note.id,
      sourceItemKey: note.sourceKey,
    }));
  const entries = [];
  if (!splitMedia)
    entries.push(
      makeEntry({
        batchId: scope.batch_id,
        entryKind: "project",
        sourceKey: projectRecord.key,
        sourcePath: projectRecord.sourcePath,
        sourceChecksum: sourceClosure.get(projectRecord.sourcePath)?.sha256,
        decision: "create",
        destinationKind: "project",
        destinationId: projectId,
        mapping: {
          name: titleFor(
            projectRecord.sourcePath,
            sourceBodies[sourceNoteKey(projectRecord.key)],
          ),
          libraryLinks: projectLinks,
        },
      }),
    );
  for (const record of noteRecords.sort((left, right) =>
    left.key.localeCompare(right.key),
  )) {
    const note = noteEntries.get(record.key);
    entries.push(
      makeEntry({
        batchId: scope.batch_id,
        entryKind: "note",
        sourceKey: note.sourceKey,
        sourcePath: note.sourcePath,
        sourceChecksum: note.sourceChecksum,
        decision: "create",
        destinationKind: "note",
        destinationId: note.id,
        mapping: { title: note.title, originalSourceKey: record.key },
      }),
    );
  }
  for (const record of taskRecords.sort((left, right) =>
    left.key.localeCompare(right.key),
  )) {
    const file = sourceClosure.get(record.sourcePath);
    const reviewed = planBySourceKey.get(record.key);
    if (
      !file ||
      (taskKeys && reviewed?.sourceChecksum !== file.sha256) ||
      reviewed?.entryKind !== "quest" ||
      reviewed.decision !== "create"
    )
      fail("task-not-in-reviewed-plan");
    const questId = destinationId("quest", record.key);
    const status =
      record.task?.toggle === " "
        ? "ready"
        : record.task?.toggle === "x" || record.task?.toggle === "X"
          ? "done"
          : null;
    if (!status) fail("task-toggle-unresolved");
    entries.push(
      makeEntry({
        batchId: scope.batch_id,
        entryKind: "quest",
        sourceKey: record.key,
        sourcePath: record.sourcePath,
        sourceChecksum: file.sha256,
        occurrenceLocator: `line:${record.task?.line ?? 0}:0`,
        decision: "create",
        destinationKind: "quest",
        destinationId: questId,
        mapping: {
          title: record.task?.text,
          parentSourceKey: projectRecord?.key ?? null,
          projectId,
          status,
          libraryLinks: projectLinks
            .filter(
              ({ sourceItemId }) =>
                !taskKeys ||
                sourceItemId ===
                  noteEntries.get(noteByPath.get(record.sourcePath).key)?.id,
            )
            .map(({ sourceItemId, sourceItemKey }) => ({
              questId,
              sourceItemId,
              sourceItemKey,
            })),
        },
      }),
    );
  }
  const linkedRelations = splitMedia
    ? []
    : report.relationships.filter(
        (relation) =>
          relation?.relationType === "link" &&
          typeof relation.sourceKey === "string" &&
          noteEntries.has(relation.sourceKey) &&
          (!splitProject ||
            (relation.sourceKey === projectLinkSourceKey &&
              relation.occurrenceLocator === projectLinkLocator)) &&
          (!taskKeys ||
            relation.candidates?.some((key) => noteEntries.has(key))),
      );
  if (
    !splitMedia &&
    taskKeys &&
    !pilotNotesAreLinked(
      projectRecord.key,
      new Set(noteEntries.keys()),
      linkedRelations,
    )
  )
    fail("explicit-pilot-note-is-not-connected");
  for (const relation of linkedRelations) {
    const sourceNote = noteEntries.get(relation.sourceKey);
    assertReviewedOccurrence(
      relation,
      sourceNote,
      sourceBodies[sourceNote.sourceKey],
    );
    const relationKey = `${noteEntries.get(relation.sourceKey).sourceKey}#link:${relation.occurrenceLocator}`;
    const candidateKeys = (relation.candidates ?? []).filter(
      (key) => typeof key === "string",
    );
    const importedCandidates = candidateKeys.filter((key) =>
      noteEntries.has(key),
    );
    if (
      !relation.rawTarget ||
      relation.rawTarget.length > 1000 ||
      importedCandidates.length > 20
    )
      fail("unsupported-pilot-relation");
    // The staged closure cannot prove that a short name is unique in the
    // full vault. Retain its candidates for review instead of resolving it.
    const resolved =
      relation.status === "resolved" &&
      relation.rawTarget?.includes("/") &&
      importedCandidates.length === 1;
    const source = recordByKey.get(relation.sourceKey);
    if (!source) fail("relation-source-missing");
    entries.push(
      makeEntry({
        batchId: scope.batch_id,
        entryKind: "link",
        sourceKey: relationKey,
        sourcePath: source.sourcePath,
        sourceChecksum: relation.sourceChecksum,
        occurrenceLocator: relation.occurrenceLocator,
        decision: resolved ? "link" : "unresolved",
        destinationKind: "note-relation",
        destinationId: destinationId("relation", relationKey),
        candidateDestinations: importedCandidates.map(
          (key) => noteEntries.get(key).id,
        ),
        reasonCode: resolved ? null : (relation.reason ?? "ambiguous-link"),
        mapping: {
          sourceItemKey: noteEntries.get(relation.sourceKey).sourceKey,
          sourceItemId: noteEntries.get(relation.sourceKey).id,
          targetSourceKey: resolved
            ? noteEntries.get(importedCandidates[0]).sourceKey
            : null,
          targetItemId: resolved
            ? noteEntries.get(importedCandidates[0]).id
            : null,
          targetCandidateIds: importedCandidates.map(
            (key) => noteEntries.get(key).id,
          ),
          candidateSourceKeys: candidateKeys.map((key) =>
            noteEntries.has(key) ? noteEntries.get(key).sourceKey : key,
          ),
          targetStatus: resolved
            ? "resolved"
            : relation.status === "ambiguous"
              ? "ambiguous"
              : "unresolved",
          anchorStatus: relation.anchorStatus ?? "none",
          relationType: relation.relationType,
          rawTarget: relation.rawTarget,
          rawFragment: relation.rawFragment ?? null,
          rawLabel: relation.rawLabel ?? null,
          rawPipe: relation.rawPipe ?? null,
          altText: relation.altText ?? null,
          displayWidthPx: relation.displayWidthPx ?? null,
        },
      }),
    );
  }
  if (!splitProject) {
    const attachmentCandidates = report.attachments.filter(
      (attachment) =>
        attachment?.status === "hashed" &&
        attachment?.sourceKey &&
        attachment?.sourcePath &&
        (!taskKeys || attachment.sourcePath === attachmentPath) &&
        (!splitMedia ||
          (attachment.sourceKey === mediaNoteRecord.key &&
            attachment.occurrenceLocator === attachmentLocator)),
    );
    if (attachmentCandidates.length !== 1) fail("pilot-attachment-count");
    const attachment = attachmentCandidates[0];
    const attachmentOwner = noteEntries.get(attachment.sourceKey);
    if (!attachmentOwner) fail("attachment-owner-not-reviewed");
    assertReviewedOccurrence(
      attachment,
      attachmentOwner,
      sourceBodies[attachmentOwner.sourceKey],
    );
    const attachmentPlan = plan.entries.find(
      (entry) =>
        entry.entryKind === "attachment" &&
        (splitMedia
          ? entry.sourceKey ===
            `${attachment.sourceKey}:attachment:${attachment.occurrenceLocator}`
          : entry.sourceKey.endsWith(
              `:attachment:${attachment.occurrenceLocator}`,
            )),
    );
    if (!attachmentPlan || attachmentPlan.decision !== "create")
      fail("attachment-not-reviewed");
    if (
      attachmentPlan.mapping?.blobChecksum !== attachment.sha256 ||
      attachmentPlan.mapping?.byteSize !== attachment.size ||
      (splitMedia &&
        (attachmentPlan.occurrenceLocator !== attachment.occurrenceLocator ||
          attachmentPlan.sourceChecksum !== attachment.sourceChecksum ||
          attachmentPlan.mapping?.ownerSourceKey !== attachment.sourceKey ||
          attachmentPlan.mapping?.blobPath !== attachment.sourcePath))
    )
      fail("attachment-review-mismatch");
    const attachmentFile = sourceClosure.get(attachment.sourcePath);
    if (!attachmentFile) fail("attachment-not-in-closure");
    const attachmentBytes = await readVerified(
      snapshot,
      attachmentFile.sourcePath,
      attachmentFile.size,
      attachmentFile.sha256,
    );
    const detectedMediaType = detectFixtureMediaType(attachmentBytes);
    if (detectedMediaType === "application/octet-stream")
      fail("unsupported-pilot-attachment-type");
    if (splitMedia && detectedMediaType !== attachmentMediaType)
      fail("attachment-media-type-mismatch");
    const attachmentSourceKey = attachmentPlan.sourceKey;
    entries.push(
      makeEntry({
        batchId: scope.batch_id,
        entryKind: "attachment",
        sourceKey: attachmentSourceKey,
        sourcePath: attachmentPlan.sourcePath,
        sourceChecksum: attachmentPlan.sourceChecksum,
        occurrenceLocator: attachment.occurrenceLocator,
        decision: "create",
        destinationKind: "content-item-attachment",
        destinationId: destinationId("attachment", attachmentSourceKey),
        mapping: {
          ownerSourceKey:
            noteEntries.get(attachment.sourceKey)?.sourceKey ??
            sourceNoteKey(attachment.sourceKey),
          ownerDestinationId: noteEntries.get(attachment.sourceKey)?.id ?? null,
          sourceItemId: noteEntries.get(attachment.sourceKey)?.id ?? null,
          blobPath: attachment.sourcePath,
          blobChecksum: attachment.sha256,
          byteSize: attachment.size,
          position: Math.max(0, (attachment.position ?? 1) - 1),
          originalReference: attachment.rawReference ?? attachment.rawTarget,
          rawReference: attachment.rawReference ?? null,
          rawTarget: attachment.rawTarget ?? null,
          rawFragment: attachment.rawFragment ?? null,
          rawPipe: attachment.rawPipe ?? null,
          altText: attachment.altText ?? null,
          displayWidthPx: attachment.displayWidthPx ?? null,
          caption: attachment.caption ?? null,
          detectedMediaType,
        },
      }),
    );
  }
  if (
    entries.length > 64 ||
    new Set(entries.map(({ sourceKey }) => sourceKey)).size !== entries.length
  )
    fail("pilot-entry-scope-limit");
  entries.sort(compareEntries);
  entries.forEach((entry, index) => {
    entry.sequence = index + 1;
  });
  return {
    writerAuthorized: false,
    batch: {
      id: scope.batch_id,
      schemaVersion: 1,
      sourceKind: "vault-snapshot",
      sourceFingerprint: scope.snapshot_fingerprint,
      manifestChecksum: scope.manifest_checksum,
      mappingFingerprint: scope.selection_fingerprint,
      planChecksum: scope.plan_checksum,
    },
    entries,
    sourceBodies,
    counts: {
      projects: entries.filter((entry) => entry.entryKind === "project").length,
      notes: entries.filter((entry) => entry.entryKind === "note").length,
      quests: entries.filter((entry) => entry.entryKind === "quest").length,
      links: entries.filter((entry) => entry.entryKind === "link").length,
      attachments: entries.filter((entry) => entry.entryKind === "attachment")
        .length,
    },
  };
}
