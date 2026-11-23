import { createHash } from "node:crypto";
import { promises as fs, createReadStream } from "node:fs";
import path from "node:path";
import { TextDecoder } from "node:util";

const TOOL = "momentum-vault-dry-run";
const SCHEMA_VERSION = 1;
const SOURCE_NAMESPACE = "vault";
const BATCH_SCOPE = "m26-01-baseline";
const MAX_ANALYSIS_BYTES = 8 * 1024 * 1024;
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
const clean = (value) =>
  String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();
const keyText = (value) =>
  clean(value)
    .normalize("NFC")
    .replaceAll("\\", "/")
    .replace(/^\/+/, "")
    .replace(/\/{2,}/g, "/")
    .toLocaleLowerCase("en-US");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const textSha = (value) => sha(Buffer.from(value, "utf8"));
const json = (value) => JSON.stringify(value, null, 2) + "\n";

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function inside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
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

async function validateOutput(filename, snapshot, other) {
  const absolute = path.resolve(filename);
  await assertNoSymlinkAncestors(absolute);
  if (path.resolve(other) === absolute) fail("duplicate-output-path");
  const realSnapshot = await fs.realpath(snapshot);
  let parent = path.dirname(absolute);
  while (true) {
    try {
      if (!(await fs.stat(parent)).isDirectory())
        fail("output-parent-not-directory");
      break;
    } catch (error) {
      if (error?.code !== "ENOENT") fail("output-parent-unreadable");
      const next = path.dirname(parent);
      if (next === parent) fail("output-parent-missing");
      parent = next;
    }
  }
  if (inside(realSnapshot, await fs.realpath(parent)))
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

async function writeOutput(filename, contents) {
  const temporary = path.join(
    path.dirname(filename),
    `.${path.basename(filename)}.${process.pid}.tmp`,
  );
  await fs.writeFile(temporary, contents, {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });
  try {
    await fs.rename(temporary, filename);
  } catch (error) {
    await fs.unlink(temporary).catch(() => {});
    throw error;
  }
}

function parseArgs(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index];
    if (
      ![
        "--snapshot",
        "--pilot",
        "--private-output",
        "--portable-output",
        "--prior-manifest",
      ].includes(name)
    )
      fail("unknown-argument");
    const value = argv[index + 1];
    if (!value || value.startsWith("--") || values[name])
      fail("missing-or-duplicate-argument");
    values[name] = value;
  }
  for (const name of [
    "--snapshot",
    "--pilot",
    "--private-output",
    "--portable-output",
  ])
    if (!values[name]) fail("missing-required-argument");
  return values;
}

async function readJson(filename) {
  return JSON.parse(await fs.readFile(filename, "utf8"));
}

async function hashFile(filename, decodeText) {
  const before = await fs.lstat(filename);
  if (!before.isFile()) return null;
  const hash = createHash("sha256");
  const decoder = decodeText ? new TextDecoder("utf-8", { fatal: true }) : null;
  const chunks = [];
  let bytes = 0;
  let validUtf8 = true;
  let stream;
  try {
    stream = createReadStream(filename);
    for await (const chunk of stream) {
      hash.update(chunk);
      bytes += chunk.length;
      if (decoder && validUtf8 && bytes <= MAX_ANALYSIS_BYTES) {
        try {
          chunks.push(decoder.decode(chunk, { stream: true }));
        } catch {
          validUtf8 = false;
        }
      }
    }
    if (decoder && validUtf8) {
      try {
        if (bytes <= MAX_ANALYSIS_BYTES) chunks.push(decoder.decode());
        else decoder.decode();
      } catch {
        validUtf8 = false;
      }
    }
  } catch {
    stream?.destroy();
    return null;
  }
  const after = await fs.lstat(filename).catch(() => null);
  const stable =
    after?.isFile() &&
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.size === after.size &&
    before.mtimeMs === after.mtimeMs;
  return {
    size: bytes,
    sha256: hash.digest("hex"),
    text:
      decoder && validUtf8 && bytes <= MAX_ANALYSIS_BYTES
        ? chunks.join("")
        : null,
    stable,
  };
}

async function collectFiles(snapshot) {
  const files = [];
  const excluded = [];
  async function visit(directory) {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      excluded.push({ path: rel(directory), reason: "unreadable" });
      return;
    }
    entries.sort((a, b) =>
      cmp(a.name.normalize("NFC"), b.name.normalize("NFC")),
    );
    for (const entry of entries) {
      const filename = path.join(directory, entry.name);
      const relative = rel(filename);
      if (entry.isSymbolicLink()) {
        excluded.push({ path: relative, reason: "symlink" });
        continue;
      }
      if (entry.isDirectory()) {
        const reason =
          EXCLUDED.has(entry.name.toLocaleLowerCase("en-US")) ||
          entry.name.startsWith(".")
            ? "excluded-directory"
            : null;
        if (reason) {
          excluded.push({ path: relative, reason });
          continue;
        }
        await visit(filename);
      } else if (entry.isFile()) {
        const extension =
          path.extname(entry.name).slice(1).toLocaleLowerCase("en-US") ||
          "[none]";
        const hashed = await hashFile(
          filename,
          extension === "md" || extension === "markdown",
        );
        if (!hashed) {
          excluded.push({ path: relative, reason: "unreadable" });
          continue;
        }
        if (!hashed.stable) fail("source-changed-during-scan");
        files.push({
          path: relative,
          lookupPath: keyText(relative),
          text: hashed.text,
          size: hashed.size,
          sha256: hashed.sha256,
          extension,
        });
      }
    }
  }
  const rel = (filename) =>
    path.relative(snapshot, filename).split(path.sep).join("/");
  await visit(snapshot);
  files.sort((a, b) => cmp(a.lookupPath, b.lookupPath) || cmp(a.path, b.path));
  excluded.sort(
    (a, b) => cmp(keyText(a.path), keyText(b.path)) || cmp(a.reason, b.reason),
  );
  return { files, excluded };
}

function frontmatter(text) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return { body: text, values: {} };
  const end = lines.findIndex(
    (line, index) => index > 0 && /^\s*(?:---|\.\.\.)\s*$/.test(line),
  );
  if (end < 0) return { body: text, values: {} };
  const values = {};
  for (let index = 1; index < end; index += 1) {
    const match = /^\s*([A-Za-z][\w-]*)\s*:\s*(.*?)\s*$/.exec(lines[index]);
    if (!match) continue;
    const name = match[1].toLocaleLowerCase("en-US");
    if (!["id", "source-id", "uuid", "uid", "aliases", "alias"].includes(name))
      continue;
    let value = match[2].replace(/^['"]|['"]$/g, "").trim();
    if (value.startsWith("[") && value.endsWith("]"))
      value = value
        .slice(1, -1)
        .split(",")
        .map((item) => item.replace(/^['"]|['"]$/g, "").trim())
        .filter(Boolean);
    if (!value) {
      const list = [];
      for (let next = index + 1; next < end; next += 1) {
        const item = /^\s*[-*]\s+(.+?)\s*$/.exec(lines[next]);
        if (!item) break;
        list.push(item[1].replace(/^['"]|['"]$/g, "").trim());
        index = next;
      }
      value = list;
    }
    values[name] = value;
  }
  return { body: lines.slice(end + 1).join("\n"), values };
}

function visibleMarkdown(text) {
  const masked = text
    .replace(/<!--[\s\S]*?-->/g, (match) => match.replace(/[^\n]/g, " "))
    .replace(/%%[\s\S]*?%%/g, (match) => match.replace(/[^\n]/g, " "));
  const lines = masked.split(/\r?\n/);
  const visible = [];
  let fence = null;
  for (const line of lines) {
    const open = /^\s*(`{3,}|~{3,})/.exec(line);
    if (!fence && open) {
      fence = { ch: open[1][0], n: open[1].length };
      visible.push("");
      continue;
    }
    if (fence) {
      if (new RegExp(`^\\s*${fence.ch}{${fence.n},}\\s*$`).test(line))
        fence = null;
      visible.push("");
      continue;
    }
    visible.push(line.replace(/(`+)([\s\S]*?)\1/g, ""));
  }
  return visible.join("\n");
}

function taskRows(body) {
  const rows = [];
  const pattern =
    /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[([ xX>!?-])\](?:[ \t]+|$)(.*?)$/gm;
  let match;
  while ((match = pattern.exec(body))) {
    const line = match[0];
    const id = /\s\^([A-Za-z0-9_-]+)\s*$/.exec(line)?.[1] ?? null;
    const text = clean(match[2]).replace(/\s+\^[A-Za-z0-9_-]+\s*$/, "");
    rows.push({
      text,
      toggle: match[1].toLowerCase(),
      explicitId: id,
      line: body.slice(0, match.index).split("\n").length,
    });
  }
  return rows;
}

function splitLink(raw) {
  const cleanRaw = clean(raw);
  const pipe = cleanRaw.indexOf("|");
  const target = pipe < 0 ? cleanRaw : cleanRaw.slice(0, pipe).trim();
  const label = pipe < 0 ? null : cleanRaw.slice(pipe + 1).trim();
  const hash = target.indexOf("#");
  return {
    target: hash < 0 ? target : target.slice(0, hash),
    fragment: hash < 0 ? null : target.slice(hash + 1),
    label,
  };
}

function anchorSet(body) {
  const headings = new Set();
  const blocks = new Set();
  for (const line of body.split(/\r?\n/)) {
    const heading = /^\s*#+\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) headings.add(keyText(heading[1]).replaceAll(" ", "-"));
    const block = /\^([A-Za-z0-9_-]+)\s*$/.exec(line);
    if (block) blocks.add(keyText(block[1]));
  }
  return { headings, blocks };
}

function sourceFingerprint(files, excluded) {
  return textSha(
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
  );
}

function uniqueCandidates(values) {
  return [...new Set(values)].sort(cmp);
}

function buildRecords(files) {
  const markdown = files.filter((file) =>
    ["md", "markdown"].includes(file.extension),
  );
  const notes = [];
  const pathCollisions = [];
  const pathIndex = new Map();
  for (const file of markdown) {
    if (file.text === null) continue;
    const decoded = file.text;
    const fm = frontmatter(decoded);
    const body = visibleMarkdown(fm.body);
    const values = fm.values;
    const explicit =
      [values.id, values["source-id"], values.uuid, values.uid]
        .flat()
        .map(clean)
        .filter(Boolean)[0] ?? null;
    const aliases = [values.aliases, values.alias]
      .flat()
      .map(clean)
      .filter(Boolean);
    const note = {
      file,
      decoded,
      body,
      values,
      explicit,
      aliases,
      anchors: anchorSet(body),
      tasks: taskRows(body),
    };
    notes.push(note);
    const lookup = keyText(file.path);
    const existing = pathIndex.get(lookup) ?? [];
    existing.push(note);
    pathIndex.set(lookup, existing);
  }
  for (const [lookup, rows] of pathIndex)
    if (rows.length > 1)
      pathCollisions.push({
        type: "path",
        lookup,
        paths: rows.map((row) => row.file.path).sort(cmp),
        reason: "case-or-unicode-normalization-collision",
      });
  const idIndex = new Map();
  for (const note of notes)
    if (note.explicit)
      idIndex.set(note.explicit, [...(idIndex.get(note.explicit) ?? []), note]);
  const idCollisions = [...idIndex.entries()]
    .filter(([, rows]) => rows.length > 1)
    .map(([id, rows]) => ({
      type: "note-id",
      id,
      paths: rows.map((row) => row.file.path).sort(cmp),
      reason: "duplicate-explicit-id",
    }));
  const recordByNote = new Map();
  const records = [];
  for (const note of notes.sort((a, b) =>
    cmp(a.file.lookupPath, b.file.lookupPath),
  )) {
    const explicitUnique =
      note.explicit && idIndex.get(note.explicit)?.length === 1;
    const identity = explicitUnique
      ? { type: "note-id", value: note.explicit }
      : { type: "note-path", value: note.file.lookupPath };
    const key = `note:${identity.type === "note-id" ? `id:${keyText(identity.value)}` : `path:${identity.value}`}`;
    const record = {
      kind: "note",
      key,
      sourcePath: note.file.path,
      checksum: note.file.sha256,
      contentFamily: "note",
      disposition: "original-preserved",
      destination: { type: "library-source" },
      identity,
      aliases: [...new Set(note.aliases)].sort(cmp),
      flags: [],
    };
    recordByNote.set(note, record);
    records.push(record);
  }
  for (const note of notes) {
    const parent = recordByNote.get(note);
    const textCounts = new Map();
    for (const task of note.tasks)
      textCounts.set(
        keyText(task.text),
        (textCounts.get(keyText(task.text)) ?? 0) + 1,
      );
    for (const task of note.tasks) {
      const explicitUnique =
        task.explicitId &&
        notes.flatMap((candidate) =>
          candidate.tasks.filter((row) => row.explicitId === task.explicitId),
        ).length === 1;
      const identity = explicitUnique
        ? { type: "task-id", value: task.explicitId }
        : {
            type: "task-fallback",
            value: `${parent.key}|${task.text}|${task.toggle}|${task.line}`,
          };
      const record = {
        kind: "task",
        key: `task:${identity.type === "task-id" ? `id:${keyText(identity.value)}` : textSha(identity.value)}`,
        sourcePath: note.file.path,
        checksum: textSha(`${task.toggle}\n${task.text}`),
        contentFamily: "task",
        disposition: "usable-in-momentum",
        destination: { type: "quest", parentKey: parent.key },
        identity,
        task: { text: task.text, toggle: task.toggle, line: task.line },
        flags: [],
      };
      if (!task.explicitId) record.flags.push("unkeyed-task");
      if ((textCounts.get(keyText(task.text)) ?? 0) > 1)
        record.flags.push("duplicate-task-text");
      records.push(record);
    }
  }
  records.sort((a, b) => cmp(a.key, b.key));
  return {
    notes,
    records,
    recordByNote,
    collisions: [...pathCollisions, ...idCollisions],
  };
}

function resolveRelationships(files, built) {
  const { notes, recordByNote } = built;
  const pathIndex = new Map();
  const basenameIndex = new Map();
  const aliasIndex = new Map();
  for (const note of notes) {
    const record = recordByNote.get(note);
    const full = keyText(note.file.path)
      .replace(/\.md(own)?$/i, "")
      .replace(/\.markdown$/i, "");
    const base = keyText(path.posix.basename(full));
    for (const value of [full, `${full}.md`])
      pathIndex.set(value, [...(pathIndex.get(value) ?? []), record]);
    basenameIndex.set(base, [...(basenameIndex.get(base) ?? []), record]);
    for (const alias of note.aliases)
      aliasIndex.set(keyText(alias), [
        ...(aliasIndex.get(keyText(alias)) ?? []),
        record,
      ]);
  }
  const relationships = [];
  const unresolved = [];
  const attachments = [];
  for (const note of notes) {
    const source = recordByNote.get(note);
    const links = /!?\[\[([^\]\n]+)\]\]/g;
    let match;
    while ((match = links.exec(note.body))) {
      const embedded = note.body[match.index] === "!";
      const split = splitLink(match[1]);
      const targetKey = keyText(split.target);
      const explicit =
        /^(?:\.\.?[\\/]|[\\/])/.test(split.target) || targetKey.includes("/");
      const candidates = uniqueCandidates(
        [
          ...(pathIndex.get(
            explicit
              ? keyText(
                  path.posix.join(
                    path.posix.dirname(note.file.path),
                    split.target,
                  ),
                )
              : targetKey,
          ) ?? []),
          ...(explicit ? [] : (basenameIndex.get(targetKey) ?? [])),
          ...(explicit ? [] : (aliasIndex.get(targetKey) ?? [])),
        ].map((record) => record.key),
      );
      const directPath = keyText(path.posix.normalize(split.target));
      const relativePath = keyText(
        path.posix.normalize(
          path.posix.join(path.posix.dirname(note.file.path), split.target),
        ),
      );
      const attachmentCandidate = embedded
        ? files.find(
            (file) =>
              file.lookupPath === directPath ||
              file.lookupPath === relativePath ||
              file.lookupPath === `${directPath}.md` ||
              file.lookupPath === `${relativePath}.md`,
          )
        : null;
      let status =
        embedded && attachmentCandidate
          ? "resolved"
          : candidates.length === 1
            ? "resolved"
            : candidates.length > 1
              ? "ambiguous"
              : "unresolved";
      let reason = status === "unresolved" ? "missing-target" : null;
      if (candidates.length === 1 && split.fragment) {
        const targetNote = notes.find(
          (candidate) => recordByNote.get(candidate).key === candidates[0],
        );
        const fragmentKey = keyText(split.fragment.replace(/^\^/, ""));
        const anchorFound = split.fragment.startsWith("^")
          ? targetNote.anchors.blocks.has(fragmentKey)
          : targetNote.anchors.headings.has(fragmentKey.replaceAll(" ", "-"));
        if (!anchorFound) {
          status = "unresolved";
          reason = split.fragment.startsWith("^")
            ? "missing-block"
            : "missing-heading";
        }
      }
      const relation = {
        sourceKey: source.key,
        target: split.target,
        fragment: split.fragment,
        label: split.label,
        relationType: embedded ? "embed" : "link",
        candidates,
        status,
        ...(reason ? { reason } : {}),
      };
      relationships.push(relation);
      if (status !== "resolved") unresolved.push(relation);
      if (embedded) {
        if (attachmentCandidate)
          attachments.push({
            sourceKey: source.key,
            sourcePath: attachmentCandidate.path,
            size: attachmentCandidate.size,
            sha256: attachmentCandidate.sha256,
            mediaType:
              attachmentCandidate.extension === "png"
                ? "image/png"
                : `application/${attachmentCandidate.extension}`,
            status: "hashed",
          });
        else
          attachments.push({
            sourceKey: source.key,
            sourcePath: split.target,
            size: null,
            sha256: null,
            mediaType: null,
            status: "unresolved",
          });
      }
    }
  }
  relationships.sort((a, b) =>
    cmp(
      `${a.sourceKey}\t${a.target}\t${a.fragment ?? ""}`,
      `${b.sourceKey}\t${b.target}\t${b.fragment ?? ""}`,
    ),
  );
  attachments.sort((a, b) =>
    cmp(`${a.sourceKey}\t${a.sourcePath}`, `${b.sourceKey}\t${b.sourcePath}`),
  );
  return { relationships, unresolved, attachments };
}

function validatePrior(prior, current, sourceNamespace, batchScope) {
  if (!prior) return { renameCandidates: [], changedUnkeyedTasks: [] };
  if (
    prior.schemaVersion !== SCHEMA_VERSION ||
    prior.tool !== TOOL ||
    prior.batch?.sourceNamespace !== sourceNamespace ||
    prior.batch?.scope !== batchScope
  )
    fail("invalid-prior-manifest");
  const oldRecords = Array.isArray(prior.records) ? prior.records : [];
  const renameCandidates = [];
  const changedUnkeyedTasks = [];
  for (const record of current.records) {
    const sameIdentity = oldRecords.filter(
      (old) =>
        old.kind === record.kind &&
        record.identity?.type?.endsWith("id") &&
        old.identity?.type === record.identity.type &&
        old.identity.value === record.identity.value,
    );
    for (const old of sameIdentity)
      if (
        old.sourcePath !== record.sourcePath &&
        old.checksum === record.checksum
      )
        renameCandidates.push({
          kind: record.kind,
          key: record.key,
          from: old.sourcePath,
          to: record.sourcePath,
          evidence: "same-explicit-id-and-checksum",
          status: "proposed",
        });
    if (record.kind === "task" && record.identity?.type === "task-fallback") {
      const oldTasks = oldRecords.filter(
        (old) => old.kind === "task" && old.sourcePath === record.sourcePath,
      );
      if (
        oldTasks.length &&
        !oldTasks.some(
          (old) =>
            old.task?.text === record.task?.text &&
            old.task?.toggle === record.task?.toggle,
        )
      )
        changedUnkeyedTasks.push({
          key: record.key,
          sourcePath: record.sourcePath,
          reason: "changed-unkeyed-task",
          status: "unresolved",
        });
    }
  }
  return { renameCandidates, changedUnkeyedTasks };
}

function portable(report) {
  return {
    schemaVersion: report.schemaVersion,
    tool: report.tool,
    counts: report.counts,
    statuses: report.statuses,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const snapshot = path.resolve(args["--snapshot"]);
  await assertNoSymlinkAncestors(snapshot);
  const stat = await fs.lstat(snapshot).catch(() => null);
  if (!stat || !stat.isDirectory() || stat.isSymbolicLink())
    fail("snapshot-not-directory");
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
  const pilot = await readJson(args["--pilot"]);
  if (pilot.formatVersion !== 1) fail("unsupported-pilot");
  const sourceNamespace =
    clean(pilot.sourceNamespace || SOURCE_NAMESPACE) || SOURCE_NAMESPACE;
  const batchScope =
    clean(pilot.batchScope || pilot.scope || BATCH_SCOPE) || BATCH_SCOPE;
  const collected = await collectFiles(snapshot);
  const fingerprint = sourceFingerprint(collected.files, collected.excluded);
  const batchId = textSha(
    `${batchScope}\0${sourceNamespace}\0${fingerprint}\0${pilot.formatVersion}`,
  ).slice(0, 32);
  const built = buildRecords(collected.files);
  const links = resolveRelationships(collected.files, built);
  const prior = args["--prior-manifest"]
    ? await readJson(args["--prior-manifest"])
    : null;
  const history = validatePrior(
    prior,
    { records: built.records },
    sourceNamespace,
    batchScope,
  );
  const projectPaths = new Set((pilot.projectSources ?? []).map(keyText));
  const questTexts = new Set(
    (pilot.quests ?? []).map((quest) => keyText(quest.checkbox)),
  );
  for (const record of built.records) {
    if (
      record.kind === "note" &&
      projectPaths.has(keyText(record.sourcePath))
    ) {
      record.contentFamily = "project";
      record.disposition = "usable-in-momentum";
      record.destination = { type: "project" };
    }
    if (record.kind === "task" && questTexts.has(keyText(record.task.text)))
      record.destination = {
        type: "quest",
        parentKey: `note:path:${keyText(record.sourcePath)}`,
      };
  }
  const records = built.records;
  const unresolved = [...links.unresolved, ...history.changedUnkeyedTasks].sort(
    (a, b) => cmp(JSON.stringify(a), JSON.stringify(b)),
  );
  const report = {
    schemaVersion: SCHEMA_VERSION,
    tool: TOOL,
    batch: {
      id: batchId,
      sourceNamespace,
      scope: batchScope,
      pilotFormatVersion: pilot.formatVersion,
    },
    source: {
      fingerprint,
      files: collected.files.map(
        ({ path: filePath, lookupPath, size, sha256, extension }) => ({
          path: filePath,
          lookupPath,
          size,
          sha256,
          extension,
        }),
      ),
      exclusions: collected.excluded,
    },
    records,
    relationships: links.relationships,
    attachments: links.attachments,
    unresolved,
    collisions: built.collisions.sort((a, b) =>
      cmp(JSON.stringify(a), JSON.stringify(b)),
    ),
    renameCandidates: history.renameCandidates.sort((a, b) =>
      cmp(JSON.stringify(a), JSON.stringify(b)),
    ),
    counts: {
      files: collected.files.length,
      records: records.length,
      notes: records.filter((r) => r.kind === "note").length,
      tasks: records.filter((r) => r.kind === "task").length,
      relationships: links.relationships.length,
      attachments: links.attachments.length,
      unresolved: unresolved.length,
      collisions: built.collisions.length,
      renameCandidates: history.renameCandidates.length,
      excluded: collected.excluded.length,
    },
    statuses: {
      resolved: links.relationships.filter((r) => r.status === "resolved")
        .length,
      ambiguous: links.relationships.filter((r) => r.status === "ambiguous")
        .length,
      unresolved: unresolved.length,
      hashedAttachments: links.attachments.filter((a) => a.status === "hashed")
        .length,
    },
  };
  await writeOutput(privateOutput, json(report));
  await writeOutput(portableOutput, json(portable(report)));
}

try {
  await main();
} catch (error) {
  process.stderr.write(
    `dry-run failed: ${error?.code && /^[a-z0-9-]+$/.test(error.code) ? error.code : "operation-failed"}\n`,
  );
  process.exitCode = 1;
}
