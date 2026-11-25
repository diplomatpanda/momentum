import { createHash } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { buildVaultDryRun } from "./dry-run.mjs";
import {
  destinationId,
  makeEntry,
  phase,
  titleFor,
} from "./pilot-destinations.mjs";

export const CORE_FAMILY_FORMAT = "momentum-vault-family-manifest-v1";

const HASH = /^[0-9a-f]{64}$/iu;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[45][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const MAX_SOURCES = 64;
const MAX_SOURCE_BYTES = 50 * 1024 * 1024;
const MAX_CLOSURE_BYTES = 128 * 1024 * 1024;
const RELATIVE = /^(?!\/)(?![A-Za-z]:)[^\\\0]+$/u;

export class CoreFamilyError extends Error {
  constructor(code) {
    super(code);
    this.name = "CoreFamilyError";
    this.code = code;
  }
}

function fail(code) {
  throw new CoreFamilyError(code);
}

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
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

function sourcePathKey(value) {
  return value.normalize("NFC").toLocaleLowerCase("en-US");
}

function optionalText(value, code) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string" || value.length > 4096 || value.includes("\0"))
    fail(code);
  return value;
}

function validateDate(value, code) {
  if (value == null) return;
  const parsed = new Date(value);
  if (
    !/^(?!0000)\d{4}-\d{2}-\d{2}$/u.test(value) ||
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  )
    fail(code);
}

function validateCheckpoint(value) {
  if (value == null) return;
  const day = value.slice(0, 10);
  validateDate(day, "invalid-project-checkpointAt");
  const parsed = new Date(value);
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(value) ||
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString() !==
      (value.length === 20 ? `${value.slice(0, -1)}.000Z` : value)
  )
    fail("invalid-project-checkpointAt");
}

function normalizeReuse(reuse) {
  if (reuse === undefined) return undefined;
  if (!reuse || typeof reuse !== "object") fail("invalid-note-reuse");
  if (!Number.isSafeInteger(reuse.version) || reuse.version < 1)
    fail("invalid-note-reuse-version");
  if (typeof reuse.fingerprint !== "string" || !HASH.test(reuse.fingerprint))
    fail("invalid-note-reuse-fingerprint");
  return {
    version: reuse.version,
    fingerprint: reuse.fingerprint.toLowerCase(),
  };
}

function selectionArray(selection, name) {
  if (!Array.isArray(selection?.[name])) fail(`invalid-selection-${name}`);
  return selection[name];
}

/**
 * Validate and bind a core-family manifest to its exact source closure.
 * The returned closure intentionally only permits linked Markdown notes.
 */
export function requireCoreFamily(manifest) {
  if (!manifest || typeof manifest !== "object") fail("invalid-manifest");
  if (manifest.format !== CORE_FAMILY_FORMAT) fail("invalid-format");
  if (manifest.family !== "core") fail("invalid-family");
  if (
    typeof manifest.acquisitionFingerprint !== "string" ||
    !HASH.test(manifest.acquisitionFingerprint)
  )
    fail("invalid-acquisition-fingerprint");
  if (!Array.isArray(manifest.sources)) fail("invalid-sources");
  if (manifest.sources.length < 1 || manifest.sources.length > MAX_SOURCES)
    fail("source-count-limit");

  const seen = new Set();
  let total = 0;
  const sources = manifest.sources.map((source) => {
    if (!source || typeof source !== "object") fail("invalid-source");
    const sourcePath = checkedRelative(source.path);
    if (!/\.(?:md|markdown)$/iu.test(sourcePath)) fail("source-not-markdown");
    const key = sourcePathKey(sourcePath);
    if (seen.has(key)) fail("duplicate-source-path");
    seen.add(key);
    if (!Number.isSafeInteger(source.size) || source.size < 1)
      fail("invalid-source-size");
    if (source.size > MAX_SOURCE_BYTES) fail("source-size-limit");
    if (typeof source.sha256 !== "string" || !HASH.test(source.sha256))
      fail("invalid-source-checksum");
    total += source.size;
    return {
      path: sourcePath,
      size: source.size,
      sha256: source.sha256.toLowerCase(),
    };
  });
  if (total > MAX_CLOSURE_BYTES) fail("closure-size-limit");

  const selection = manifest.selection;
  if (!selection || typeof selection !== "object") fail("invalid-selection");
  const notes = selectionArray(selection, "notes").map((entry) => {
    if (!entry || typeof entry !== "object") fail("invalid-note-selection");
    const sourcePath = checkedRelative(entry.sourcePath);
    const source = sources.find((item) => item.path === sourcePath);
    if (!source) fail("note-source-not-in-closure");
    if (typeof entry.sourceKey !== "string" || !entry.sourceKey)
      fail("invalid-note-source-key");
    const reuse = normalizeReuse(entry.reuse);
    return {
      sourceKey: entry.sourceKey,
      sourcePath,
      ...(reuse ? { reuse } : {}),
    };
  });
  if (notes.length !== sources.length) fail("source-selection-incomplete");
  const noteByPath = new Map();
  const noteByKey = new Map();
  for (const note of notes) {
    const pathKey = sourcePathKey(note.sourcePath);
    if (noteByPath.has(pathKey) || noteByKey.has(note.sourceKey))
      fail("ambiguous-note-identity");
    noteByPath.set(pathKey, note);
    noteByKey.set(note.sourceKey, note);
  }

  const projects = selectionArray(selection, "projects").map((entry) => {
    if (!entry || typeof entry !== "object") fail("invalid-project-selection");
    const sourcePath = checkedRelative(entry.sourcePath);
    const note = noteByPath.get(sourcePathKey(sourcePath));
    if (!note || note.sourceKey !== entry.sourceKey)
      fail("project-note-identity-mismatch");
    const project = {
      sourceKey: entry.sourceKey,
      sourcePath,
    };
    for (const field of [
      "description",
      "state",
      "lastDecision",
      "nextAction",
      "checkpointAt",
    ]) {
      const value = optionalText(entry[field], `invalid-project-${field}`);
      if (value !== undefined) project[field] = value;
    }
    if (
      project.state != null &&
      !["idea", "exploring", "active", "paused", "done"].includes(project.state)
    )
      fail("invalid-project-state");
    validateCheckpoint(project.checkpointAt);
    if (entry.sourceLinkKeys !== undefined) {
      if (!Array.isArray(entry.sourceLinkKeys)) fail("invalid-project-links");
      project.sourceLinkKeys = entry.sourceLinkKeys.map((key) => {
        if (typeof key !== "string" || !noteByKey.has(key))
          fail("project-link-not-selected");
        return key;
      });
      if (
        new Set(project.sourceLinkKeys).size !== project.sourceLinkKeys.length
      )
        fail("duplicate-project-link");
    }
    return project;
  });
  const projectByKey = new Map();
  for (const project of projects) {
    if (projectByKey.has(project.sourceKey)) fail("ambiguous-project-identity");
    projectByKey.set(project.sourceKey, project);
  }

  const quests = selectionArray(selection, "quests").map((entry) => {
    if (!entry || typeof entry !== "object") fail("invalid-quest-selection");
    if (typeof entry.sourceKey !== "string" || !entry.sourceKey)
      fail("invalid-quest-source-key");
    const sourcePath = checkedRelative(entry.sourcePath);
    const note = noteByPath.get(sourcePathKey(sourcePath));
    if (!note) fail("quest-note-identity-mismatch");
    if (
      typeof entry.projectSourceKey !== "string" ||
      !projectByKey.has(entry.projectSourceKey)
    )
      fail("quest-project-not-selected");
    const quest = {
      sourceKey: entry.sourceKey,
      sourcePath,
      projectSourceKey: entry.projectSourceKey,
    };
    for (const field of ["blockedReason", "targetStartDate", "targetEndDate"]) {
      const value = optionalText(entry[field], `invalid-quest-${field}`);
      if (value !== undefined) quest[field] = value;
    }
    validateDate(quest.targetStartDate, "invalid-quest-targetStartDate");
    validateDate(quest.targetEndDate, "invalid-quest-targetEndDate");
    if (
      quest.targetStartDate &&
      quest.targetEndDate &&
      quest.targetStartDate > quest.targetEndDate
    )
      fail("invalid-quest-target-window");
    return quest;
  });
  const questKeys = new Set();
  for (const quest of quests) {
    if (questKeys.has(quest.sourceKey)) fail("ambiguous-quest-identity");
    questKeys.add(quest.sourceKey);
  }

  const links = selectionArray(selection, "links").map((entry) => {
    if (!entry || typeof entry !== "object") fail("invalid-link-selection");
    if (typeof entry.sourceKey !== "string" || !noteByKey.has(entry.sourceKey))
      fail("link-source-not-selected");
    if (noteByKey.get(entry.sourceKey).reuse) fail("borrowed-note-link-source");
    if (
      typeof entry.occurrenceLocator !== "string" ||
      !/^line:\d+:\d+$/u.test(entry.occurrenceLocator)
    )
      fail("invalid-link-locator");
    if (entry.targetKey !== null && typeof entry.targetKey !== "string")
      fail("invalid-link-target");
    if (entry.targetKey !== null && !noteByKey.has(entry.targetKey))
      fail("link-target-not-selected");
    return {
      sourceKey: entry.sourceKey,
      occurrenceLocator: entry.occurrenceLocator,
      targetKey: entry.targetKey,
    };
  });
  const linkIds = new Set();
  for (const link of links) {
    const id = `${link.sourceKey}\0${link.occurrenceLocator}`;
    if (linkIds.has(id)) fail("duplicate-link-occurrence");
    linkIds.add(id);
  }
  if (notes.length + projects.length + quests.length + links.length > 64)
    fail("entry-count-limit");

  return {
    format: CORE_FAMILY_FORMAT,
    family: "core",
    acquisitionFingerprint: manifest.acquisitionFingerprint.toLowerCase(),
    sources,
    selection: { notes, projects, quests, links },
    closure: sources.map(({ path: relative, size, sha256 }) => ({
      relative,
      kind: "linked-note",
      size,
      sha256,
    })),
  };
}

async function readVerified(root, source) {
  const filename = path.resolve(root, source.path);
  const relative = path.relative(path.resolve(root), filename);
  if (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  )
    fail("source-path-escape");
  const stat = await fs.lstat(filename).catch(() => null);
  if (!stat?.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
    fail("source-file-boundary");
  if (stat.size !== source.size) fail("source-size-mismatch");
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
    if (hash(bytes) !== source.sha256) fail("source-checksum-mismatch");
    return bytes;
  } finally {
    await handle.close();
  }
}

function sortEntries(entries) {
  return entries.sort(
    (left, right) =>
      phase(left) - phase(right) ||
      left.entryKind.localeCompare(right.entryKind) ||
      left.sourceKey.localeCompare(right.sourceKey) ||
      (left.occurrenceLocator ?? "").localeCompare(
        right.occurrenceLocator ?? "",
      ),
  );
}

function assertAuthoredRelation(relation, body) {
  const match = /^line:(\d+):(\d+)$/u.exec(relation.occurrenceLocator);
  if (
    !match ||
    typeof relation.rawReference !== "string" ||
    !relation.rawReference
  )
    fail("link-occurrence-not-authored");
  const line = body.split("\n")[Number(match[1]) - 1] ?? "";
  if (!line.startsWith(relation.rawReference, Number(match[2])))
    fail("link-occurrence-not-authored");
}

/**
 * Materialize a reviewed core-family selection without writing workspace state.
 * Only the exact manifest sources are staged before a fresh dry run.
 */
export async function materializeCoreFamily({
  manifest,
  snapshot,
  scope = {},
} = {}) {
  const required = requireCoreFamily(manifest);
  if (typeof snapshot !== "string" || !path.isAbsolute(snapshot))
    fail("invalid-staged-snapshot");
  if (
    scope.acquisition_fingerprint &&
    scope.acquisition_fingerprint !== required.acquisitionFingerprint
  )
    fail("acquisition-fingerprint-mismatch");
  const batchId = scope.batch_id;
  if (!UUID.test(batchId)) fail("invalid-scope-batch-id");

  const bytesByPath = new Map();
  for (const source of required.sources)
    bytesByPath.set(source.path, await readVerified(snapshot, source));
  const report = await buildVaultDryRun(
    snapshot,
    Buffer.from('{"formatVersion":1}'),
  );
  const actualPaths = (report.source?.files ?? []).map((file) => file.path);
  const expectedPaths = required.sources.map((source) => source.path);
  if (
    actualPaths.length !== expectedPaths.length ||
    actualPaths.some((filePath) => !expectedPaths.includes(filePath))
  )
    fail("dry-run-source-set-mismatch");
  for (const source of required.sources) {
    const observed = report.source.files.find(
      (file) => file.path === source.path,
    );
    if (observed?.size !== source.size || observed?.sha256 !== source.sha256)
      fail("dry-run-source-mismatch");
  }
  const recordByKey = new Map(
    report.records.map((record) => [record.key, record]),
  );
  const noteByKey = new Map();
  for (const selected of required.selection.notes) {
    const record = recordByKey.get(selected.sourceKey);
    if (
      !record ||
      record.kind !== "note" ||
      record.sourcePath !== selected.sourcePath
    )
      fail("selected-note-not-verified");
    if (noteByKey.has(selected.sourceKey)) fail("ambiguous-note-identity");
    noteByKey.set(selected.sourceKey, selected);
  }
  for (const collision of report.collisions ?? []) {
    if (
      (collision.paths ?? []).some((entry) =>
        required.sources.some((source) => source.path === entry),
      )
    )
      fail("ambiguous-identity");
  }
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const bodies = Object.fromEntries(
    required.sources.map((source) => {
      const body = decoder.decode(bytesByPath.get(source.path));
      if (body.includes("\0")) fail("invalid-source-text");
      return [source.path, body];
    }),
  );
  const noteEntryByKey = new Map();
  const entries = [];
  for (const selected of required.selection.notes) {
    const source = required.sources.find(
      (item) => item.path === selected.sourcePath,
    );
    const noteSourceKey = `${selected.sourceKey}:original-note`;
    const noteEntry = makeEntry({
      batchId,
      entryKind: "note",
      sourceKey: noteSourceKey,
      sourcePath: selected.sourcePath,
      sourceChecksum: source.sha256,
      decision: "create",
      destinationKind: "note",
      destinationId: destinationId("note", selected.sourceKey),
      mapping: {
        title: titleFor(selected.sourcePath, bodies[selected.sourcePath]),
        originalSourceKey: selected.sourceKey,
        ...(selected.reuse ? { reuse: selected.reuse } : {}),
      },
    });
    entries.push(noteEntry);
    noteEntryByKey.set(selected.sourceKey, noteEntry);
  }
  const linksForProject = (project) => {
    const keys = project.sourceLinkKeys ?? [];
    const all = [project.sourceKey, ...keys];
    return [...new Set(all)].map((key) => {
      const note = noteEntryByKey.get(key);
      if (!note) fail("project-link-not-selected");
      return {
        projectId: destinationId("project", project.sourceKey),
        sourceItemId: note.destinationId,
        sourceItemKey: note.sourceKey,
      };
    });
  };
  for (const project of required.selection.projects) {
    const source = required.sources.find(
      (item) => item.path === project.sourcePath,
    );
    const mapping = {
      name: titleFor(project.sourcePath, bodies[project.sourcePath]),
      libraryLinks: linksForProject(project),
    };
    for (const field of [
      "description",
      "state",
      "lastDecision",
      "nextAction",
      "checkpointAt",
    ])
      if (project[field] !== undefined) mapping[field] = project[field];
    entries.push(
      makeEntry({
        batchId,
        entryKind: "project",
        sourceKey: project.sourceKey,
        sourcePath: project.sourcePath,
        sourceChecksum: source.sha256,
        decision: "create",
        destinationKind: "project",
        destinationId: destinationId("project", project.sourceKey),
        mapping,
      }),
    );
  }
  for (const quest of required.selection.quests) {
    const record = recordByKey.get(quest.sourceKey);
    if (
      !record ||
      record.kind !== "task" ||
      record.sourcePath !== quest.sourcePath
    )
      fail("selected-task-not-verified");
    const source = required.sources.find(
      (item) => item.path === quest.sourcePath,
    );
    const project = required.selection.projects.find(
      (item) => item.sourceKey === quest.projectSourceKey,
    );
    const toggle = record.task?.toggle;
    const status =
      toggle === " " ? "ready" : toggle?.toLowerCase() === "x" ? "done" : null;
    if (!status) fail("task-toggle-unresolved");
    const questId = destinationId("quest", quest.sourceKey);
    const taskNote = required.selection.notes.find(
      (note) => note.sourcePath === quest.sourcePath,
    );
    if (!taskNote) fail("selected-task-note-missing");
    const mapping = {
      title: record.task?.text,
      parentSourceKey: project.sourceKey,
      projectId: destinationId("project", project.sourceKey),
      status,
      libraryLinks: [
        {
          questId,
          sourceItemId: noteEntryByKey.get(taskNote.sourceKey).destinationId,
          sourceItemKey: noteEntryByKey.get(taskNote.sourceKey).sourceKey,
        },
      ],
    };
    for (const field of ["blockedReason", "targetStartDate", "targetEndDate"])
      if (quest[field] !== undefined) mapping[field] = quest[field];
    entries.push(
      makeEntry({
        batchId,
        entryKind: "quest",
        sourceKey: quest.sourceKey,
        sourcePath: quest.sourcePath,
        sourceChecksum: source.sha256,
        occurrenceLocator: `line:${record.task.line}:0`,
        decision: "create",
        destinationKind: "quest",
        destinationId: questId,
        mapping,
      }),
    );
  }
  const relationById = new Map(
    (report.relationships ?? [])
      .filter((relation) => relation.relationType === "link")
      .map((relation) => [
        `${relation.sourceKey}\0${relation.occurrenceLocator}`,
        relation,
      ]),
  );
  for (const selected of required.selection.links) {
    const relation = relationById.get(
      `${selected.sourceKey}\0${selected.occurrenceLocator}`,
    );
    if (
      !relation ||
      relation.sourceChecksum !==
        required.sources.find(
          (source) =>
            source.path === noteByKey.get(selected.sourceKey).sourcePath,
        ).sha256
    )
      fail("selected-link-not-verified");
    const note = noteEntryByKey.get(selected.sourceKey);
    const source = required.sources.find(
      (item) => item.path === noteByKey.get(selected.sourceKey).sourcePath,
    );
    assertAuthoredRelation(
      relation,
      bodies[noteByKey.get(selected.sourceKey).sourcePath],
    );
    const candidateKeys = Array.isArray(relation.candidates)
      ? relation.candidates
      : [];
    const target = selected.targetKey;
    const targetRecord = target ? recordByKey.get(target) : null;
    if (
      target !== null &&
      (!targetRecord ||
        targetRecord.kind !== "note" ||
        relation.status !== "resolved" ||
        candidateKeys.length !== 1 ||
        candidateKeys[0] !== target)
    )
      fail("link-target-mismatch");
    // The owner-approved targetKey is authoritative for this exact staged
    // closure. A short authored label is safe only when the fresh dry run
    // proves one canonical candidate; null remains unresolved.
    const resolved = target !== null;
    const relationKey = `${note.sourceKey}#link:${selected.occurrenceLocator}`;
    entries.push(
      makeEntry({
        batchId,
        entryKind: "link",
        sourceKey: relationKey,
        sourcePath: note.sourcePath,
        sourceChecksum: source.sha256,
        occurrenceLocator: selected.occurrenceLocator,
        decision: resolved ? "link" : "unresolved",
        destinationKind: "note-relation",
        destinationId: destinationId("relation", relationKey),
        candidateDestinations: candidateKeys
          .filter((key) => noteEntryByKey.has(key))
          .map((key) => noteEntryByKey.get(key).destinationId),
        reasonCode: resolved
          ? null
          : relation.status === "ambiguous"
            ? "ambiguous-link"
            : "unresolved-link",
        mapping: {
          sourceItemKey: note.sourceKey,
          sourceItemId: note.destinationId,
          targetSourceKey: resolved ? target : null,
          targetItemId: resolved
            ? noteEntryByKey.get(target).destinationId
            : null,
          targetCandidateIds: candidateKeys
            .filter((key) => noteEntryByKey.has(key))
            .map((key) => noteEntryByKey.get(key).destinationId),
          candidateSourceKeys: candidateKeys,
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
        },
      }),
    );
  }
  sortEntries(entries).forEach((entry, index) => {
    entry.sequence = index + 1;
  });
  return {
    entries,
    counts: {
      projects: entries.filter((entry) => entry.entryKind === "project").length,
      notes: entries.filter((entry) => entry.entryKind === "note").length,
      quests: entries.filter((entry) => entry.entryKind === "quest").length,
      links: entries.filter((entry) => entry.entryKind === "link").length,
      attachments: 0,
    },
  };
}
