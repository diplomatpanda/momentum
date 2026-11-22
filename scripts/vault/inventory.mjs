import { createHash, randomUUID } from "node:crypto";
import { promises as fs, createReadStream } from "node:fs";
import path from "node:path";
import { TextDecoder } from "node:util";

import { analyzeNote } from "./markdown.mjs";

const TOOL = "momentum-vault-inventory";
const SCHEMA_VERSION = 1;
const MARKDOWN_EXTENSIONS = new Set([".md", ".markdown"]);
const CODE_EXTENSIONS = new Set([
  "c",
  "cc",
  "cpp",
  "css",
  "go",
  "h",
  "html",
  "java",
  "js",
  "json",
  "jsx",
  "mjs",
  "php",
  "py",
  "rb",
  "rs",
  "scss",
  "sh",
  "sql",
  "ts",
  "tsx",
  "vue",
  "xml",
  "yaml",
  "yml",
]);
const PORTABLE_EXTENSIONS = new Set([
  "md",
  "markdown",
  "txt",
  "csv",
  "json",
  "yaml",
  "yml",
  "js",
  "mjs",
  "ts",
  "tsx",
  "jsx",
  "css",
  "scss",
  "html",
  "xml",
  "sql",
  "py",
  "sh",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "svg",
  "webp",
  "pdf",
]);
const EXCLUDED_DIR_NAMES = new Map([
  [".obsidian", "obsidian"],
  [".git", "git"],
  [".trash", "trash"],
  ["trash", "trash"],
  [".cache", "cache"],
  ["cache", "cache"],
  ["__pycache__", "cache"],
  ["node_modules", "cache"],
]);
const MAX_ANALYSIS_BYTES = 8 * 1024 * 1024;

const decoderOptions = { fatal: true };

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function compareNames(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function relativeName(root, filename) {
  return path.relative(root, filename).split(path.sep).join("/");
}

function isInside(parent, candidate) {
  const left = process.platform === "win32" ? parent.toLowerCase() : parent;
  const right =
    process.platform === "win32" ? candidate.toLowerCase() : candidate;
  const relative = path.relative(left, right);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}

function extensionOf(name) {
  const ext = path.extname(name).toLowerCase();
  return ext ? ext.slice(1) : "[none]";
}

function isMarkdown(name) {
  return MARKDOWN_EXTENSIONS.has(path.extname(name).toLowerCase());
}

function isCode(name) {
  return CODE_EXTENSIONS.has(path.extname(name).toLowerCase().slice(1));
}

function cleanPrivateString(value) {
  if (typeof value !== "string") return null;
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim();
}

function cleanList(value) {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(value.map(cleanPrivateString).filter((item) => item !== null)),
  ].sort(compareNames);
}

function cleanFeatures(value) {
  return cleanList(value).filter((feature) =>
    /^[a-z][a-z0-9_-]{0,63}$/i.test(feature),
  );
}

function cleanLinkTarget(value) {
  const cleaned = cleanPrivateString(value);
  if (cleaned === null) return null;
  return cleaned.replace(/^!+/, "").split("|", 1)[0].split("#", 1)[0].trim();
}

function normalizeLinkKey(value, baseDirectory = "") {
  const cleaned = cleanLinkTarget(value);
  if (!cleaned) return "";
  let key = cleaned.replaceAll("\\", "/");
  if (baseDirectory && /^(?:\.\.?\/)/.test(key))
    key = path.posix.join(baseDirectory, key);
  key = key.replace(/^\/+/, "");
  key = path.posix.normalize(key);
  if (key === "." || key.startsWith("../") || key === "..") return "";
  if (key.toLowerCase().endsWith(".md")) key = key.slice(0, -3);
  return key.toLocaleLowerCase("en-US");
}

function addCount(map, key, amount = 1) {
  map[key] = (map[key] ?? 0) + amount;
}

function makeExclusionCounts() {
  return {
    obsidian: { files: 0, directories: 0, symlinks: 0 },
    git: { files: 0, directories: 0, symlinks: 0 },
    trash: { files: 0, directories: 0, symlinks: 0 },
    cache: { files: 0, directories: 0, symlinks: 0 },
    hidden: { files: 0, directories: 0, symlinks: 0 },
    symlink: { files: 0, directories: 0, symlinks: 0 },
    unreadable: { files: 0, directories: 0, symlinks: 0 },
  };
}

function incrementExclusion(counts, reason, type) {
  const bucket =
    counts[reason] ??
    (counts[reason] = { files: 0, directories: 0, symlinks: 0 });
  bucket[type] += 1;
}

async function readAndHash(filename, decodeText) {
  let before;
  try {
    before = await fs.lstat(filename);
    if (!before.isFile())
      return {
        readable: false,
        stable: false,
        bytes: null,
        sha256: null,
        text: null,
        validUtf8: false,
      };
  } catch {
    return {
      readable: false,
      stable: false,
      bytes: null,
      sha256: null,
      text: null,
      validUtf8: false,
    };
  }
  const hash = createHash("sha256");
  const decoder = decodeText ? new TextDecoder("utf-8", decoderOptions) : null;
  const textParts = [];
  let bytes = 0;
  let validUtf8 = true;
  let textTooLarge = false;
  let stream;
  try {
    stream = createReadStream(filename, { flags: "r" });
    for await (const chunk of stream) {
      hash.update(chunk);
      bytes += chunk.length;
      if (decoder && validUtf8) {
        try {
          const decoded = decoder.decode(chunk, { stream: true });
          if (bytes <= MAX_ANALYSIS_BYTES) textParts.push(decoded);
          else textTooLarge = true;
        } catch {
          validUtf8 = false;
        }
      }
    }
    if (decoder && validUtf8) {
      try {
        if (bytes <= MAX_ANALYSIS_BYTES) textParts.push(decoder.decode());
        else {
          decoder.decode();
          textTooLarge = true;
        }
      } catch {
        validUtf8 = false;
      }
    }
  } catch {
    stream?.destroy();
    return {
      readable: false,
      stable: false,
      bytes: null,
      sha256: null,
      text: null,
      validUtf8: false,
    };
  }
  let after;
  try {
    after = await fs.lstat(filename);
  } catch {
    return {
      readable: false,
      stable: false,
      bytes: null,
      sha256: null,
      text: null,
      validUtf8: false,
    };
  }
  const stable =
    after.isFile() &&
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.size === after.size &&
    before.mtimeMs === after.mtimeMs;
  return {
    readable: true,
    stable,
    bytes,
    sha256: hash.digest("hex"),
    text: decoder && validUtf8 && !textTooLarge ? textParts.join("") : null,
    validUtf8,
    textTooLarge,
  };
}

async function collectExcluded(directory, root, reason, counts, exclusions) {
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch {
    incrementExclusion(counts, "unreadable", "directories");
    exclusions.push({
      path: relativeName(root, directory),
      reason: "unreadable",
    });
    return;
  }
  entries.sort((a, b) => compareNames(a.name, b.name));
  for (const entry of entries) {
    const filename = path.join(directory, entry.name);
    const rel = relativeName(root, filename);
    if (entry.isSymbolicLink()) {
      incrementExclusion(counts, reason, "symlinks");
      exclusions.push({ path: rel, reason: "symlink" });
    } else if (entry.isDirectory()) {
      incrementExclusion(counts, reason, "directories");
      exclusions.push({ path: rel, reason });
      await collectExcluded(filename, root, reason, counts, exclusions);
    } else if (entry.isFile()) {
      incrementExclusion(counts, reason, "files");
      exclusions.push({ path: rel, reason });
    }
  }
}

async function inventorySnapshot(snapshot) {
  const manifest = [];
  const exclusions = [];
  const exclusionCounts = makeExclusionCounts();
  const extensionCounts = Object.create(null);
  const featureCounts = {};
  let unstableSource = false;
  const totals = {
    files: 0,
    bytes: 0,
    readableFiles: 0,
    readableBytes: 0,
    invalidUtf8: 0,
    unreadable: 0,
    markdownFiles: 0,
    analyzedMarkdownFiles: 0,
    analysisFailed: 0,
    analysisSkippedLarge: 0,
    codeFiles: 0,
    codeBytes: 0,
  };

  async function visit(directory) {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      incrementExclusion(exclusionCounts, "unreadable", "directories");
      exclusions.push({
        path: relativeName(snapshot, directory),
        reason: "unreadable",
      });
      return;
    }
    entries.sort((a, b) => compareNames(a.name, b.name));
    for (const entry of entries) {
      const filename = path.join(directory, entry.name);
      const rel = relativeName(snapshot, filename);
      const lowerName = entry.name.toLocaleLowerCase("en-US");
      if (entry.isSymbolicLink()) {
        incrementExclusion(exclusionCounts, "symlink", "symlinks");
        exclusions.push({ path: rel, reason: "symlink" });
        continue;
      }
      if (entry.isDirectory()) {
        const namedReason = EXCLUDED_DIR_NAMES.get(lowerName);
        const reason =
          namedReason ?? (entry.name.startsWith(".") ? "hidden" : null);
        if (reason) {
          incrementExclusion(exclusionCounts, reason, "directories");
          exclusions.push({ path: rel, reason });
          await collectExcluded(
            filename,
            snapshot,
            reason,
            exclusionCounts,
            exclusions,
          );
        } else {
          await visit(filename);
        }
        continue;
      }
      if (!entry.isFile()) continue;
      if (entry.name.startsWith(".")) {
        incrementExclusion(exclusionCounts, "hidden", "files");
        exclusions.push({ path: rel, reason: "hidden" });
        continue;
      }

      const extension = extensionOf(entry.name);
      addCount(extensionCounts, extension);
      const markdown = isMarkdown(entry.name);
      const code = isCode(entry.name);
      const result = await readAndHash(filename, markdown);
      if (result.readable && !result.stable) unstableSource = true;
      totals.files += 1;
      if (markdown) totals.markdownFiles += 1;
      if (result.bytes !== null) {
        totals.bytes += result.bytes;
      }
      if (code) {
        totals.codeFiles += 1;
        if (result.bytes !== null) totals.codeBytes += result.bytes;
      }
      if (!result.readable) {
        totals.unreadable += 1;
        manifest.push({
          path: rel,
          extension,
          kind: markdown ? "markdown" : "file",
          status: "unreadable",
          size: null,
          sha256: null,
          features: [],
          aliases: [],
          links: [],
        });
        continue;
      }
      totals.readableFiles += 1;
      totals.readableBytes += result.bytes;
      const row = {
        path: rel,
        extension,
        kind: markdown ? "markdown" : "file",
        status: "ok",
        size: result.bytes,
        sha256: result.sha256,
        features: [],
        aliases: [],
        links: [],
      };
      if (markdown) {
        if (!result.validUtf8) {
          totals.invalidUtf8 += 1;
          row.status = "invalid-utf8";
        } else if (result.textTooLarge) {
          totals.analysisSkippedLarge += 1;
          row.status = "analysis-skipped-large";
        } else {
          try {
            const note = analyzeNote(result.text);
            row.features = cleanFeatures(note?.features);
            row.aliases = cleanList(note?.aliases);
            row.links = cleanList(note?.links)
              .map(cleanLinkTarget)
              .filter(Boolean)
              .sort(compareNames);
            row.links = [...new Set(row.links)];
            totals.analyzedMarkdownFiles += 1;
            for (const feature of row.features)
              addCount(featureCounts, feature);
          } catch {
            totals.analysisFailed += 1;
            row.status = "analysis-error";
          }
        }
      }
      manifest.push(row);
    }
  }

  await visit(snapshot);
  manifest.sort((a, b) => compareNames(a.path, b.path));
  exclusions.sort(
    (a, b) => compareNames(a.path, b.path) || compareNames(a.reason, b.reason),
  );
  for (const [key, value] of Object.entries(extensionCounts))
    extensionCounts[key] = value;
  return {
    manifest,
    exclusions,
    exclusionCounts,
    extensionCounts,
    featureCounts,
    totals,
    unstableSource,
  };
}

function resolveLinks(manifest) {
  const notes = manifest.filter(
    (row) => row.kind === "markdown" && row.status === "ok",
  );
  const pathIndex = new Map();
  const basenameIndex = new Map();
  const aliasIndex = new Map();
  const addIndex = (index, key, row) => {
    if (!key) return;
    const list = index.get(key) ?? [];
    if (!list.some((item) => item.path === row.path)) list.push(row);
    index.set(key, list);
  };
  for (const row of notes) {
    const pathKey = normalizeLinkKey(row.path);
    addIndex(pathIndex, pathKey, row);
    addIndex(
      basenameIndex,
      normalizeLinkKey(path.posix.basename(row.path)),
      row,
    );
    for (const alias of row.aliases)
      addIndex(aliasIndex, normalizeLinkKey(alias), row);
  }
  const aliases = [];
  for (const [alias, rows] of [...aliasIndex.entries()].sort((a, b) =>
    compareNames(a[0], b[0]),
  )) {
    aliases.push({
      alias,
      targets: rows.map((row) => row.path).sort(compareNames),
      status: rows.length === 1 ? "resolved" : "ambiguous",
    });
  }
  const linkResolution = [];
  const linkStats = { resolved: 0, ambiguous: 0, unresolved: 0 };
  for (const row of notes) {
    for (const rawLink of row.links) {
      const key = normalizeLinkKey(rawLink, path.posix.dirname(row.path));
      const explicitPath =
        /^(?:\.\.?[\\/]|[\\/])/.test(rawLink) || key.includes("/");
      const candidates = [
        ...(pathIndex.get(key) ?? []),
        ...(explicitPath ? [] : (basenameIndex.get(key) ?? [])),
        ...(explicitPath ? [] : (aliasIndex.get(key) ?? [])),
      ];
      const unique = [
        ...new Map(
          candidates.map((candidate) => [candidate.path, candidate]),
        ).values(),
      ].sort((a, b) => compareNames(a.path, b.path));
      const status =
        unique.length === 1
          ? "resolved"
          : unique.length > 1
            ? "ambiguous"
            : "unresolved";
      linkStats[status] += 1;
      linkResolution.push({
        source: row.path,
        target: rawLink,
        candidates: unique.map((candidate) => candidate.path),
        status,
      });
    }
  }
  const aliasStats = { unique: 0, ambiguous: 0 };
  for (const alias of aliases)
    aliasStats[alias.status === "resolved" ? "unique" : "ambiguous"] += 1;
  return { aliases, aliasStats, links: linkResolution, linkStats };
}

function sourceFingerprint(result) {
  const lines = [];
  for (const row of result.manifest)
    lines.push(
      `file\t${row.path}\t${row.sha256 ?? row.status}\t${row.size ?? ""}`,
    );
  for (const exclusion of result.exclusions)
    lines.push(`excluded\t${exclusion.path}\t${exclusion.reason}`);
  return createHash("sha256")
    .update(lines.sort(compareNames).join("\n"))
    .digest("hex");
}

function buildReports(snapshot, result) {
  const { totals } = result;
  const excludedFiles = Object.values(result.exclusionCounts).reduce(
    (sum, value) => sum + value.files,
    0,
  );
  const totalObservedFiles = totals.files + excludedFiles;
  const filePercent =
    totalObservedFiles === 0
      ? 100
      : (totals.readableFiles / totalObservedFiles) * 100;
  const partial =
    totals.unreadable > 0 || result.exclusionCounts.unreadable.directories > 0;
  const bytePercent =
    totals.bytes === 0 ? 100 : (totals.readableBytes / totals.bytes) * 100;
  const fingerprint = sourceFingerprint(result);
  const coverage = {
    files: {
      total: totalObservedFiles,
      visible: totals.files,
      readable: totals.readableFiles,
      percent: Number(filePercent.toFixed(6)),
    },
    bytes: {
      total: totals.bytes,
      visible: totals.bytes,
      readable: totals.readableBytes,
      percent: partial ? null : Number(bytePercent.toFixed(6)),
    },
    code: { files: totals.codeFiles, bytes: totals.codeBytes },
  };
  const portableFileTypes = {};
  for (const [extension, count] of Object.entries(result.extensionCounts)) {
    addCount(
      portableFileTypes,
      PORTABLE_EXTENSIONS.has(extension) ? extension : "[other]",
      count,
    );
  }
  const counts = {
    files: totals.files,
    markdownFiles: totals.markdownFiles,
    readable: totals.readableFiles,
    invalidUtf8: totals.invalidUtf8,
    unreadable: totals.unreadable,
    analysisFailed: totals.analysisFailed,
    analysisSkippedLarge: totals.analysisSkippedLarge,
    excludedFiles,
    bytes: totals.bytes,
  };
  const resolved = resolveLinks(result.manifest);
  const privateReport = {
    schemaVersion: SCHEMA_VERSION,
    tool: TOOL,
    snapshot: { path: snapshot },
    sourceFingerprint: fingerprint,
    counts,
    coverage,
    fileTypes: portableFileTypes,
    featureCounts: result.featureCounts,
    exclusions: { counts: result.exclusionCounts, entries: result.exclusions },
    resolution: resolved,
    manifest: result.manifest,
  };
  const portableReport = {
    schemaVersion: SCHEMA_VERSION,
    tool: TOOL,
    counts,
    coverage,
    fileTypes: portableFileTypes,
    featureCounts: result.featureCounts,
    exclusions: result.exclusionCounts,
    resolution: { aliases: resolved.aliasStats, links: resolved.linkStats },
  };
  return { privateReport, portableReport };
}

async function validateOutput(filename, snapshot, otherOutput) {
  const absolute = path.resolve(filename);
  await assertNoSymlinkAncestors(absolute);
  if (path.relative(absolute, path.resolve(otherOutput)) === "")
    fail("duplicate-output-path");
  const snapshotReal = await fs.realpath(snapshot);
  const parent = path.dirname(absolute);
  let existingParent = parent;
  while (true) {
    try {
      const stat = await fs.stat(existingParent);
      if (!stat.isDirectory()) fail("output-parent-not-directory");
      break;
    } catch (error) {
      if (error?.code !== "ENOENT") fail("output-parent-unreadable");
      const next = path.dirname(existingParent);
      if (next === existingParent) fail("output-parent-missing");
      existingParent = next;
    }
  }
  const parentReal = await fs.realpath(existingParent);
  if (isInside(snapshotReal, parentReal) || isInside(snapshotReal, absolute))
    fail("output-inside-snapshot");
  try {
    const stat = await fs.lstat(absolute);
    if (stat.isSymbolicLink()) fail("output-is-symlink");
    if (stat.isDirectory()) fail("output-is-directory");
    if (stat.nlink > 1) fail("output-is-hardlink");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  return absolute;
}

async function assertNoSymlinkAncestors(target) {
  const parsed = path.parse(target);
  const suffix = target
    .slice(parsed.root.length)
    .split(path.sep)
    .filter(Boolean);
  let current = parsed.root;
  for (const segment of suffix) {
    current = path.join(current, segment);
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink()) fail("symlink-path-ancestor");
    } catch (error) {
      if (error?.code === "ENOENT") break;
      if (error?.code === "symlink-path-ancestor") throw error;
      fail("path-unreadable");
    }
  }
}

async function atomicWrite(filename, content) {
  const parent = path.dirname(filename);
  const temporary = path.join(
    parent,
    `.${path.basename(filename)}.${process.pid}.${randomUUID()}.tmp`,
  );
  let handle;
  try {
    handle = await fs.open(temporary, "wx", 0o600);
    await handle.writeFile(content, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    try {
      const target = await fs.lstat(filename);
      if (target.isSymbolicLink()) fail("output-is-symlink");
      if (target.nlink > 1) fail("output-is-hardlink");
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    await fs.rename(temporary, filename);
  } catch (error) {
    if (handle) await handle.close().catch(() => {});
    await fs.unlink(temporary).catch(() => {});
    throw error;
  }
}

function parseArgs(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!["--snapshot", "--private-output", "--portable-output"].includes(arg))
      fail("unknown-argument");
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) fail("missing-argument-value");
    if (values[arg]) fail("duplicate-argument");
    values[arg] = value;
    index += 1;
  }
  if (
    !values["--snapshot"] ||
    !values["--private-output"] ||
    !values["--portable-output"]
  )
    fail("missing-required-argument");
  return values;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const snapshot = path.resolve(args["--snapshot"]);
  await assertNoSymlinkAncestors(snapshot);
  const privateOutput = await validateOutput(
    args["--private-output"],
    snapshot,
    args["--portable-output"],
  );
  const portableOutput = await validateOutput(
    args["--portable-output"],
    snapshot,
    args["--private-output"],
  );
  const rootStat = await fs.lstat(snapshot).catch(() => null);
  if (!rootStat) fail("snapshot-unreadable");
  if (rootStat.isSymbolicLink()) fail("snapshot-is-symlink");
  if (!rootStat.isDirectory()) fail("snapshot-not-directory");
  const result = await inventorySnapshot(snapshot);
  if (result.unstableSource) fail("source-changed-during-scan");
  const reports = buildReports(snapshot, result);
  await atomicWrite(
    privateOutput,
    `${JSON.stringify(reports.privateReport, null, 2)}\n`,
  );
  await atomicWrite(
    portableOutput,
    `${JSON.stringify(reports.portableReport, null, 2)}\n`,
  );
}

try {
  await main();
} catch (error) {
  process.stderr.write(
    `inventory failed: ${error?.code && /^[a-z0-9-]+$/.test(error.code) ? error.code : "operation-failed"}\n`,
  );
  process.exitCode = 1;
}
