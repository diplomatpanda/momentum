import { createHash, randomUUID } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TextDecoder } from "node:util";
import { compareEmbedOccurrences } from "./embed-manifest.mjs";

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

async function writeOutput(filename, contents, snapshot, other) {
  const temporary = path.join(
    path.dirname(filename),
    `.${path.basename(filename)}.${randomUUID()}.tmp`,
  );
  let handle;
  let created = false;
  try {
    handle = await fs.open(temporary, "wx", 0o600);
    created = true;
    await handle.writeFile(contents, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await validateOutput(filename, snapshot, other);
    await fs.rename(temporary, filename);
  } catch (error) {
    await handle?.close().catch(() => {});
    if (created) await fs.unlink(temporary).catch(() => {});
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

function sameFile(first, second) {
  return (
    second?.isFile() &&
    first.dev === second.dev &&
    first.ino === second.ino &&
    first.size === second.size &&
    first.mtimeMs === second.mtimeMs &&
    first.ctimeMs === second.ctimeMs
  );
}

async function hashFile(filename, decodeText) {
  const before = await fs.lstat(filename);
  if (!before.isFile()) return null;
  const hash = createHash("sha256");
  const decoder = decodeText ? new TextDecoder("utf-8", { fatal: true }) : null;
  const chunks = [];
  let bytes = 0;
  let validUtf8 = true;
  let handle;
  try {
    handle = await fs.open(
      filename,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
    );
    if (!sameFile(before, await handle.stat())) return { stable: false };
    const stream = handle.createReadStream({ autoClose: false });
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
    return null;
  } finally {
    await handle?.close();
  }
  const after = await fs.lstat(filename).catch(() => null);
  return {
    size: bytes,
    sha256: hash.digest("hex"),
    text:
      decoder && validUtf8 && bytes <= MAX_ANALYSIS_BYTES
        ? chunks.join("")
        : null,
    analysisIssue: !decoder
      ? null
      : bytes > MAX_ANALYSIS_BYTES
        ? "markdown-analysis-size-limit"
        : validUtf8
          ? null
          : "invalid-markdown-utf8",
    stable: sameFile(before, after) && bytes === before.size,
  };
}

async function collectFiles(snapshot, requestedProperties = []) {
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
          note:
            hashed.text === null
              ? null
              : parseNote(hashed.text, requestedProperties),
          analysisIssue: hashed.analysisIssue,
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

function inlineFrontmatterValues(value) {
  const contents = value.slice(1, -1).trim();
  const entry =
    /\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)'|([^,]+?))\s*(?:,|$)/gy;
  const values = [];
  while (entry.lastIndex < contents.length) {
    const match = entry.exec(contents);
    const plain = match?.[3]?.trim();
    if (!match || (plain && "\"'[]{}".includes(plain[0]))) return [];
    if (match[1] !== undefined) {
      try {
        values.push(JSON.parse(`"${match[1]}"`));
      } catch {
        return [];
      }
    } else if (match[2] !== undefined) {
      values.push(match[2].replaceAll("''", "'"));
    } else {
      values.push(plain);
    }
  }
  return values.filter(Boolean);
}

function frontmatter(text, requestedProperties = []) {
  const requested = new Set(
    requestedProperties.map((value) => clean(value).toLocaleLowerCase("en-US")),
  );
  const allowed = new Set([
    "id",
    "source-id",
    "uuid",
    "uid",
    "aliases",
    "alias",
    ...requested,
  ]);
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const source = bom ? text.slice(1) : text;
  const lines = source.split(/\r?\n/);
  if (lines[0]?.trim() !== "---")
    return { body: text, bodyStart: 0, values: {} };
  const end = lines.findIndex(
    (line, index) => index > 0 && /^\s*(?:---|\.\.\.)\s*$/.test(line),
  );
  if (end < 0) return { body: text, bodyStart: 0, values: {} };
  const values = {};
  for (let index = 1; index < end; index += 1) {
    const match = /^\s*([A-Za-z][\w-]*)\s*:\s*(.*?)\s*$/.exec(lines[index]);
    if (!match) continue;
    const name = match[1].toLocaleLowerCase("en-US");
    if (!allowed.has(name)) continue;
    let value = match[2].replace(/^['"]|['"]$/g, "").trim();
    if (value.startsWith("[") && value.endsWith("]"))
      value = inlineFrontmatterValues(value);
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
  let bodyStart = 0;
  for (let index = 0; index <= end; index += 1) {
    bodyStart += lines[index].length;
    if (index < end) bodyStart += source[bodyStart] === "\r" ? 2 : 1;
  }
  if (source[bodyStart] === "\r" && source[bodyStart + 1] === "\n")
    bodyStart += 2;
  else if (source[bodyStart] === "\n" || source[bodyStart] === "\r")
    bodyStart += 1;
  bodyStart += bom.length;
  return { body: text.slice(bodyStart), bodyStart, values };
}

function visibleMarkdown(text) {
  const masked = text
    .replace(/<!--[\s\S]*?-->/g, (match) => match.replace(/[^\n]/g, " "))
    .replace(/%%[\s\S]*?%%/g, (match) => match.replace(/[^\n]/g, " "));
  const lines = masked.split(/(\r\n|\n|\r)/);
  const visible = [];
  let fence = null;
  for (let index = 0; index < lines.length; index += 2) {
    const line = lines[index];
    const separator = lines[index + 1] ?? "";
    const open = /^\s*(`{3,}|~{3,})/.exec(line);
    if (!fence && open) {
      fence = { ch: open[1][0], n: open[1].length };
      visible.push(line.replace(/[^\r\n]/g, " "), separator);
      continue;
    }
    if (fence) {
      if (new RegExp(`^\\s*${fence.ch}{${fence.n},}\\s*$`).test(line))
        fence = null;
      visible.push(line.replace(/[^\r\n]/g, " "), separator);
      continue;
    }
    visible.push(
      line.replace(/(`+)([\s\S]*?)\1/g, (match) =>
        match.replace(/[^\r\n]/g, " "),
      ),
      separator,
    );
  }
  return visible.join("");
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
  const authored = String(raw ?? "");
  const cleanRaw = clean(authored);
  const pipe = cleanRaw.indexOf("|");
  const target = pipe < 0 ? cleanRaw : cleanRaw.slice(0, pipe).trim();
  const label = pipe < 0 ? null : cleanRaw.slice(pipe + 1).trim();
  const hash = target.indexOf("#");
  return {
    target: hash < 0 ? target : target.slice(0, hash),
    fragment: hash < 0 ? null : target.slice(hash + 1),
    label,
    rawTarget: hash < 0 ? target : target.slice(0, hash),
    rawFragment: hash < 0 ? null : target.slice(hash + 1),
    rawLabel: label,
    rawPipe: label,
    displayWidthPx:
      label &&
      /^\d{1,4}$/.test(label) &&
      Number(label) >= 1 &&
      Number(label) <= 8192
        ? Number(label)
        : null,
  };
}

function locator(text, index) {
  const before = text.slice(0, index);
  const line = (before.match(/\n/g) ?? []).length + 1;
  const lastBreak = Math.max(
    before.lastIndexOf("\n"),
    before.lastIndexOf("\r"),
  );
  return `line:${line}:${index - lastBreak - 1}`;
}

function compareLocators(first, second) {
  const [, firstLine, firstColumn] = /^line:(\d+):(\d+)$/.exec(first) ?? [];
  const [, secondLine, secondColumn] = /^line:(\d+):(\d+)$/.exec(second) ?? [];
  return (
    Number(firstLine) - Number(secondLine) ||
    Number(firstColumn) - Number(secondColumn)
  );
}

function extractLinks(body, original = body, originalOffset = 0) {
  const wiki = /!?\[\[([^\]\n]+)\]\]/g;
  const inline =
    /!?\[([^\]\n]*)\]\((?:<([^>\n]+)>|([^\s)]+))(?:\s+(?:"([^"\n]*)"|'([^'\n]*)'))?\)/g;
  const result = [];
  for (const match of body.matchAll(wiki)) {
    if (body[match.index - 1] !== "\\")
      result.push({
        ...splitLink(match[1]),
        embedded: match[0][0] === "!",
        occurrenceLocator: locator(original, originalOffset + match.index),
        rawReference: original.slice(
          originalOffset + match.index,
          originalOffset + match.index + match[0].length,
        ),
      });
  }
  for (const match of body.matchAll(inline)) {
    if (body[match.index - 1] === "\\") continue;
    const start = originalOffset + match.index;
    const embedded = match[0][0] === "!";
    const rawReference = original.slice(start, start + match[0].length);
    const labelStart = embedded ? 2 : 1;
    const rawLabel = rawReference.slice(
      labelStart,
      labelStart + match[1].length,
    );
    result.push({
      ...splitLink(match[2] ?? match[3]),
      label: match[1] || null,
      rawLabel: rawLabel || null,
      rawPipe: null,
      altText: match[1] || null,
      caption: match[4] ?? match[5] ?? null,
      displayWidthPx: null,
      embedded,
      occurrenceLocator: locator(original, start),
      rawReference,
    });
  }
  result.sort((a, b) =>
    compareLocators(a.occurrenceLocator, b.occurrenceLocator),
  );
  return result;
}

function parseNote(text, requestedProperties = []) {
  const { body, bodyStart, values } = frontmatter(text, requestedProperties);
  const visible = visibleMarkdown(body);
  return {
    explicit:
      [values.id, values["source-id"], values.uuid, values.uid]
        .flat()
        .map(clean)
        .filter(Boolean)[0] ?? null,
    aliases: [values.aliases, values.alias].flat().map(clean).filter(Boolean),
    anchors: anchorSet(visible),
    tasks: taskRows(visible),
    links: extractLinks(visible, text, bodyStart),
    ...(requestedProperties.length
      ? {
          properties: Object.fromEntries(
            requestedProperties
              .map((property) => clean(property).toLocaleLowerCase("en-US"))
              .filter((property) => Object.hasOwn(values, property))
              .map((property) => [property, values[property]]),
          ),
        }
      : {}),
  };
}

function anchorSet(body) {
  const headings = new Set();
  const blocks = new Set();
  const duplicateHeadings = new Set();
  const duplicateBlocks = new Set();
  for (const line of body.split(/\r?\n/)) {
    const heading = /^\s*#+\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      const key = keyText(heading[1]).replaceAll(" ", "-");
      if (headings.has(key)) duplicateHeadings.add(key);
      headings.add(key);
    }
    const block = /\^([A-Za-z0-9_-]+)\s*$/.exec(line);
    if (block) {
      const key = keyText(block[1]);
      if (blocks.has(key)) duplicateBlocks.add(key);
      blocks.add(key);
    }
  }
  return { headings, blocks, duplicateHeadings, duplicateBlocks };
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

function indexRecord(index, key, record) {
  let entries = index.get(key);
  if (!entries) {
    entries = [];
    index.set(key, entries);
  }
  entries.push(record);
}

function identityText(value) {
  return clean(value).normalize("NFC").toLocaleLowerCase("en-US");
}

function buildRecords(files) {
  const markdown = files.filter((file) =>
    ["md", "markdown"].includes(file.extension),
  );
  const notes = [];
  const pathCollisions = [];
  const pathIndex = new Map();
  const idIndex = new Map();
  for (const file of markdown) {
    if (!file.note) continue;
    const note = { file, ...file.note };
    notes.push(note);
    indexRecord(pathIndex, file.lookupPath, note);
    if (note.explicit) indexRecord(idIndex, identityText(note.explicit), note);
  }
  for (const [lookup, rows] of pathIndex)
    if (rows.length > 1)
      pathCollisions.push({
        type: "path",
        lookup,
        paths: rows.map((row) => row.file.path).sort(cmp),
        reason: "case-or-unicode-normalization-collision",
      });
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
  const taskCollisions = [];
  for (const note of notes.sort((a, b) =>
    cmp(a.file.lookupPath, b.file.lookupPath),
  )) {
    const explicitId = note.explicit && identityText(note.explicit);
    if (
      pathIndex.get(note.file.lookupPath).length !== 1 ||
      (explicitId && idIndex.get(explicitId).length !== 1)
    )
      continue;
    const identity = explicitId
      ? { type: "note-id", value: explicitId }
      : { type: "note-path", value: note.file.lookupPath };
    const key = explicitId
      ? `note:id:${explicitId}`
      : `note:path:${identity.value}`;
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
      ...(Object.keys(note.properties ?? {}).length
        ? { properties: note.properties }
        : {}),
    };
    recordByNote.set(note, record);
    records.push(record);
  }
  for (const note of notes) {
    const parent = recordByNote.get(note);
    if (!parent) continue;
    const taskIndex = new Map();
    for (const task of note.tasks) {
      const identity = task.explicitId
        ? { type: "task-id", value: identityText(task.explicitId) }
        : {
            type: "task-fallback",
            value: identityText(task.text),
          };
      const key = `task:${textSha(JSON.stringify([parent.key, identity.type, identity.value]))}`;
      indexRecord(taskIndex, key, { identity, task });
    }
    for (const [key, entries] of taskIndex) {
      if (entries.length > 1) {
        taskCollisions.push({
          type: entries[0].identity.type,
          paths: [parent.sourcePath],
          lines: entries.map(({ task }) => task.line),
          reason:
            entries[0].identity.type === "task-id"
              ? "duplicate-explicit-task-id"
              : "duplicate-unkeyed-task-text",
        });
        continue;
      }
      const [{ identity, task }] = entries;
      const record = {
        kind: "task",
        key,
        sourcePath: note.file.path,
        checksum: textSha(`${task.toggle}\n${task.text}`),
        contentFamily: "task",
        disposition: "usable-in-momentum",
        destination: { type: "quest", parentKey: parent.key },
        identity,
        task: { text: task.text, toggle: task.toggle, line: task.line },
        flags: [],
        ...(Object.keys(note.properties ?? {}).length
          ? { properties: note.properties }
          : {}),
      };
      if (!task.explicitId) record.flags.push("unkeyed-task");
      records.push(record);
    }
  }
  records.sort((a, b) => cmp(a.key, b.key));
  return {
    notes,
    records,
    recordByNote,
    collisions: [...pathCollisions, ...idCollisions, ...taskCollisions],
  };
}

function resolveRelationships(files, built) {
  const { notes, recordByNote } = built;
  const pathIndex = new Map();
  const basenameIndex = new Map();
  const aliasIndex = new Map();
  const idIndex = new Map();
  for (const note of notes) {
    const filePath = note.file.lookupPath;
    const full = filePath.replace(/\.(?:md|markdown)$/i, "");
    const base = keyText(path.posix.basename(full));
    for (const value of [full, filePath]) indexRecord(pathIndex, value, note);
    indexRecord(basenameIndex, base, note);
    for (const alias of note.aliases)
      indexRecord(aliasIndex, keyText(alias), note);
    if (note.explicit) indexRecord(idIndex, identityText(note.explicit), note);
  }
  const relationships = [];
  const unresolved = [];
  const attachments = [];
  for (const note of notes) {
    const source = recordByNote.get(note);
    if (!source) continue;
    let embedPosition = 0;
    for (const split of note.links) {
      const { embedded } = split;
      const targetKey = keyText(split.target);
      const target = split.target.replaceAll("\\", "/");
      const unsafe = /^(?:\/|[a-z][a-z0-9+.-]*:)/i.test(target);
      const relativeOnly = /^(?:\.\/|\.\.\/)/.test(target);
      const pathKeys =
        unsafe || !target
          ? []
          : [
              ...(!relativeOnly ? [path.posix.normalize(target)] : []),
              path.posix.join(path.posix.dirname(note.file.path), target),
            ]
              .filter((value) => value !== ".." && !value.startsWith("../"))
              .map(keyText);
      const simpleName = !unsafe && !target.includes("/");
      const possibleNotes = [
        ...new Set([
          ...(!target && split.fragment ? [note] : []),
          ...pathKeys.flatMap((key) => pathIndex.get(key) ?? []),
          ...(simpleName ? (basenameIndex.get(targetKey) ?? []) : []),
          ...(simpleName ? (aliasIndex.get(targetKey) ?? []) : []),
          ...(simpleName
            ? (idIndex.get(identityText(split.target)) ?? [])
            : []),
        ]),
      ];
      const candidates = uniqueCandidates(
        possibleNotes.flatMap((candidate) => {
          const record = recordByNote.get(candidate);
          return record ? [record.key] : [];
        }),
      );
      const media = embedded
        ? files.filter(
            (file) =>
              !["md", "markdown"].includes(file.extension) &&
              pathKeys.includes(file.lookupPath),
          )
        : [];
      const attachmentCandidate =
        media.length === 1 && !possibleNotes.length ? media[0] : null;
      const isAttachmentOccurrence =
        embedded &&
        (media.length || (path.extname(target) && !possibleNotes.length));
      if (isAttachmentOccurrence) embedPosition += 1;
      let anchorStatus = split.fragment ? "missing" : "none";
      let status =
        possibleNotes.length + media.length > 1
          ? "ambiguous"
          : attachmentCandidate || candidates.length === 1
            ? "resolved"
            : "unresolved";
      let reason =
        status !== "unresolved"
          ? null
          : unsafe
            ? "unsafe-target"
            : possibleNotes.length
              ? "identity-collision"
              : "missing-target";
      if (
        status === "resolved" &&
        possibleNotes.length === 1 &&
        split.fragment
      ) {
        const targetNote = possibleNotes[0];
        const fragmentKey = keyText(split.fragment.replace(/^\^/, ""));
        const block = split.fragment.startsWith("^");
        const anchorKey = block
          ? fragmentKey
          : fragmentKey.replaceAll(" ", "-");
        const anchorFound = block
          ? targetNote.anchors.blocks.has(anchorKey)
          : targetNote.anchors.headings.has(anchorKey);
        const anchorAmbiguous = block
          ? targetNote.anchors.duplicateBlocks.has(anchorKey)
          : targetNote.anchors.duplicateHeadings.has(anchorKey);
        if (anchorAmbiguous) {
          anchorStatus = "ambiguous";
          status = "ambiguous";
          reason = block ? "ambiguous-block" : "ambiguous-heading";
        } else if (!anchorFound) {
          anchorStatus = "missing";
          status = "unresolved";
          reason = block ? "missing-block" : "missing-heading";
        } else {
          anchorStatus = "resolved";
        }
      } else if (split.fragment && possibleNotes.length > 1) {
        anchorStatus = "ambiguous";
      }
      const relation = {
        sourceKey: source.key,
        sourceChecksum: source.checksum,
        occurrenceLocator: split.occurrenceLocator,
        rawReference: split.rawReference,
        rawTarget: split.rawTarget,
        rawFragment: split.rawFragment,
        rawLabel: split.rawLabel,
        rawPipe: split.rawPipe,
        altText: split.altText ?? null,
        caption: split.caption ?? null,
        displayWidthPx: split.displayWidthPx ?? null,
        ...(isAttachmentOccurrence ? { position: embedPosition } : {}),
        target: split.target,
        fragment: split.fragment,
        label: split.label,
        relationType: embedded ? "embed" : "link",
        anchorStatus,
        candidates,
        candidatePaths: uniqueCandidates([
          ...possibleNotes.map((candidate) => candidate.file.path),
          ...media.map((file) => file.path),
        ]),
        status,
        ...(reason ? { reason } : {}),
      };
      relationships.push(relation);
      if (status !== "resolved") unresolved.push(relation);
      if (isAttachmentOccurrence) {
        if (attachmentCandidate)
          attachments.push({
            sourceKey: source.key,
            sourceChecksum: source.checksum,
            occurrenceLocator: split.occurrenceLocator,
            rawReference: split.rawReference,
            rawTarget: split.rawTarget,
            rawFragment: split.rawFragment,
            rawLabel: split.rawLabel,
            rawPipe: split.rawPipe,
            altText: split.altText ?? null,
            caption: split.caption ?? null,
            displayWidthPx: split.displayWidthPx ?? null,
            position: embedPosition,
            sourcePath: attachmentCandidate.path,
            anchorStatus: split.fragment ? "missing" : "none",
            size: attachmentCandidate.size,
            sha256: attachmentCandidate.sha256,
            status: "hashed",
          });
        else
          attachments.push({
            sourceKey: source.key,
            sourceChecksum: source.checksum,
            occurrenceLocator: split.occurrenceLocator,
            rawReference: split.rawReference,
            rawTarget: split.rawTarget,
            rawFragment: split.rawFragment,
            rawLabel: split.rawLabel,
            rawPipe: split.rawPipe,
            altText: split.altText ?? null,
            caption: split.caption ?? null,
            displayWidthPx: split.displayWidthPx ?? null,
            position: embedPosition,
            sourcePath: split.target,
            anchorStatus: split.fragment ? "missing" : "none",
            size: null,
            sha256: null,
            status: media.length > 1 ? "ambiguous" : "unresolved",
            ...(media.length > 1 ? { reason: "ambiguous-target" } : {}),
          });
      }
    }
  }
  relationships.sort(
    (a, b) =>
      cmp(a.sourceKey, b.sourceKey) ||
      compareLocators(a.occurrenceLocator, b.occurrenceLocator),
  );
  attachments.sort(
    (a, b) =>
      cmp(a.sourceKey, b.sourceKey) ||
      compareLocators(a.occurrenceLocator, b.occurrenceLocator),
  );
  return { relationships, unresolved, attachments };
}

function validatePrior(
  prior,
  current,
  sourceNamespace,
  batchScope,
  pilotSha256,
) {
  if (!prior) return { renameCandidates: [], changedUnkeyedTasks: [] };
  if (
    prior.schemaVersion !== SCHEMA_VERSION ||
    prior.tool !== TOOL ||
    prior.batch?.sourceNamespace !== sourceNamespace ||
    prior.batch?.scope !== batchScope ||
    prior.batch?.pilotSha256 !== pilotSha256 ||
    !Array.isArray(prior.records) ||
    !Array.isArray(prior.source?.files)
  )
    fail("invalid-prior-manifest");
  const oldByKey = new Map();
  const oldByChecksum = new Map();
  const oldTasksByPath = new Map();
  for (const record of prior.records) {
    if (
      !record ||
      !["note", "task"].includes(record.kind) ||
      typeof record.key !== "string" ||
      typeof record.sourcePath !== "string" ||
      !/^[a-f0-9]{64}$/.test(record.checksum) ||
      oldByKey.has(record.key)
    )
      fail("invalid-prior-record");
    oldByKey.set(record.key, record);
    if (record.kind === "note")
      indexRecord(oldByChecksum, record.checksum, record);
    else if (record.identity?.type === "task-fallback")
      indexRecord(oldTasksByPath, keyText(record.sourcePath), record);
  }
  const oldSourceHashes = countNoteHashes(prior.source.files);
  const newSourceHashes = countNoteHashes(current.files);
  const newKeys = new Set(current.records.map(({ key }) => key));
  const renameCandidates = [];
  const changedUnkeyedTasks = [];
  for (const record of current.records) {
    const old = oldByKey.get(record.key);
    if (record.kind === "note") {
      if (
        old &&
        old.sourcePath !== record.sourcePath &&
        old.checksum === record.checksum
      )
        renameCandidates.push(
          renameCandidate(old, record, "same-identity-and-checksum"),
        );
      const [candidate] = oldByChecksum.get(record.checksum) ?? [];
      if (
        !old &&
        record.identity.type === "note-path" &&
        candidate?.identity?.type === "note-path" &&
        !newKeys.has(candidate.key) &&
        oldSourceHashes.get(record.checksum) === 1 &&
        newSourceHashes.get(record.checksum) === 1
      )
        renameCandidates.push(
          renameCandidate(candidate, record, "unique-unchanged-note-bytes"),
        );
    } else if (record.identity.type === "task-fallback" && !old) {
      const oldTasks = oldTasksByPath.get(keyText(record.sourcePath)) ?? [];
      if (oldTasks.some(({ key }) => !newKeys.has(key)))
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

function countNoteHashes(files) {
  const counts = new Map();
  for (const { extension, sha256 } of files) {
    if (["md", "markdown"].includes(extension))
      counts.set(sha256, (counts.get(sha256) ?? 0) + 1);
  }
  return counts;
}

function renameCandidate(old, current, evidence) {
  return {
    kind: current.kind,
    fromKey: old.key,
    toKey: current.key,
    from: old.sourcePath,
    to: current.sourcePath,
    evidence,
    status: "proposed",
  };
}

function mapPilot(records, pilot) {
  const projectPaths = new Set((pilot.projectSources ?? []).map(keyText));
  const candidatesByProject = new Map();
  for (const record of records) {
    const projectPath = keyText(record.sourcePath);
    if (record.kind === "note" && projectPaths.has(projectPath)) {
      record.contentFamily = "project";
      record.disposition = "usable-in-momentum";
      record.destination = { type: "project" };
    }
    if (record.kind === "task")
      indexRecord(candidatesByProject, projectPath, record);
  }
  const unresolved = [];
  for (const { key, projectSource, checkbox } of pilot.quests ?? []) {
    const candidates = (
      candidatesByProject.get(keyText(projectSource)) ?? []
    ).filter(({ task }) => identityText(task.text) === identityText(checkbox));
    if (candidates.length === 1 && !candidates[0].destination.pilotKey)
      candidates[0].destination.pilotKey = key;
    else
      unresolved.push({
        pilotKey: key,
        sourcePath: projectSource,
        candidates: candidates.map(({ key: candidateKey }) => candidateKey),
        reason: candidates.length
          ? "ambiguous-pilot-task"
          : "missing-pilot-task",
        status: "unresolved",
      });
  }
  return unresolved;
}

const REVIEW_MAPPING_PROPERTIES = new Set(["stage", "priority"]);
const REVIEW_MAPPING_MAX = 8;
const REVIEW_QUERY_MAX = 4096;

function reviewMappingDescriptors(pilot) {
  if (pilot.reviewMappings === undefined) return [];
  if (
    !Array.isArray(pilot.reviewMappings) ||
    pilot.reviewMappings.length > REVIEW_MAPPING_MAX
  )
    fail("invalid-review-mapping");
  return pilot.reviewMappings.map((descriptor) => {
    if (!descriptor || typeof descriptor !== "object")
      fail("invalid-review-mapping");
    const id = String(descriptor.id ?? "");
    const owner = String(descriptor.owner ?? "");
    const sourcePath = String(descriptor.sourcePath ?? "");
    const queryText = descriptor.queryText;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(id) || owner !== "local")
      fail("invalid-review-mapping");
    if (
      !sourcePath ||
      sourcePath.length > 240 ||
      path.posix.isAbsolute(sourcePath) ||
      sourcePath.split("/").includes("..")
    )
      fail("invalid-review-mapping");
    if (
      typeof queryText !== "string" ||
      queryText.length > REVIEW_QUERY_MAX ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(queryText)
    )
      fail("invalid-review-mapping");
    const filter = descriptor.filter;
    const order = descriptor.order;
    if (
      !filter ||
      typeof filter !== "object" ||
      !order ||
      typeof order !== "object"
    )
      fail("invalid-review-mapping");
    const filterProperty = clean(filter.property).toLocaleLowerCase("en-US");
    const filterOperator = clean(filter.operator).toLocaleLowerCase("en-US");
    const filterValue = clean(filter.value);
    const orderProperty = clean(order.property).toLocaleLowerCase("en-US");
    const orderDirection = clean(order.direction).toLocaleLowerCase("en-US");
    const orderValueType = clean(order.valueType).toLocaleLowerCase("en-US");
    if (
      !filterProperty ||
      !filterOperator ||
      !filterValue ||
      !orderProperty ||
      !orderDirection ||
      !orderValueType
    )
      fail("invalid-review-mapping");
    return {
      id,
      owner,
      sourcePath,
      queryText,
      filter: {
        property: filterProperty,
        operator: filterOperator,
        value: filterValue,
      },
      order: {
        property: orderProperty,
        direction: orderDirection,
        valueType: orderValueType,
      },
    };
  });
}

function reviewEvidence(records, pilot) {
  const descriptors = reviewMappingDescriptors(pilot);
  if (!descriptors.length) return null;
  const evidence = descriptors.map((descriptor) => {
    const filterSupported =
      descriptor.filter.property === "stage" &&
      descriptor.filter.operator === "equals";
    const orderSupported =
      descriptor.order.property === "priority" &&
      descriptor.order.direction === "asc" &&
      descriptor.order.valueType === "integer";
    const unknownProperties = [
      ...(!REVIEW_MAPPING_PROPERTIES.has(descriptor.filter.property)
        ? [descriptor.filter.property]
        : []),
      ...(!REVIEW_MAPPING_PROPERTIES.has(descriptor.order.property)
        ? [descriptor.order.property]
        : []),
    ];
    const source = {
      path: descriptor.sourcePath,
      queryText: descriptor.queryText,
      querySha256: textSha(descriptor.queryText),
      disposition: "reference-only",
    };
    if (!filterSupported || !orderSupported) {
      return {
        id: descriptor.id,
        owner: descriptor.owner,
        source,
        filter: { ...descriptor.filter, supported: false },
        order: { ...descriptor.order, supported: false },
        candidates: [],
        counts: { candidates: 0, missingProperties: 0 },
        unknownProperties: [...new Set(unknownProperties)].sort(cmp),
        status: "reference-only",
        reason: "unmapped-property",
      };
    }
    const candidates = records
      .filter(
        (record) =>
          record.kind === "note" &&
          identityText(record.properties?.stage) ===
            identityText(descriptor.filter.value),
      )
      .map((record) => ({
        key: record.key,
        sourcePath: record.sourcePath,
        stage: record.properties?.stage ?? null,
        priority: Number.isInteger(Number(record.properties?.priority))
          ? Number(record.properties.priority)
          : null,
      }));
    const missingProperties = candidates.filter(
      (candidate) => candidate.priority === null,
    ).length;
    candidates.sort(
      (first, second) =>
        (first.priority === null ? Number.POSITIVE_INFINITY : first.priority) -
          (second.priority === null
            ? Number.POSITIVE_INFINITY
            : second.priority) || cmp(first.key, second.key),
    );
    return {
      id: descriptor.id,
      owner: descriptor.owner,
      source,
      filter: {
        ...descriptor.filter,
        supported: true,
        matched: candidates.length,
      },
      order: { ...descriptor.order, supported: true },
      candidates,
      counts: { candidates: candidates.length, missingProperties },
      unknownProperties: [],
      status: "proposed",
      reason: missingProperties ? "missing-priority" : null,
    };
  });
  return {
    evidence,
    counts: {
      reviewMappings: evidence.length,
      reviewMappingCandidates: evidence.reduce(
        (total, item) => total + item.counts.candidates,
        0,
      ),
      reviewMappingReferenceOnly: evidence.filter(
        (item) => item.status === "reference-only",
      ).length,
      reviewMappingUnknownProperties: evidence.reduce(
        (total, item) => total + item.unknownProperties.length,
        0,
      ),
    },
    statuses: {
      reviewMappingsProposed: evidence.filter(
        (item) => item.status === "proposed",
      ).length,
      reviewMappingsReferenceOnly: evidence.filter(
        (item) => item.status === "reference-only",
      ).length,
    },
  };
}

function portable(report) {
  const result = {
    schemaVersion: report.schemaVersion,
    tool: report.tool,
    counts: report.counts,
    statuses: report.statuses,
  };
  return result;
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
  const pilotBytes = await fs.readFile(args["--pilot"]);
  const prior = args["--prior-manifest"]
    ? await readJson(args["--prior-manifest"])
    : null;
  const report = await buildVaultDryRun(snapshot, pilotBytes, prior);
  await writeOutput(privateOutput, json(report), snapshot, portableOutput);
  await writeOutput(
    portableOutput,
    json(portable(report)),
    snapshot,
    privateOutput,
  );
}

export async function buildVaultDryRun(snapshot, pilotBytes, prior = null) {
  const pilotSha256 = sha(pilotBytes);
  const pilot = JSON.parse(pilotBytes.toString("utf8"));
  if (pilot.formatVersion !== 1) fail("unsupported-pilot");
  const sourceNamespace =
    clean(pilot.sourceNamespace || SOURCE_NAMESPACE) || SOURCE_NAMESPACE;
  const batchScope =
    clean(pilot.batchScope || pilot.scope || BATCH_SCOPE) || BATCH_SCOPE;
  const mappingDescriptors = reviewMappingDescriptors(pilot);
  const requestedProperties = mappingDescriptors.length
    ? ["stage", "priority"]
    : [];
  const collected = await collectFiles(snapshot, requestedProperties);
  const fingerprint = sourceFingerprint(collected.files, collected.excluded);
  const batchId = textSha(
    `${batchScope}\0${sourceNamespace}\0${fingerprint}\0${pilotSha256}`,
  ).slice(0, 32);
  const built = buildRecords(collected.files);
  const links = resolveRelationships(collected.files, built);
  const history = validatePrior(
    prior,
    { records: built.records, files: collected.files },
    sourceNamespace,
    batchScope,
    pilotSha256,
  );
  const replacementProposals = compareEmbedOccurrences(
    prior?.attachments,
    links.attachments,
  );
  const records = built.records;
  const unmapped = mapPilot(records, pilot);
  const review = reviewEvidence(records, pilot);
  const preservedFiles = collected.files.flatMap(
    ({ path: sourcePath, analysisIssue }) =>
      analysisIssue
        ? [
            {
              sourcePath,
              reason: analysisIssue,
              disposition: "original-preserved",
              status: "unresolved",
            },
          ]
        : [],
  );
  const unresolved = [
    ...links.unresolved,
    ...history.changedUnkeyedTasks,
    ...unmapped,
    ...preservedFiles,
  ].sort((a, b) => cmp(JSON.stringify(a), JSON.stringify(b)));
  const report = {
    schemaVersion: SCHEMA_VERSION,
    tool: TOOL,
    batch: {
      id: batchId,
      sourceNamespace,
      scope: batchScope,
      pilotFormatVersion: pilot.formatVersion,
      pilotSha256,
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
    replacementProposals,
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
      replacementProposals:
        replacementProposals.unchanged.length +
        replacementProposals.replacements.length +
        replacementProposals.review.length,
      ...(review?.counts ?? {}),
    },
    statuses: {
      resolved: links.relationships.filter((r) => r.status === "resolved")
        .length,
      ambiguous: links.relationships.filter((r) => r.status === "ambiguous")
        .length,
      unresolved: unresolved.length,
      hashedAttachments: links.attachments.filter((a) => a.status === "hashed")
        .length,
      ...(review?.statuses ?? {}),
    },
  };
  if (review) report.reviewMappings = review.evidence;
  return report;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(
      `dry-run failed: ${error?.code && /^[a-z0-9-]+$/.test(error.code) ? error.code : "operation-failed"}\n`,
    );
    process.exitCode = 1;
  }
}
