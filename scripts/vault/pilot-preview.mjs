#!/usr/bin/env node
/**
 * Read-only, explicitly scoped M26 pilot preview.
 *
 * The selected snapshot and project-relative roots are mandatory. This command
 * copies only the bounded source closure into a disposable staging directory,
 * delegates parsing to dry-run.mjs, and publishes private output with create-
 * only semantics. It never writes to the snapshot or a workspace database.
 */
import { createHash } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { mkdtemp, rm } from "node:fs/promises";
import {
  pilotNotesAreLinked,
  prepareReviewedCanonicalPlan,
} from "./reviewed-canonical-plan.mjs";

const exec = promisify(execFile);
const repo = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const dryRun = path.join(repo, "scripts", "vault", "dry-run.mjs");
const defaultPilot = path.join(repo, "docs", "vault-audit", "pilot.json");
const MAX_PROJECTS = 1;
const MIN_TASKS = 1;
const MAX_TASKS = 2;
const MAX_FILES = 64;
const MAX_SOURCE_FILE_BYTES = 50 * 1024 * 1024;
const MAX_SNAPSHOT_BYTES = 128 * 1024 * 1024;
const MAX_MAPPING_BYTES = 256 * 1024;
const TASK_KEY = /^task:[0-9a-f]{64}$/u;

function sanitizedError(error) {
  const code = typeof error?.code === "string" ? error.code : "preview-failed";
  return code.replace(/[^a-z0-9._-]/gi, "-").slice(0, 120);
}

process.on("uncaughtException", (error) => {
  process.stderr.write(`${JSON.stringify({ error: sanitizedError(error) })}\n`);
  process.exitCode = 1;
});
process.on("unhandledRejection", (error) => {
  process.stderr.write(`${JSON.stringify({ error: sanitizedError(error) })}\n`);
  process.exitCode = 1;
});

function fail(message) {
  const error = new Error(`pilot-preview: ${message}`);
  error.code = message;
  throw error;
}

function parse(argv) {
  const values = { projects: [], taskKeys: [], sourceNotes: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === "--project") {
      const value = argv[++i];
      if (!value) fail("missing-project");
      if (values.projects.length >= MAX_PROJECTS) fail("project-scope-limit");
      values.projects.push(value);
      continue;
    }
    if (key === "--task-key") {
      const value = argv[++i];
      if (!value) fail("missing-task-key");
      if (values.taskKeys.length >= MAX_TASKS) fail("task-scope-limit");
      if (!TASK_KEY.test(value)) fail("invalid-task-key");
      values.taskKeys.push(value);
      continue;
    }
    if (key === "--source-note") {
      const value = argv[++i];
      if (!value) fail("missing-source-note");
      if (values.sourceNotes.length >= 2) fail("source-note-scope-limit");
      values.sourceNotes.push(value);
      continue;
    }
    if (
      [
        "--snapshot",
        "--private-output",
        "--portable-output",
        "--pilot",
        "--attachment",
      ].includes(key)
    ) {
      const value = argv[++i];
      if (!value || value.startsWith("--") || values[key])
        fail("missing-or-duplicate-argument");
      values[key] = value;
      continue;
    }
    fail("unknown-argument");
  }
  for (const key of ["--snapshot", "--private-output", "--portable-output"])
    if (!values[key] || !path.isAbsolute(values[key]))
      fail("absolute-arguments-required");
  const explicitOptions =
    values.taskKeys.length ||
    values.sourceNotes.length ||
    values["--attachment"];
  if (explicitOptions) {
    if (values.projects.length !== 1) fail("explicit-project-required");
    if (values.taskKeys.length < MIN_TASKS) fail("explicit-task-required");
    if (values.sourceNotes.length < 1) fail("explicit-source-note-required");
    if (!values["--attachment"]) fail("explicit-attachment-required");
    if (new Set(values.taskKeys).size !== values.taskKeys.length)
      fail("duplicate-task-key");
    if (new Set(values.sourceNotes).size !== values.sourceNotes.length)
      fail("duplicate-source-note");
  } else if (!values.projects.length) {
    fail("at-least-one-project-required");
  }
  values["--pilot"] = values["--pilot"] ?? defaultPilot;
  return values;
}

function relativeKey(value, error = "project-must-be-relative") {
  if (path.isAbsolute(value) || /^[a-z]:/i.test(value)) fail(error);
  const normalized = value.replaceAll("\\", "/").replace(/^\.\//, "");
  if (
    !normalized ||
    normalized.split("/").some((part) => part === ".." || part === "")
  )
    fail(
      error === "project-must-be-relative"
        ? "project-path-escape"
        : "source-path-escape",
    );
  return normalized;
}

function hash(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function inside(root, candidate) {
  const rel = path.relative(root, candidate);
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
  );
}

async function noSymlinkAncestors(target) {
  const parsed = path.parse(target);
  let current = parsed.root;
  for (const part of target
    .slice(parsed.root.length)
    .split(path.sep)
    .filter(Boolean)) {
    current = path.join(current, part);
    const stat = await fs.lstat(current).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (stat?.isSymbolicLink()) fail("symlink-path-ancestor");
  }
}

async function assertOutputAbsent(filename, snapshot) {
  const absolute = path.resolve(filename);
  if (inside(snapshot, absolute)) fail("output-inside-snapshot");
  if (inside(repo, absolute)) fail("output-inside-repository");
  const stat = await fs.lstat(absolute).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (stat) fail("output-exists");
  await noSymlinkAncestors(path.dirname(absolute));
  return absolute;
}

function candidatesFromMarkdown(text, relative) {
  const found = [];
  const add = (raw) => {
    const target = raw
      .trim()
      .replace(/^<|>$/g, "")
      .split("#", 1)[0]
      .split("|", 1)[0];
    if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) return;
    const decoded = target.replaceAll("%20", " ");
    const base = path.posix.dirname(relative);
    const normalized = path.posix.normalize(path.posix.join(base, decoded));
    if (normalized.startsWith("../") || normalized === "..") return;
    found.push(normalized);
    // Obsidian wikilinks and embeds commonly use vault-root paths even when
    // authored from a nested note. Keep the authored relative candidate first,
    // then try the root candidate without ever leaving the snapshot.
    if (!target.startsWith("./") && !target.startsWith("../")) {
      const rootCandidate = path.posix.normalize(decoded.replace(/^\/+/, ""));
      if (
        rootCandidate &&
        rootCandidate !== normalized &&
        !rootCandidate.startsWith("../") &&
        rootCandidate !== ".."
      )
        found.push(rootCandidate);
    }
  };
  for (const match of text.matchAll(/!?(\[\[[^\]]+\]\])/g)) {
    const token = match[1];
    add(token.slice(2, -2));
  }
  for (const match of text.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) add(match[1]);
  return found;
}

async function resolveRelative(root, relative) {
  const direct = path.resolve(root, relative);
  const candidates = [direct, `${direct}.md`];
  for (const candidate of candidates) {
    if (!inside(root, candidate)) continue;
    const parts = path
      .relative(root, candidate)
      .split(path.sep)
      .filter(Boolean);
    let ancestor = root;
    let ancestorInvalid = false;
    for (const part of parts.slice(0, -1)) {
      ancestor = path.join(ancestor, part);
      const ancestorStat = await fs.lstat(ancestor).catch(() => null);
      if (
        !ancestorStat ||
        !ancestorStat.isDirectory() ||
        ancestorStat.isSymbolicLink()
      ) {
        ancestorInvalid = true;
        break;
      }
    }
    if (ancestorInvalid) continue;
    const stat = await fs.lstat(candidate).catch(() => null);
    if (
      !stat ||
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.nlink > 1 ||
      stat.size > MAX_SOURCE_FILE_BYTES
    )
      continue;
    const real = await fs.realpath(candidate).catch(() => null);
    if (!real || !inside(root, real)) continue;
    return {
      path: candidate,
      relative: path.relative(root, candidate).replaceAll("\\", "/"),
    };
  }
  return null;
}

async function writeExclusive(filename, value) {
  const bytes = Buffer.isBuffer(value)
    ? value
    : Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
  const handle = await fs.open(filename, "wx", 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function readStable(
  filename,
  { maxBytes = MAX_SOURCE_FILE_BYTES, root } = {},
) {
  await noSymlinkAncestors(filename);
  if (root && !inside(root, await fs.realpath(filename)))
    fail("source-path-escape");
  const before = await fs.lstat(filename);
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.nlink > 1 ||
    before.size > maxBytes
  )
    fail("source-file-boundary");
  const handle = await fs.open(
    filename,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const opened = await handle.stat();
    if (
      !opened.isFile() ||
      opened.nlink !== 1 ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino ||
      opened.size !== before.size ||
      opened.mtimeMs !== before.mtimeMs
    )
      fail("source-file-changed");
    // Bound reads even if a file grows after the initial stat.
    const buffer = Buffer.allocUnsafe(before.size + 1);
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
    const after = await handle.stat();
    await noSymlinkAncestors(filename);
    const visible = await fs.lstat(filename);
    if (
      offset !== before.size ||
      after.size !== before.size ||
      after.mtimeMs !== before.mtimeMs ||
      after.ctimeMs !== before.ctimeMs ||
      visible.dev !== before.dev ||
      visible.ino !== before.ino ||
      visible.nlink !== 1 ||
      (root && !inside(root, await fs.realpath(filename)))
    )
      fail("source-file-changed");
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

const args = parse(process.argv.slice(2));
const snapshot = path.resolve(args["--snapshot"]);
await noSymlinkAncestors(snapshot);
const snapshotStat = await fs.lstat(snapshot).catch(() => null);
if (!snapshotStat?.isDirectory() || snapshotStat.isSymbolicLink())
  fail("snapshot-not-directory");
const snapshotReal = await fs.realpath(snapshot);
const privateOutput = await assertOutputAbsent(
  args["--private-output"],
  snapshotReal,
);
const portableOutput = await assertOutputAbsent(
  args["--portable-output"],
  snapshotReal,
);
if (privateOutput === portableOutput) fail("duplicate-output-path");

const explicitMode =
  args.taskKeys.length || args.sourceNotes.length || args["--attachment"];
const projectKeys = args.projects.map((project) => relativeKey(project));
const sourceNoteKeys = args.sourceNotes.map((note) =>
  relativeKey(note, "source-note-must-be-relative"),
);
const attachmentKey = args["--attachment"]
  ? relativeKey(args["--attachment"], "attachment-must-be-relative")
  : null;
if (explicitMode) {
  const paths = [...projectKeys, ...sourceNoteKeys, attachmentKey];
  if (
    new Set(paths.map((value) => value.normalize("NFC").toLowerCase())).size !==
    paths.length
  )
    fail("duplicate-explicit-pilot-path");
}
const queue = [
  ...projectKeys.map((relative) => ({ relative, kind: "selected-project" })),
  ...(explicitMode
    ? [
        ...sourceNoteKeys.map((relative) => ({
          relative,
          kind: "selected-note",
        })),
        { relative: attachmentKey, kind: "selected-attachment" },
      ]
    : []),
];
const seen = new Map();
let totalBytes = 0;
for (let index = 0; index < queue.length; index += 1) {
  const current = queue[index];
  const resolved = await resolveRelative(snapshotReal, current.relative);
  if (!resolved) fail("selected-project-not-regular");
  if (seen.has(resolved.relative)) continue;
  const bytes = await readStable(resolved.path, { root: snapshotReal });
  totalBytes += bytes.byteLength;
  if (totalBytes > MAX_SNAPSHOT_BYTES) fail("source-byte-limit");
  const record = {
    ...resolved,
    kind: current.kind,
    size: bytes.byteLength,
    sha256: hash(bytes),
  };
  seen.set(resolved.relative, record);
  if (seen.size > MAX_FILES) fail("source-closure-limit");
  if (!explicitMode && resolved.relative.toLowerCase().endsWith(".md")) {
    const text = bytes.toString("utf8");
    for (const target of candidatesFromMarkdown(text, resolved.relative)) {
      const targetResolved = await resolveRelative(snapshotReal, target);
      if (targetResolved && !seen.has(targetResolved.relative))
        queue.push({
          relative: targetResolved.relative,
          kind: targetResolved.relative.toLowerCase().endsWith(".md")
            ? "linked-note"
            : "linked-attachment",
        });
    }
  }
}

const staging = await mkdtemp(
  path.join(path.dirname(privateOutput), ".momentum-pilot-preview-"),
);
try {
  const stagedSnapshot = path.join(staging, "snapshot");
  await fs.mkdir(stagedSnapshot, { mode: 0o700 });
  for (const item of seen.values()) {
    const destination = path.join(stagedSnapshot, item.relative);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    const bytes = await readStable(item.path, { root: snapshotReal });
    if (bytes.byteLength !== item.size || hash(bytes) !== item.sha256)
      fail("source-file-changed");
    const handle = await fs.open(destination, "wx", 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    const staged = await fs.readFile(destination);
    if (staged.byteLength !== item.size || hash(staged) !== item.sha256)
      fail("staged-file-mismatch");
  }
  const pilot = JSON.parse(
    await readStable(path.resolve(args["--pilot"]), {
      maxBytes: MAX_MAPPING_BYTES,
    }),
  );
  const selectedProject = [...seen.values()].find(
    (item) => item.kind === "selected-project",
  );
  const selectedNotes = [...seen.values()].filter(
    (item) => item.kind === "selected-note",
  );
  const selectedAttachment = [...seen.values()].find(
    (item) => item.kind === "selected-attachment",
  );
  const selectedPaths = new Set([
    selectedProject?.relative,
    ...selectedNotes.map((item) => item.relative),
  ]);
  if (explicitMode) {
    if (!selectedProject || selectedNotes.length !== sourceNoteKeys.length)
      fail("explicit-selection-not-regular");
    if (
      selectedNotes.some((item) => !/\.(?:md|markdown)$/i.test(item.relative))
    )
      fail("source-note-must-be-markdown");
    if (!selectedAttachment) fail("attachment-not-regular");
  }
  pilot.projectSources = explicitMode
    ? [selectedProject.relative]
    : args.projects.map(relativeKey);
  pilot.quests = (pilot.quests ?? []).filter((quest) =>
    pilot.projectSources.includes(relativeKey(quest.projectSource)),
  );
  const pilotFile = path.join(staging, ".pilot.json");
  await fs.writeFile(pilotFile, `${JSON.stringify(pilot)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  const privateTemp = path.join(staging, "private.json");
  const portableTemp = path.join(staging, "portable.json");
  await exec(
    process.execPath,
    [
      dryRun,
      "--snapshot",
      stagedSnapshot,
      "--pilot",
      pilotFile,
      "--private-output",
      privateTemp,
      "--portable-output",
      portableTemp,
    ],
    { cwd: repo, windowsHide: true },
  );
  const report = JSON.parse(await fs.readFile(privateTemp, "utf8"));
  const selectedProjects = new Set(
    explicitMode ? [selectedProject.relative] : args.projects.map(relativeKey),
  );
  const selectedProjectRecords = report.records.filter(
    (record) =>
      record?.kind === "note" &&
      record?.destination?.type === "project" &&
      selectedProjects.has(record.sourcePath),
  );
  const selectedTaskRecords = report.records.filter(
    (record) =>
      record?.kind === "task" &&
      (explicitMode
        ? selectedPaths.has(record.sourcePath)
        : selectedProjects.has(record.sourcePath)),
  );
  const linkedNotes = report.records.filter(
    (record) =>
      record?.kind === "note" &&
      (explicitMode
        ? selectedNotes.some((item) => item.relative === record.sourcePath)
        : !selectedProjects.has(record.sourcePath)),
  );
  const supportedAttachments = report.attachments.filter(
    (attachment) =>
      attachment?.status === "hashed" &&
      Number.isSafeInteger(attachment.size) &&
      attachment.size >= 0,
  );
  if (selectedProjectRecords.length !== selectedProjects.size)
    fail("pilot-scope-project-required");
  if (!explicitMode) {
    if (
      selectedTaskRecords.length < MIN_TASKS ||
      selectedTaskRecords.length > MAX_TASKS
    )
      fail("pilot-scope-task-limit");
    if (!linkedNotes.length) fail("pilot-scope-note-required");
    if (!supportedAttachments.length) fail("pilot-scope-attachment-required");
  } else {
    const selectedTaskKeys = [...args.taskKeys].sort();
    const tasksByKey = new Map(
      selectedTaskRecords.map((record) => [record.key, record]),
    );
    if (
      selectedTaskKeys.some(
        (key) =>
          !tasksByKey.has(key) ||
          !selectedPaths.has(tasksByKey.get(key).sourcePath),
      )
    )
      fail("selected-task-not-in-scope");
    const projectKey = selectedProjectRecords[0].key;
    const noteKeys = new Set([
      projectKey,
      ...linkedNotes.map(({ key }) => key),
    ]);
    if (
      linkedNotes.length !== selectedNotes.length ||
      !pilotNotesAreLinked(projectKey, noteKeys, report.relationships)
    )
      fail("selected-note-not-linked");
    const selectedAttachmentOccurrences = (report.attachments ?? []).filter(
      (attachment) => attachment?.sourcePath === attachmentKey,
    );
    if (
      selectedAttachmentOccurrences.length !== 1 ||
      selectedAttachmentOccurrences[0]?.status !== "hashed" ||
      !Number.isSafeInteger(selectedAttachmentOccurrences[0]?.size) ||
      !/^[0-9a-f]{64}$/u.test(selectedAttachmentOccurrences[0]?.sha256 ?? "") ||
      !noteKeys.has(selectedAttachmentOccurrences[0]?.sourceKey)
    )
      fail("selected-attachment-not-unambiguous");
  }
  report.review = {
    scopeKind: "vault-pilot",
    explicitProjects: explicitMode
      ? [selectedProject.relative]
      : args.projects.map(relativeKey),
    scope: {
      projects: selectedProjectRecords.length,
      tasks: explicitMode ? args.taskKeys.length : selectedTaskRecords.length,
      linkedNotes: linkedNotes.length,
      supportedAttachments: explicitMode ? 1 : supportedAttachments.length,
    },
    closure: [...seen.values()].map(({ relative, kind, size, sha256 }) => ({
      relative,
      kind:
        explicitMode && kind === "selected-note"
          ? "linked-note"
          : explicitMode && kind === "selected-attachment"
            ? "linked-attachment"
            : kind,
      size,
      sha256,
    })),
    snapshotFingerprint: hash(
      Buffer.from(
        [...seen.values()]
          .sort((left, right) =>
            left.relative.localeCompare(right.relative, "en"),
          )
          .map(({ relative, sha256 }) => `${relative}\0${sha256}\n`)
          .join(""),
      ),
    ),
    sourceRevalidationRequired: true,
    writesPerformed: false,
  };
  if (explicitMode) {
    report.review.taskKeys = [...args.taskKeys].sort();
    report.review.attachmentPath = attachmentKey;
  }
  const portable = JSON.parse(await fs.readFile(portableTemp, "utf8"));
  portable.scope = {
    kind: "vault-pilot",
    projectCount: args.projects.length,
    closureCount: seen.size,
    sourceRevalidationRequired: true,
  };
  const manifestBytes = Buffer.from(
    `${JSON.stringify(report, null, 2)}\n`,
    "utf8",
  );
  const manifestChecksum = hash(manifestBytes);
  const reviewed = await prepareReviewedCanonicalPlan({
    snapshot: stagedSnapshot,
    manifestBytes,
    manifestChecksum,
    approvedSnapshot: report.source,
    selection: report.review.explicitProjects,
  });
  await writeExclusive(privateOutput, manifestBytes);
  await writeExclusive(portableOutput, portable);
  process.stdout.write(
    `${JSON.stringify({ scopeKind: "vault-pilot", projects: args.projects.length, closureFiles: seen.size, unresolved: report.counts.unresolved, rootRecordCount: reviewed.entries.length, manifestChecksum, writesPerformed: false })}\n`,
  );
} finally {
  await rm(staging, { recursive: true, force: true });
}
