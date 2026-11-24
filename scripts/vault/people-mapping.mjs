import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

const TOOL = "momentum-vault-people-mapping";
const SCHEMA_VERSION = 1;
const MAPPING_VERSION = 1;
const MAX_PEOPLE = 64;
const MAX_INTERACTIONS = 128;
const MAX_LINKS = 128;
const MAX_MENTIONS = 128;

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const clean = (value) => String(value ?? "").trim();
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const json = (value) => JSON.stringify(value, null, 2) + "\n";
const HEX64 = /^[a-f0-9]{64}$/;
const KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const SOURCE_KEY = /^[^\u0000-\u001f\u007f]{1,240}$/;
const LOCATOR = /^[^\u0000-\u001f\u007f]{1,240}$/;

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function parseArgs(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index];
    if (
      ![
        "--manifest",
        "--selection",
        "--private-output",
        "--portable-output",
      ].includes(name)
    )
      fail("unknown-argument");
    const value = argv[index + 1];
    if (!value || value.startsWith("--") || values[name])
      fail("missing-or-duplicate-argument");
    values[name] = value;
  }
  for (const name of [
    "--manifest",
    "--selection",
    "--private-output",
    "--portable-output",
  ])
    if (!values[name]) fail("missing-required-argument");
  if (
    path.resolve(values["--private-output"]) ===
    path.resolve(values["--portable-output"])
  )
    fail("duplicate-output-path");
  return values;
}

async function writeOutput(filename, contents) {
  const absolute = path.resolve(filename);
  const parent = path.dirname(absolute);
  await fs.mkdir(parent, { recursive: true });
  const temporary = path.join(
    parent,
    `.${path.basename(absolute)}.${process.pid}.${Date.now()}.tmp`,
  );
  await fs.writeFile(temporary, contents, {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });
  try {
    await fs.rename(temporary, absolute);
  } catch (error) {
    await fs.unlink(temporary).catch(() => {});
    throw error;
  }
}

function object(value, code = "invalid-people-mapping") {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(code);
  return value;
}

function sourcePath(value) {
  const result = clean(value);
  if (
    !result ||
    result.length > 240 ||
    path.posix.isAbsolute(result) ||
    result.split("/").includes("..") ||
    result.includes("\\")
  )
    fail("invalid-people-source-path");
  return result;
}

function sourceLocator(value) {
  const result = clean(value);
  if (!LOCATOR.test(result)) fail("invalid-people-source-locator");
  return result;
}

function sourceRef(value, filesByPath) {
  const input = object(value);
  const pathValue = sourcePath(input.path);
  const locator = sourceLocator(input.locator);
  const file = filesByPath.get(pathValue.toLocaleLowerCase("en-US"));
  if (!file) fail("people-source-not-in-manifest");
  if (!HEX64.test(file.sha256)) fail("invalid-manifest-source-checksum");
  return {
    sourcePath: file.path,
    sourceChecksum: file.sha256,
    sourceLocator: locator,
  };
}

function text(value, code = "invalid-people-text") {
  const result = clean(value);
  if (!result || result.length > 240) fail(code);
  return result;
}

function personId(value) {
  const result = clean(value);
  if (!KEY.test(result)) fail("invalid-people-id");
  return result;
}

function date(value) {
  const result = clean(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result)) fail("invalid-interaction-date");
  const parsed = new Date(`${result}T00:00:00Z`);
  if (
    Number.isNaN(parsed.valueOf()) ||
    parsed.toISOString().slice(0, 10) !== result
  )
    fail("invalid-interaction-date");
  return result;
}

function manifestRecords(manifest) {
  if (!Array.isArray(manifest.records)) fail("invalid-dry-run-manifest");
  const records = new Map();
  for (const record of manifest.records) {
    object(record, "invalid-dry-run-record");
    const key = clean(record.key);
    if (!SOURCE_KEY.test(key) || records.has(key))
      fail("invalid-dry-run-record");
    records.set(key, record);
  }
  return records;
}

function targetKind(record) {
  if (record.destination?.type === "project") return "project";
  if (record.destination?.type === "quest") return "quest";
  if (record.destination?.type === "library-source") return "note";
  return null;
}

function linkedWork(value, filesByPath, records) {
  const input = object(value);
  const targetSourceKey = clean(input.targetSourceKey);
  if (!SOURCE_KEY.test(targetSourceKey)) fail("invalid-people-target-key");
  const record = records.get(targetSourceKey);
  if (!record) fail("people-target-not-in-manifest");
  const target = clean(input.targetKind).toLocaleLowerCase("en-US");
  if (
    !["project", "quest", "note"].includes(target) ||
    targetKind(record) !== target
  )
    fail("invalid-people-target-kind");
  return {
    targetSourceKey,
    targetKind: target,
    source: sourceRef(input.source, filesByPath),
  };
}

function alias(value, filesByPath) {
  const input = object(value);
  return {
    value: text(input.value),
    source: sourceRef(input.source, filesByPath),
  };
}

function interaction(value, filesByPath) {
  const input = object(value);
  return {
    occurredAt: date(input.occurredAt),
    summary: text(input.summary, "invalid-interaction-summary"),
    channel: text(input.channel, "invalid-interaction-channel"),
    ...(input.followUpOn === undefined || input.followUpOn === null
      ? {}
      : { followUpOn: date(input.followUpOn) }),
    source: sourceRef(input.source, filesByPath),
  };
}

function buildPeople(manifest, selection) {
  if (
    manifest.schemaVersion !== 1 ||
    typeof manifest.source?.fingerprint !== "string"
  )
    fail("invalid-dry-run-manifest");
  if (
    selection.formatVersion !== 1 ||
    selection.mappingVersion !== MAPPING_VERSION
  )
    fail("unsupported-people-mapping-version");
  const filesByPath = new Map();
  if (!Array.isArray(manifest.source.files)) fail("invalid-dry-run-manifest");
  for (const file of manifest.source.files) {
    object(file, "invalid-manifest-source");
    const normalized = sourcePath(file.path).toLocaleLowerCase("en-US");
    if (filesByPath.has(normalized)) fail("duplicate-manifest-source");
    filesByPath.set(normalized, { path: file.path, sha256: file.sha256 });
  }
  const records = manifestRecords(manifest);
  if (!Array.isArray(selection.people) || selection.people.length > MAX_PEOPLE)
    fail("invalid-people-mapping");
  const ids = new Set();
  const people = selection.people.map((value) => {
    const input = object(value);
    const id = personId(input.personId);
    if (ids.has(id)) fail("duplicate-people-id");
    ids.add(id);
    const aliases = Array.isArray(input.aliases)
      ? input.aliases.map((item) => alias(item, filesByPath))
      : [];
    const interactions = Array.isArray(input.interactions)
      ? input.interactions.map((item) => interaction(item, filesByPath))
      : [];
    const linked = Array.isArray(input.linkedWork)
      ? input.linkedWork.map((item) => linkedWork(item, filesByPath, records))
      : [];
    if (
      aliases.length > 16 ||
      interactions.length > MAX_INTERACTIONS ||
      linked.length > MAX_LINKS
    )
      fail("people-mapping-limit");
    return {
      personId: id,
      displayName: text(input.displayName),
      aliases,
      ...(input.organization === undefined || input.organization === null
        ? {}
        : {
            organization: text(
              input.organization.value,
              "invalid-people-organization",
            ),
            organizationSource: sourceRef(
              input.organization.source,
              filesByPath,
            ),
          }),
      source: sourceRef(input.source, filesByPath),
      interactions,
      linkedWork: linked,
    };
  });
  if (
    !Array.isArray(selection.mentions) ||
    selection.mentions.length > MAX_MENTIONS
  )
    fail("invalid-people-mentions");
  const unresolvedMentions = selection.mentions.map((value) => {
    const input = object(value);
    const candidates = Array.isArray(input.candidatePersonIds)
      ? [...new Set(input.candidatePersonIds.map(personId))].sort(cmp)
      : [];
    if (candidates.some((id) => !ids.has(id)))
      fail("mention-candidate-not-in-selection");
    return {
      mention: text(input.mention),
      source: sourceRef(input.source, filesByPath),
      candidatePersonIds: candidates,
      status: "unresolved",
      reason:
        candidates.length > 1
          ? "ambiguous-person-mention"
          : "unresolved-person-mention",
    };
  });
  return { people, unresolvedMentions };
}

function portable(report) {
  return {
    schemaVersion: report.schemaVersion,
    tool: report.tool,
    mappingVersion: report.mappingVersion,
    sourceFingerprint: report.sourceFingerprint,
    counts: report.counts,
    statuses: report.statuses,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const manifestBytes = await fs.readFile(args["--manifest"]);
  const selectionBytes = await fs.readFile(args["--selection"]);
  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  const selection = JSON.parse(selectionBytes.toString("utf8"));
  const { people, unresolvedMentions } = buildPeople(manifest, selection);
  const report = {
    schemaVersion: SCHEMA_VERSION,
    tool: TOOL,
    mappingVersion: MAPPING_VERSION,
    sourceFingerprint: manifest.source.fingerprint,
    dryRunManifestChecksum: sha256(manifestBytes),
    selectionChecksum: sha256(selectionBytes),
    people,
    unresolvedMentions,
    counts: {
      people: people.length,
      aliases: people.reduce(
        (total, person) => total + person.aliases.length,
        0,
      ),
      organizations: people.filter(
        (person) => person.organization !== undefined,
      ).length,
      interactions: people.reduce(
        (total, person) => total + person.interactions.length,
        0,
      ),
      linkedWork: people.reduce(
        (total, person) => total + person.linkedWork.length,
        0,
      ),
      unresolvedMentions: unresolvedMentions.length,
    },
    statuses: {
      peopleProposed: people.length,
      linkedWorkExplicit: people.reduce(
        (total, person) => total + person.linkedWork.length,
        0,
      ),
      mentionsUnresolved: unresolvedMentions.length,
    },
  };
  await writeOutput(args["--private-output"], json(report));
  await writeOutput(args["--portable-output"], json(portable(report)));
}

try {
  await main();
} catch (error) {
  process.stderr.write(
    `people-mapping failed: ${error?.code && /^[a-z0-9-]+$/.test(error.code) ? error.code : "operation-failed"}\n`,
  );
  process.exitCode = 1;
}
