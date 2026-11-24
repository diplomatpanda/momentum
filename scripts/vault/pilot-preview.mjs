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
import { prepareReviewedCanonicalPlan } from "./reviewed-canonical-plan.mjs";

const exec = promisify(execFile);
const repo = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const dryRun = path.join(repo, "scripts", "vault", "dry-run.mjs");
const defaultPilot = path.join(repo, "docs", "vault-audit", "pilot.json");
const MAX_FILES = 64;
const MAX_SOURCE_FILE_BYTES = 50 * 1024 * 1024;
const MAX_SNAPSHOT_BYTES = 128 * 1024 * 1024;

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
  const values = { projects: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === "--project") {
      const value = argv[++i];
      if (!value) fail("missing-project");
      if (values.projects.length >= 8) fail("project-scope-limit");
      values.projects.push(value);
      continue;
    }
    if (
      [
        "--snapshot",
        "--private-output",
        "--portable-output",
        "--pilot",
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
  if (!values.projects.length) fail("at-least-one-project-required");
  values["--pilot"] = values["--pilot"] ?? defaultPilot;
  return values;
}

function relativeKey(value) {
  if (path.isAbsolute(value) || /^[a-z]:/i.test(value))
    fail("project-must-be-relative");
  const normalized = value.replaceAll("\\", "/").replace(/^\.\//, "");
  if (
    !normalized ||
    normalized.split("/").some((part) => part === ".." || part === "")
  )
    fail("project-path-escape");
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
  return hash(bytes);
}

async function readStable(filename) {
  const before = await fs.lstat(filename);
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.nlink > 1 ||
    before.size > MAX_SOURCE_FILE_BYTES
  )
    fail("source-file-boundary");
  const handle = await fs.open(
    filename,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (
      bytes.byteLength !== before.size ||
      after.size !== before.size ||
      after.mtimeMs !== before.mtimeMs ||
      after.ino !== before.ino
    )
      fail("source-file-changed");
    return bytes;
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

const queue = args.projects.map((project) => ({
  relative: relativeKey(project),
  kind: "selected-project",
}));
const seen = new Map();
let totalBytes = 0;
for (let index = 0; index < queue.length; index += 1) {
  const current = queue[index];
  const resolved = await resolveRelative(snapshotReal, current.relative);
  if (!resolved) fail("selected-project-not-regular");
  if (seen.has(resolved.relative)) continue;
  const bytes = await readStable(resolved.path);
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
  if (resolved.relative.toLowerCase().endsWith(".md")) {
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
    const bytes = await readStable(item.path);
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
  const pilot = JSON.parse(await fs.readFile(args["--pilot"], "utf8"));
  pilot.projectSources = args.projects.map(relativeKey);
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
  report.review = {
    scopeKind: "vault-pilot",
    explicitProjects: args.projects.map(relativeKey),
    closure: [...seen.values()].map(({ relative, kind, size, sha256 }) => ({
      relative,
      kind,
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
