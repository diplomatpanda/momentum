import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertSafeAncestors, isWithin } from "../m20-export.mjs";

const TOOL = "momentum-vault-family-inventory";
const SCHEMA_VERSION = 1;
const HASH = /^[a-f0-9]{64}$/u;

/**
 * The ids are deliberately stable. They are the accounting keys used by the
 * M8 coverage matrix, rather than guesses about Momentum's eventual tables.
 */
export const FAMILIES = Object.freeze([
  { id: "notes-linked-references", label: "Notes and linked references" },
  { id: "projects-areas", label: "Projects and areas" },
  { id: "task-lists", label: "Task lists" },
  {
    id: "weekly-journals-calendars",
    label: "Weekly work, journals and calendars",
  },
  { id: "review-lists-collections", label: "Review lists and collections" },
  { id: "memory-notes", label: "Memory notes" },
  {
    id: "image-galleries-attachments",
    label: "Image galleries and attachments",
  },
  { id: "people-network", label: "People and network records" },
  {
    id: "tabular-structured-files",
    label: "Tabular, structured and other files",
  },
  { id: "plugin-constructs", label: "Dataview, Tasks and plugin constructs" },
  {
    id: "unclassified-ambiguous-excluded",
    label: "Unclassified, ambiguous or excluded material",
  },
]);

const FAMILY_ORDER = new Map(FAMILIES.map(({ id }, index) => [id, index]));
const IMAGE_EXTENSIONS = new Set([
  "avif",
  "gif",
  "heic",
  "jpeg",
  "jpg",
  "png",
  "svg",
  "webp",
]);
const MEDIA_EXTENSIONS = new Set([
  ...IMAGE_EXTENSIONS,
  "mp3",
  "mp4",
  "mov",
  "m4a",
  "wav",
  "webm",
]);
const STRUCTURED_EXTENSIONS = new Set([
  "csv",
  "json",
  "jsonl",
  "tsv",
  "yaml",
  "yml",
  "xml",
  "toml",
  "ini",
  "txt",
  "log",
  "pdf",
  "js",
  "mjs",
  "ts",
  "tsx",
  "py",
  "rb",
  "go",
  "sh",
]);

const clean = (value) =>
  typeof value === "string"
    ? value.replace(/[\u0000-\u001f\u007f]/gu, "").trim()
    : "";
const normalized = (value) =>
  clean(value)
    .normalize("NFC")
    .replaceAll("\\", "/")
    .replace(/^\/+/, "")
    .replace(/\/{2,}/g, "/")
    .toLocaleLowerCase("en-US");
const ext = (value) => {
  const name = normalized(value).split("/").pop() ?? "";
  const index = name.lastIndexOf(".");
  return index > 0 ? name.slice(index + 1) : "[none]";
};
const sha = (value) => createHash("sha256").update(value).digest("hex");
const stableKey = (kind, value) =>
  `${kind}:${sha(`${kind}\0${normalized(value)}`)}`;
const sortStrings = (items) =>
  [...new Set(items.filter(Boolean))].sort((a, b) =>
    a.localeCompare(b, "en-US"),
  );
const sortEntries = (a, b) => a.key.localeCompare(b.key, "en-US");

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function featuresFor(file, manifestFile) {
  return sortStrings(
    [...asArray(file?.features), ...asArray(manifestFile?.features)].map(
      (item) => normalized(item),
    ),
  );
}

function sourcePathFor(record) {
  return clean(record?.sourcePath || record?.path || record?.source?.path);
}

function scoreFamilies({ sourcePath, features, record, mediaEmbedSources }) {
  const lowerPath = normalized(sourcePath);
  const segments = lowerPath.split("/").filter(Boolean);
  const folders = new Set(segments.slice(0, -1));
  const extension = ext(sourcePath);
  const scores = new Map();
  const add = (id, points) => scores.set(id, (scores.get(id) ?? 0) + points);
  const has = (name) => features.includes(name);
  const pathHas = (...names) =>
    names.some(
      (name) =>
        folders.has(name) ||
        lowerPath.includes(`/${name}/`) ||
        lowerPath.startsWith(`${name}/`),
    );

  if (record?.kind === "task" || record?.contentFamily === "task")
    add("task-lists", 8);
  else if (has("tasks")) add("task-lists", 6);
  if (
    record?.contentFamily === "project" ||
    has("project") ||
    pathHas("project", "projects", "area", "areas")
  )
    add("projects-areas", 6);
  if (
    pathHas(
      "journal",
      "journals",
      "calendar",
      "calendars",
      "weekly",
      "weeklies",
    ) ||
    has("journal") ||
    has("time") ||
    /^\d{4}[-_/]\d{2}/u.test(lowerPath)
  )
    add("weekly-journals-calendars", 5);
  if (
    pathHas(
      "review",
      "reviews",
      "collection",
      "collections",
      "reading",
      "watchlist",
    )
  )
    add("review-lists-collections", 5);
  if (pathHas("memory", "memories", "mem") || has("memory"))
    add("memory-notes", 5);
  if (
    pathHas("people", "person", "contacts", "contact", "network", "crm") ||
    has("person") ||
    has("contact")
  )
    add("people-network", 5);
  if (
    MEDIA_EXTENSIONS.has(extension) ||
    pathHas(
      "attachment",
      "attachments",
      "media",
      "assets",
      "gallery",
      "galleries",
    )
  )
    add("image-galleries-attachments", 5);
  if (STRUCTURED_EXTENSIONS.has(extension) && !MEDIA_EXTENSIONS.has(extension))
    add("tabular-structured-files", 3);
  if (
    has("dataview") ||
    has("plugin") ||
    has("query") ||
    has("tasks-query") ||
    extension === "js" ||
    extension === "mjs"
  )
    add("plugin-constructs", 6);
  if (has("wikilinks") || has("aliases") || record?.kind === "note")
    add("notes-linked-references", 2);

  // A note containing an image embed belongs to the gallery review as well as
  // the notes family. This remains a provisional classification until M24/M26
  // approves the actual gallery mapping.
  const embedsMedia = mediaEmbedSources.has(lowerPath);
  if (embedsMedia) add("image-galleries-attachments", 3);

  if (!scores.size) add("unclassified-ambiguous-excluded", 1);
  const candidates = [...scores.entries()]
    .sort(
      (a, b) =>
        b[1] - a[1] ||
        (FAMILY_ORDER.get(a[0]) ?? 99) - (FAMILY_ORDER.get(b[0]) ?? 99),
    )
    .map(([id]) => id);
  return { primary: candidates[0], candidates };
}

function buildMediaEmbedSources(relationships) {
  const sources = new Set();
  for (const relationship of relationships) {
    if (relationship?.relationType !== "embed") continue;
    const relationSource = clean(
      relationship?.sourcePath ||
        relationship?.source ||
        relationship?.sourceKey,
    ).replace(/^note:path:/u, "");
    const target =
      relationship?.target ||
      relationship?.rawTarget ||
      relationship?.sourcePath;
    if (relationSource && MEDIA_EXTENSIONS.has(ext(target)))
      sources.add(normalized(relationSource));
  }
  return sources;
}

function emptyAccount(id, label) {
  return {
    id,
    label,
    sourceCount: 0,
    derivedRecordCount: 0,
    exclusionCount: 0,
    unresolvedCount: 0,
    provisionalCount: 0,
    dispositions: { unreviewed: 0, excluded: 0 },
  };
}

function validateReport(report, label) {
  if (!report || typeof report !== "object") fail(`invalid-${label}`);
  if (
    report.schemaVersion !== undefined &&
    !Number.isSafeInteger(report.schemaVersion)
  )
    fail(`invalid-${label}`);
}

function verifyAcquisition(acquisition, sourceFiles) {
  if (
    !acquisition ||
    acquisition.version !== 1 ||
    !Array.isArray(acquisition.files) ||
    typeof acquisition.fingerprint !== "string"
  )
    fail("invalid-acquisition");
  const acquired = new Map();
  const orderedFiles = [];
  for (const file of acquisition.files) {
    const relative = clean(file?.path);
    if (
      !relative ||
      acquired.has(normalized(relative)) ||
      !HASH.test(file?.sha256) ||
      !Number.isSafeInteger(file?.size) ||
      file.size < 0
    )
      fail("invalid-acquisition-file");
    acquired.set(normalized(relative), {
      size: file.size,
      sha256: file.sha256,
    });
    orderedFiles.push({ path: relative, size: file.size, sha256: file.sha256 });
  }
  if (acquired.size !== sourceFiles.length)
    fail("acquisition-source-set-mismatch");
  for (const file of sourceFiles) {
    const item = acquired.get(normalized(file.path));
    if (!item || item.size !== file.size || item.sha256 !== file.sha256)
      fail("acquisition-source-mismatch");
  }
  const fingerprint = sha(JSON.stringify(orderedFiles));
  if (fingerprint !== acquisition.fingerprint.toLowerCase())
    fail("acquisition-fingerprint-mismatch");
  return { fingerprint, files: acquired.size };
}

function normalizeInput({
  inventory = null,
  dryRun,
  acquisition = null,
  acquisitionExclusions = null,
}) {
  validateReport(dryRun, "dry-run");
  if (inventory !== null) validateReport(inventory, "inventory");
  const dryFiles = asArray(dryRun.source?.files)
    .map((file) => ({
      path: clean(file?.path),
      size: Number.isSafeInteger(file?.size) ? file.size : null,
      sha256: HASH.test(file?.sha256) ? file.sha256 : null,
      extension: clean(file?.extension) || ext(file?.path),
    }))
    .filter((file) => file.path);
  const inventoryFiles = new Map(
    asArray(inventory?.manifest).map((file) => [normalized(file?.path), file]),
  );
  const sourceFiles = dryFiles.length
    ? dryFiles
    : asArray(inventory?.manifest)
        .map((file) => ({
          path: clean(file?.path),
          size: file?.size ?? null,
          sha256: file?.sha256 ?? null,
          extension: clean(file?.extension) || ext(file?.path),
        }))
        .filter((file) => file.path);
  const sourceKeys = new Set();
  for (const file of sourceFiles) {
    const key = normalized(file.path);
    if (sourceKeys.has(key)) fail("duplicate-source-file");
    sourceKeys.add(key);
  }
  const acquisitionInfo = acquisition
    ? verifyAcquisition(acquisition, sourceFiles)
    : null;
  let verifiedExclusions = null;
  if (acquisitionExclusions !== null && acquisitionExclusions !== undefined) {
    if (Array.isArray(acquisitionExclusions))
      verifiedExclusions = acquisitionExclusions;
    else if (
      acquisitionExclusions?.version === 1 &&
      (Array.isArray(acquisitionExclusions.exclusions) ||
        Array.isArray(acquisitionExclusions.entries))
    )
      verifiedExclusions =
        acquisitionExclusions.exclusions ?? acquisitionExclusions.entries;
    else fail("invalid-acquisition-exclusions");
  }
  return {
    sourceFiles,
    inventoryFiles,
    acquisitionInfo,
    acquisitionExclusions: verifiedExclusions,
  };
}

/**
 * Build a private family accounting report. This function only reads report
 * objects; it never reads a vault or creates Momentum records.
 */
export function buildFamilyInventory({
  inventory = null,
  dryRun,
  acquisition = null,
  acquisitionExclusions = null,
} = {}) {
  const {
    sourceFiles,
    inventoryFiles,
    acquisitionInfo,
    acquisitionExclusions: verifiedAcquisitionExclusions,
  } = normalizeInput({
    inventory,
    dryRun,
    acquisition,
    acquisitionExclusions,
  });
  const relationships = asArray(dryRun.relationships);
  const mediaEmbedSources = buildMediaEmbedSources(relationships);
  const sourceFilesByPath = new Map(
    sourceFiles.map((file) => [normalized(file.path), file]),
  );
  const inventoryFilesByPath = inventoryFiles;
  const records = asArray(dryRun.records);
  const exclusionMap = new Map();
  const addExclusions = (items, origin) => {
    for (const exclusion of asArray(items)) {
      const relativePath = clean(exclusion?.path);
      const reason = clean(exclusion?.reason) || "excluded";
      if (!relativePath) continue;
      const key = `${relativePath}\0${reason}`;
      const current = exclusionMap.get(key);
      if (current) current.origins.push(origin);
      else
        exclusionMap.set(key, {
          path: relativePath,
          reason,
          origins: [origin],
        });
    }
  };
  addExclusions(dryRun.source?.exclusions, "dry-run");
  addExclusions(inventory?.exclusions?.entries, "inventory");
  addExclusions(verifiedAcquisitionExclusions, "acquisition");
  const exclusions = [...exclusionMap.values()];
  const accounts = new Map(
    FAMILIES.map(({ id, label }) => [id, emptyAccount(id, label)]),
  );
  const addAccount = (entry, kind) => {
    const account = accounts.get(entry.family);
    if (!account) fail("unknown-family");
    if (kind === "source") account.sourceCount += 1;
    if (kind === "record") account.derivedRecordCount += 1;
    if (kind === "exclusion") account.exclusionCount += 1;
    if (kind === "unresolved") account.unresolvedCount += 1;
    if (entry.provisional) account.provisionalCount += 1;
    account.dispositions[entry.disposition] =
      (account.dispositions[entry.disposition] ?? 0) + 1;
  };

  const sourceEntries = sourceFiles.map((file) => {
    const manifestFile = inventoryFilesByPath.get(normalized(file.path));
    const features = featuresFor(file, manifestFile);
    const classification = scoreFamilies({
      sourcePath: file.path,
      features,
      mediaEmbedSources,
    });
    const entry = {
      auditKind: "source",
      key: stableKey("source", file.path),
      family: classification.primary,
      candidateFamilies: classification.candidates,
      provisional: classification.candidates.length > 1,
      disposition: "unreviewed",
      provenance: {
        relativePath: file.path,
        checksum: file.sha256,
        size: file.size,
        extension: file.extension,
        sourceFingerprint:
          dryRun.source?.fingerprint ?? inventory?.sourceFingerprint ?? null,
      },
      signals: features,
    };
    addAccount(entry, "source");
    return entry;
  });

  const recordEntries = records.map((record, index) => {
    const sourcePath = sourcePathFor(record);
    const sourceFile = sourceFilesByPath.get(normalized(sourcePath));
    const manifestFile = inventoryFilesByPath.get(normalized(sourcePath));
    const features = featuresFor(sourceFile, manifestFile);
    const classification = scoreFamilies({
      sourcePath,
      features,
      record,
      mediaEmbedSources,
    });
    const recordKey =
      clean(record.key) || `${record.kind || "record"}:${index}`;
    const entry = {
      auditKind: "record",
      key: stableKey("record", recordKey),
      family: classification.primary,
      candidateFamilies: classification.candidates,
      provisional: classification.candidates.length > 1,
      disposition: "unreviewed",
      provenance: {
        recordKey,
        kind: clean(record.kind) || "record",
        relativePath: sourcePath || null,
        checksum: record.checksum ?? sourceFile?.sha256 ?? null,
        destinationType: clean(record.destination?.type) || null,
      },
      signals: features,
    };
    addAccount(entry, "record");
    return entry;
  });

  const exclusionEntries = exclusions.map((exclusion, index) => {
    const relativePath = clean(exclusion?.path) || `unknown-${index}`;
    const entry = {
      auditKind: "exclusion",
      key: stableKey(
        "exclusion",
        `${relativePath}\0${clean(exclusion?.reason)}`,
      ),
      family: "unclassified-ambiguous-excluded",
      candidateFamilies: ["unclassified-ambiguous-excluded"],
      provisional: false,
      disposition: "excluded",
      provenance: {
        relativePath,
        reason: clean(exclusion?.reason) || "excluded",
        origins: sortStrings(exclusion?.origins),
      },
      signals: [],
    };
    addAccount(entry, "exclusion");
    return entry;
  });

  const unresolvedEntries = asArray(dryRun.unresolved).map(
    (unresolved, index) => {
      const sourcePath = sourcePathFor(unresolved);
      const sourceFile = sourceFilesByPath.get(normalized(sourcePath));
      const classification = scoreFamilies({
        sourcePath,
        features: featuresFor(
          sourceFile,
          inventoryFilesByPath.get(normalized(sourcePath)),
        ),
        mediaEmbedSources,
      });
      const sourceIdentity =
        clean(unresolved.sourceKey) ||
        `${sourcePath}\0${clean(unresolved.sourceChecksum)}`;
      const locationIdentity =
        clean(unresolved.occurrenceLocator) ||
        [
          clean(unresolved.reason),
          clean(unresolved.rawReference),
          clean(unresolved.rawTarget),
          `index:${index}`,
        ]
          .filter(Boolean)
          .join("\0");
      const entry = {
        auditKind: "unresolved",
        key: stableKey("unresolved", `${sourceIdentity}\0${locationIdentity}`),
        family: classification.primary,
        candidateFamilies: classification.candidates,
        provisional: classification.candidates.length > 1,
        disposition: "unreviewed",
        provenance: {
          relativePath: sourcePath || null,
          sourceKey: clean(unresolved.sourceKey) || null,
          status: clean(unresolved.status) || "unresolved",
        },
        signals: ["unresolved"],
      };
      addAccount(entry, "unresolved");
      return entry;
    },
  );

  const entries = [
    ...sourceEntries,
    ...recordEntries,
    ...exclusionEntries,
    ...unresolvedEntries,
  ].sort(sortEntries);
  const accountList = FAMILIES.map(({ id }) => accounts.get(id));
  const counts = {
    sourceFiles: sourceEntries.length,
    derivedRecords: recordEntries.length,
    exclusions: exclusionEntries.length,
    unresolved: unresolvedEntries.length,
    auditedEntries: entries.length,
    provisionalEntries: entries.filter((entry) => entry.provisional).length,
    unclassifiedEntries: entries.filter(
      (entry) => entry.family === "unclassified-ambiguous-excluded",
    ).length,
  };
  const metadata = {
    schemaVersion: SCHEMA_VERSION,
    tool: TOOL,
    dryRunSchemaVersion: dryRun.schemaVersion ?? null,
    inventorySchemaVersion: inventory?.schemaVersion ?? null,
    batchId: dryRun.batch?.id ?? null,
    dryRunSourceFingerprint: dryRun.source?.fingerprint ?? null,
    inventorySourceFingerprint: inventory?.sourceFingerprint ?? null,
    acquisitionFingerprint: acquisitionInfo?.fingerprint ?? null,
  };
  const privateReport = {
    ...metadata,
    metadata,
    counts,
    families: accountList,
    entries,
  };
  const portableReport = {
    schemaVersion: SCHEMA_VERSION,
    tool: TOOL,
    counts,
    families: accountList.map(
      ({
        id,
        label,
        sourceCount,
        derivedRecordCount,
        exclusionCount,
        unresolvedCount,
        provisionalCount,
        dispositions,
      }) => ({
        id,
        label,
        sourceCount,
        derivedRecordCount,
        exclusionCount,
        unresolvedCount,
        provisionalCount,
        dispositions,
      }),
    ),
    dispositionCounts: entries.reduce((result, entry) => {
      result[entry.disposition] = (result[entry.disposition] ?? 0) + 1;
      return result;
    }, {}),
  };
  return { privateReport, portableReport };
}

async function readJson(filename, label) {
  try {
    return JSON.parse(await fs.readFile(filename, "utf8"));
  } catch (error) {
    const wrapped = new Error(`invalid-${label}`);
    wrapped.code = `invalid-${label}`;
    wrapped.cause = error;
    throw wrapped;
  }
}

async function assertCreateOnly(filename, snapshot) {
  const absolute = path.resolve(filename);
  if (isWithin(snapshot, absolute)) fail("output-inside-snapshot");
  await assertSafeAncestors(absolute);
  try {
    const stat = await fs.lstat(absolute);
    if (stat.isSymbolicLink()) fail("output-is-symlink");
    fail("output-exists");
  } catch (error) {
    if (
      error?.code !== "ENOENT" &&
      error?.code !== "output-exists" &&
      error?.code !== "output-is-symlink"
    )
      throw error;
    if (error?.code === "output-exists" || error?.code === "output-is-symlink")
      throw error;
  }
  return absolute;
}

async function createOutput(filename, content) {
  const handle = await fs.open(filename, "wx", 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(content, null, 2)}\n`, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function writeFamilyInventory({
  inventory,
  dryRun,
  acquisition = null,
  acquisitionExclusions = null,
  privateOutput,
  portableOutput,
} = {}) {
  if (
    !privateOutput ||
    !portableOutput ||
    path.resolve(privateOutput) === path.resolve(portableOutput)
  )
    fail("invalid-output-paths");
  const snapshot = inventory?.snapshot?.path;
  if (typeof snapshot !== "string" || !path.isAbsolute(snapshot))
    fail("inventory-snapshot-required");
  const snapshotRoot = await fs.realpath(snapshot);
  const reports = buildFamilyInventory({
    inventory,
    dryRun,
    acquisition,
    acquisitionExclusions,
  });
  const privatePath = await assertCreateOnly(privateOutput, snapshotRoot);
  const portablePath = await assertCreateOnly(portableOutput, snapshotRoot);
  await createOutput(privatePath, reports.privateReport);
  await createOutput(portablePath, reports.portableReport);
  return reports;
}

function parseArgs(argv) {
  const values = {};
  const names = new Set([
    "--inventory",
    "--dry-run",
    "--acquisition",
    "--acquisition-exclusions",
    "--private-output",
    "--portable-output",
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    if (!names.has(name) || values[name] !== undefined)
      fail("unknown-or-duplicate-argument");
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) fail("missing-argument-value");
    values[name] = value;
    index += 1;
  }
  for (const name of [
    "--inventory",
    "--dry-run",
    "--private-output",
    "--portable-output",
  ])
    if (!values[name]) fail("missing-required-argument");
  return values;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const inventory = await readJson(args["--inventory"], "inventory");
  const dryRun = await readJson(args["--dry-run"], "dry-run");
  const acquisition = args["--acquisition"]
    ? await readJson(args["--acquisition"], "acquisition")
    : null;
  const acquisitionExclusions = args["--acquisition-exclusions"]
    ? await readJson(args["--acquisition-exclusions"], "acquisition-exclusions")
    : null;
  await writeFamilyInventory({
    inventory,
    dryRun,
    acquisition,
    acquisitionExclusions,
    privateOutput: args["--private-output"],
    portableOutput: args["--portable-output"],
  });
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    process.stderr.write(
      `family inventory failed: ${error?.code && /^[a-z0-9-]+$/u.test(error.code) ? error.code : "operation-failed"}\n`,
    );
    process.exitCode = 1;
  });
}
