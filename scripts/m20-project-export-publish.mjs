import { execFile } from "node:child_process";
import { gunzipSync } from "node:zlib";
import { randomUUID } from "node:crypto";
import {
  access,
  constants,
  mkdir,
  lstat,
  rm,
  writeFile,
  readFile,
  mkdtemp,
} from "node:fs/promises";
import { dirname, join, resolve, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  assertConfinedDirectory,
  assertConfinedFile,
  assertSafeAncestors,
  assertSafeEntry,
  canonicalJson,
  isWithin,
  safeAttachmentPath,
  streamFileDigest,
  assertFreeBytes,
  copyFileVerified,
  validateBundle,
} from "./m20-export.mjs";
import { readSelectedProjectGraph } from "./m20-project-export-read.mjs";

const execute = promisify(execFile);
const renameat2Helper = fileURLToPath(
  new URL("./m20-renameat2-noreplace.py", import.meta.url),
);

function fail(code, message, details = {}) {
  const error = new Error(message);
  error.code = code;
  error.details = details;
  throw error;
}

async function assertPrivateDirectory(path, label) {
  if (!isAbsolute(path))
    fail("absolute_path_required", `${label} must be absolute`);
  await assertSafeAncestors(path);
  const stat = await assertSafeEntry(path, { directory: true });
  assertPrivateOwned(stat, label);
  return resolve(path);
}

function assertPrivateOwned(stat, label) {
  if (process.platform !== "win32") {
    if ((stat.mode & 0o077) !== 0)
      fail(
        "directory_not_private",
        `${label} must not be group/world accessible`,
      );
    if (typeof process.getuid === "function" && stat.uid !== process.getuid())
      fail("directory_not_owned", `${label} must be owned by the exporter`);
  }
}

async function assertOutputTarget(exportRoot, output) {
  const destination = resolve(output);
  if (!isWithin(exportRoot, destination) || destination === exportRoot)
    fail("output_outside_root", "output must be a new child of export root");
  await assertSafeAncestors(destination);
  const parent = dirname(destination);
  const parentStat = await assertSafeEntry(parent, { directory: true });
  assertPrivateOwned(parentStat, "output parent");
  if (!isWithin(exportRoot, parent))
    fail(
      "output_parent_outside_root",
      "output parent must remain inside export root",
    );
  try {
    await lstat(destination);
    fail("output_exists", "output destination already exists");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  return destination;
}

async function publishedAssetPath(assetRoot, attachment) {
  if (!safeAttachmentPath(attachment.path))
    fail("unsafe_attachment_path", "attachment path is not canonical");
  const checksum = attachment.sha256;
  const source = join(assetRoot, checksum.slice(0, 2), checksum);
  if (!isWithin(assetRoot, source))
    fail("asset_outside_root", "asset escapes asset root");
  const shardStat = await assertSafeEntry(dirname(source), { directory: true });
  assertPrivateOwned(shardStat, "asset shard");
  await assertConfinedFile(assetRoot, source);
  return source;
}

async function materializePublishedAsset(assetRoot, attachment) {
  let format = attachment.storageFormat;
  if (!format) {
    try {
      return {
        source: await publishedAssetPath(assetRoot, attachment),
        cleanup: null,
      };
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      // Reclaimed originals are discoverable by the managed representation
      // suffix; the portable bundle still contains the original bytes.
      for (const candidate of ["jxl", "gzip"]) {
        const candidatePath = join(
          assetRoot,
          ".representations",
          attachment.sha256.slice(0, 2),
          `${attachment.sha256}${candidate === "jxl" ? ".jxl" : ".gz"}`,
        );
        try {
          await assertConfinedFile(assetRoot, candidatePath);
          format = candidate;
          break;
        } catch (candidateError) {
          if (candidateError?.code !== "ENOENT") throw candidateError;
        }
      }
      if (!format) throw error;
    }
  }
  if (format === "raw")
    return {
      source: await publishedAssetPath(assetRoot, attachment),
      cleanup: null,
    };
  const extension = format === "jxl" ? ".jxl" : ".gz";
  const stored = join(
    assetRoot,
    ".representations",
    attachment.sha256.slice(0, 2),
    `${attachment.sha256}${extension}`,
  );
  if (!isWithin(assetRoot, stored))
    fail("asset_outside_root", "asset escapes root");
  await assertConfinedFile(assetRoot, stored);
  const encoded = await readFile(stored);
  if (encoded.byteLength > 512 * 1024 * 1024)
    fail(
      "asset_integrity_mismatch",
      "stored representation exceeds the byte limit",
    );
  const directory = await mkdtemp(
    join(assetRoot, ".staging", "export-decode-"),
  );
  const output = join(directory, "decoded.jpg");
  try {
    if (format === "gzip")
      await writeFile(output, gunzipSync(encoded), { flag: "wx", mode: 0o600 });
    else {
      await execute(
        process.env.MOMENTUM_DJXL_PATH?.trim() || "djxl",
        [stored, output, "--quiet"],
        {
          maxBuffer: 16 * 1024,
          timeout: Number(process.env.MOMENTUM_IMAGE_TOOL_TIMEOUT_MS ?? 30_000),
          windowsHide: true,
        },
      );
    }
    return {
      source: output,
      cleanup: async () => rm(directory, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

function assetVerification(attachment, label) {
  return {
    expectedSha256: attachment.sha256,
    expectedSize: attachment.size,
    maxBytes: attachment.size,
    label,
  };
}

function publishedAssetMismatch(error, attachment) {
  if (error?.code) throw error;
  fail(
    "asset_integrity_mismatch",
    "published asset bytes do not match the projection",
    { checksum: attachment.sha256 },
  );
}

export async function verifyPublishedAssetFile(assetRoot, attachment) {
  const materialized = await materializePublishedAsset(assetRoot, attachment);
  try {
    await streamFileDigest(
      materialized.source,
      assetVerification(attachment, "published asset"),
    );
  } catch (error) {
    publishedAssetMismatch(error, attachment);
  } finally {
    await materialized.cleanup?.();
  }
}

export async function copyPublishedAsset(
  assetRoot,
  attachment,
  destination,
  { label = "published asset" } = {},
) {
  const materialized = await materializePublishedAsset(assetRoot, attachment);
  try {
    return await copyFileVerified(
      materialized.source,
      destination,
      assetVerification(attachment, label),
    );
  } catch (error) {
    publishedAssetMismatch(error, attachment);
  } finally {
    await materialized.cleanup?.();
  }
}

export async function publishNoReplace(
  stage,
  destination,
  { file = false } = {},
) {
  if (process.platform !== "linux")
    fail(
      "atomic_no_replace_unavailable",
      "host lacks the reviewed atomic no-replace directory publish primitive",
    );
  try {
    await execute(
      "/usr/bin/python3",
      [
        "-I",
        "-S",
        renameat2Helper,
        ...(file ? ["--file"] : []),
        stage,
        destination,
      ],
      { env: { PATH: "/usr/bin:/bin" }, maxBuffer: 1024 },
    );
  } catch (error) {
    if (error?.code === 17)
      fail("destination_exists_race", "destination was created concurrently");
    fail("atomic_no_replace_failed", "atomic no-replace publish failed");
  }
}

async function assertNoReplacePrerequisite() {
  if (process.platform !== "linux")
    fail(
      "atomic_no_replace_unavailable",
      "owner export requires the reviewed Linux no-replace publish primitive",
    );
  try {
    await access("/usr/bin/python3", constants.X_OK);
    await access(renameat2Helper, constants.R_OK);
    await execute(
      "/usr/bin/python3",
      [
        "-I",
        "-S",
        "-c",
        "import ctypes, platform; assert platform.system() == 'Linux'; assert platform.libc_ver()[0].lower() == 'glibc'; ctypes.CDLL(None).renameat2",
      ],
      { env: { PATH: "/usr/bin:/bin" }, maxBuffer: 1024 },
    );
  } catch {
    fail(
      "atomic_no_replace_unavailable",
      "owner export requires /usr/bin/python3 with the standard ctypes module and its no-replace helper",
    );
  }
}

/** Validate host, directory, and no-replace prerequisites before opening the database. */
export async function assertOwnerExportPrerequisites(options) {
  await assertNoReplacePrerequisite();
  const exportRoot = await assertPrivateDirectory(
    options.exportRoot,
    "export root",
  );
  const assetRoot = await assertPrivateDirectory(
    options.assetRoot,
    "asset root",
  );
  const out = await assertOutputTarget(exportRoot, options.out);
  return { ...options, exportRoot, assetRoot, out };
}

export async function publishCanonicalProjection(
  projection,
  { exportRoot, out, assetRoot },
) {
  if (!projection?.manifest || !Array.isArray(projection.rows))
    fail("invalid_projection", "a canonical project projection is required");
  const root = await assertPrivateDirectory(exportRoot, "export root");
  const assets = await assertPrivateDirectory(assetRoot, "asset root");
  const destination = await assertOutputTarget(root, out);
  const parent = dirname(destination);
  const stage = join(parent, `.m20-stage-${randomUUID()}`);
  let staged = false;
  try {
    await mkdir(stage, { mode: 0o700 });
    staged = true;
    const stageStat = await assertSafeEntry(stage, { directory: true });
    assertPrivateOwned(stageStat, "staging directory");
    const recordsBytes = Buffer.from(
      `${projection.rows.map((row) => canonicalJson(row)).join("\n")}\n`,
      "utf8",
    );
    const recordsPath = join(stage, "records.jsonl");
    await writeFile(recordsPath, recordsBytes, { flag: "wx" });
    const attachmentsDirectory = join(stage, "attachments");
    await mkdir(attachmentsDirectory, { mode: 0o700 });
    const attachmentsStat = await assertSafeEntry(attachmentsDirectory, {
      directory: true,
    });
    assertPrivateOwned(attachmentsStat, "staging attachments directory");
    await assertConfinedDirectory(stage, attachmentsDirectory);
    const unique = new Map();
    for (const attachment of projection.manifest.attachments)
      unique.set(attachment.sha256, attachment.size);
    await assertFreeBytes(
      parent,
      [...unique.values()].reduce((sum, size) => sum + size, 0),
      "export staging",
    );
    const written = new Set();
    for (const attachment of projection.manifest.attachments) {
      if (!written.has(attachment.path)) {
        const target = join(stage, attachment.path);
        await copyPublishedAsset(assets, attachment, target);
        written.add(attachment.path);
      }
    }
    const manifestPath = join(stage, "manifest.json");
    await writeFile(
      manifestPath,
      `${JSON.stringify(projection.manifest, null, 2)}\n`,
      {
        encoding: "utf8",
        flag: "wx",
      },
    );
    await validateBundle(stage);
    await publishNoReplace(stage, destination);
    staged = false;
    return {
      projectId: projection.projectId,
      schemaVersion: projection.manifest.schemaVersion,
      counts: projection.manifest.recordCounts,
      recordsSha256: projection.recordsSha256,
    };
  } finally {
    if (staged) await rm(stage, { recursive: true, force: true });
  }
}

function parseArgs(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (
      ![
        "--project",
        "--export-root",
        "--out",
        "--asset-root",
        "--generated-at",
      ].includes(key) ||
      values.has(key)
    )
      fail(
        "invalid_arguments",
        "arguments must be recognized unique named options",
      );
    const value = argv[++index];
    if (!value || value.startsWith("--"))
      fail("invalid_arguments", `${key} requires a value`);
    values.set(key, value);
  }
  for (const key of ["--project", "--export-root", "--out", "--asset-root"])
    if (!values.has(key)) fail("invalid_arguments", `${key} is required`);
  return {
    projectId: values.get("--project"),
    exportRoot: values.get("--export-root"),
    out: values.get("--out"),
    assetRoot: values.get("--asset-root"),
    generatedAt: values.get("--generated-at") ?? new Date().toISOString(),
  };
}

export async function runProjectExportCli(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  const checkedOptions = await assertOwnerExportPrerequisites(options);
  if (!process.env.DATABASE_URL)
    fail(
      "database_url_required",
      "DATABASE_URL is required for project export",
    );
  const { default: postgres } = await import("postgres");
  const sql = postgres(process.env.DATABASE_URL, { max: 2, prepare: false });
  try {
    const projection = await readSelectedProjectGraph(sql, options.projectId, {
      generatedAt: options.generatedAt,
    });
    return await publishCanonicalProjection(projection, checkedOptions);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

export function projectExportFailureCode(error) {
  return typeof error?.code === "string" &&
    /^[a-z][a-z0-9_]{1,63}$/.test(error.code)
    ? error.code
    : "project_export_failed";
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  runProjectExportCli()
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      console.error(JSON.stringify({ error: projectExportFailureCode(error) }));
      process.exitCode = 1;
    });
}
