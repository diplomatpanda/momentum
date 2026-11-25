import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import {
  mkdir,
  open as openFile,
  readdir,
  rename,
  rm,
  lstat,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { copyFileVerified, streamFileDigest } from "../m20-stream.mjs";

export const VAULT_SOURCE_COPY_DIRECTORY = "vault-source-copy";
export const VAULT_ARCHIVE_MANIFEST = "manifest.json";
export const VAULT_ARCHIVE_ACQUISITION = "acquisition.json";
export const VAULT_ARCHIVE_INDEX = "index.json";

const SHA256 = /^[a-f0-9]{64}$/u;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const MAX_METADATA_BYTES = 16 * 1024 * 1024;
const MAX_FILES = 100_000;
const MAX_PATH_BYTES = 4 * 1024;
const MAX_FAMILY_BYTES = 512;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024 * 1024;
const NO_REPLACE_HELPER = fileURLToPath(
  new URL("../m20-renameat2-noreplace.py", import.meta.url),
);

function fail(message) {
  throw new Error(message);
}

async function publishNoReplace(stage, destination) {
  if (process.platform !== "linux") {
    await rename(stage, destination);
    return;
  }
  await new Promise((resolvePromise, reject) => {
    execFile(
      "/usr/bin/python3",
      ["-I", "-S", NO_REPLACE_HELPER, stage, destination],
      { env: { PATH: "/usr/bin:/bin" }, maxBuffer: 1024 },
      (error) => {
        if (!error) {
          resolvePromise();
          return;
        }
        if (error.code === 17) {
          const conflict = new Error(
            "archive destination was created concurrently",
          );
          conflict.code = "EEXIST";
          reject(conflict);
          return;
        }
        reject(new Error("atomic archive publication is unavailable"));
      },
    );
  });
}

function canonicalJson(value) {
  return `${JSON.stringify(value)}\n`;
}

function hashText(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function exactKeys(value, required, optional = []) {
  const allowed = new Set([...required, ...optional]);
  return (
    Object.keys(value).every((key) => allowed.has(key)) &&
    required.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

function absoluteRoot(root, label) {
  if (typeof root !== "string" || !root) fail(`${label} is required`);
  if (!isAbsolute(root)) fail(`${label} must be an absolute directory`);
  return resolve(root);
}

function cleanRelativePath(value, label) {
  if (
    typeof value !== "string" ||
    !value ||
    value.includes("\\") ||
    /[\u0000-\u001f\u007f]/u.test(value)
  )
    fail(`${label} path is invalid`);
  if (Buffer.byteLength(value, "utf8") > MAX_PATH_BYTES)
    fail(`${label} path is too long`);
  if (value.startsWith("/") || /^[A-Za-z]:/u.test(value))
    fail(`${label} path is not relative`);
  const parts = value.split("/");
  if (parts.some((part) => !part || part === "." || part === ".."))
    fail(`${label} path is not safe`);
  return value;
}

function safeSourcePath(root, pathValue) {
  const clean = cleanRelativePath(pathValue, "source");
  const candidate = resolve(root, ...clean.split("/"));
  const rel = relative(root, candidate);
  if (
    !rel ||
    rel.startsWith(`..${sep}`) ||
    rel === ".." ||
    /^[A-Za-z]:/u.test(rel)
  )
    fail("source path escapes snapshot");
  return candidate;
}

function assertOutside(candidate, forbidden, label) {
  const target = resolve(candidate);
  const base = resolve(forbidden);
  const rel = relative(base, target);
  if (!rel || (rel !== ".." && !rel.startsWith(`..${sep}`)))
    fail(`${label} overlaps an input`);
}

async function assertDirectory(pathValue, label, { missing = false } = {}) {
  let entry;
  try {
    entry = await lstat(pathValue);
  } catch (error) {
    if (missing && error?.code === "ENOENT") return false;
    throw error;
  }
  if (entry.isSymbolicLink()) fail(`${label} cannot be symbolic`);
  if (!entry.isDirectory()) fail(`${label} must be a directory`);
  return true;
}

async function assertNoSymlinkAncestors(pathValue, label) {
  const target = resolve(pathValue);
  const root = /^[A-Za-z]:/u.test(target) ? target.slice(0, 3) : sep;
  let cursor = target;
  const ancestors = [];
  while (cursor && cursor !== root && cursor !== dirname(cursor)) {
    ancestors.push(cursor);
    cursor = dirname(cursor);
  }
  ancestors.push(root);
  for (const ancestor of ancestors.reverse()) {
    try {
      const entry = await lstat(ancestor);
      if (entry.isSymbolicLink())
        fail(`${label} cannot use symbolic ancestors`);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
}

function assertRegular(entry, label) {
  if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1)
    fail(`${label} must be an immutable regular file`);
}

async function readBoundedJson(pathValue, label) {
  await assertNoSymlinkAncestors(pathValue, label);
  const handle = await openFile(
    pathValue,
    fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0),
  );
  try {
    const before = await handle.stat();
    assertRegular(before, label);
    if (before.size > MAX_METADATA_BYTES)
      fail(`${label} exceeds metadata limit`);
    const text = await handle.readFile({ encoding: "utf8" });
    const after = await handle.stat();
    assertRegular(after, label);
    if (
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs ||
      before.ctimeMs !== after.ctimeMs
    )
      fail(`${label} changed while it was read`);
    try {
      return JSON.parse(text);
    } catch {
      fail(`${label} is not valid JSON`);
    }
  } finally {
    await handle.close().catch(() => {});
  }
}

function validateAcquisition(acquisition) {
  if (
    !acquisition ||
    acquisition.version !== 1 ||
    !Array.isArray(acquisition.files) ||
    !SHA256.test(acquisition.fingerprint) ||
    !exactKeys(acquisition, ["version", "files", "fingerprint"])
  )
    fail("invalid acquisition metadata");
  if (acquisition.files.length > MAX_FILES)
    fail("acquisition has too many files");
  const paths = new Set();
  let total = 0;
  const files = acquisition.files.map((file, index) => {
    if (
      !file ||
      typeof file !== "object" ||
      !exactKeys(file, ["path", "size", "sha256"])
    )
      fail("invalid acquisition file");
    const pathValue = cleanRelativePath(file.path, `acquisition file ${index}`);
    if (
      paths.has(pathValue) ||
      !SHA256.test(file.sha256) ||
      !Number.isSafeInteger(file.size) ||
      file.size < 0
    )
      fail("invalid acquisition file");
    paths.add(pathValue);
    total += file.size;
    if (total > MAX_TOTAL_BYTES) fail("acquisition exceeds byte limit");
    return { path: pathValue, size: file.size, sha256: file.sha256 };
  });
  const fingerprint = hashText(JSON.stringify(files));
  if (fingerprint !== acquisition.fingerprint)
    fail("acquisition fingerprint mismatch");
  return { version: 1, fingerprint, files };
}

function validateIndex(index, acquisition) {
  if (
    !index ||
    index.version !== 1 ||
    !Array.isArray(index.files) ||
    index.files.length > MAX_FILES ||
    !exactKeys(index, ["version", "files"])
  )
    fail("invalid source index metadata");
  const acquired = new Set(acquisition.files.map((file) => file.path));
  const seen = new Set();
  const files = index.files.map((file, indexPosition) => {
    if (
      !file ||
      typeof file !== "object" ||
      !exactKeys(file, ["path", "family"], ["libraryId"])
    )
      fail("invalid source index file");
    const pathValue = cleanRelativePath(
      file.path,
      `index file ${indexPosition}`,
    );
    if (
      !acquired.has(pathValue) ||
      seen.has(pathValue) ||
      typeof file.family !== "string" ||
      !file.family ||
      /[\u0000-\u001f\u007f]/u.test(file.family) ||
      Buffer.byteLength(file.family, "utf8") > MAX_FAMILY_BYTES
    )
      fail("source index does not exactly match acquisition");
    if (
      file.libraryId !== undefined &&
      (typeof file.libraryId !== "string" || !UUID.test(file.libraryId))
    )
      fail("invalid source index library id");
    seen.add(pathValue);
    return file.libraryId === undefined
      ? { path: pathValue, family: file.family }
      : { path: pathValue, family: file.family, libraryId: file.libraryId };
  });
  if (seen.size !== acquired.size)
    fail("source index does not exactly match acquisition");
  return { version: 1, files };
}

function manifestFrom(acquisition, index) {
  const byPath = new Map(index.files.map((file) => [file.path, file]));
  return {
    version: 1,
    fingerprint: acquisition.fingerprint,
    files: acquisition.files.map((source) => {
      const metadata = byPath.get(source.path);
      const file = {
        id: hashText(source.path),
        path: source.path,
        size: source.size,
        sha256: source.sha256,
        family: metadata.family,
      };
      if (metadata.libraryId !== undefined) file.libraryId = metadata.libraryId;
      return file;
    }),
  };
}

function summary(mode, manifest) {
  return {
    mode,
    fingerprint: manifest.fingerprint,
    files: manifest.files.length,
    linkedFiles: manifest.files.filter((file) => file.libraryId !== undefined)
      .length,
    bytes: manifest.files.reduce((sum, file) => sum + file.size, 0),
  };
}

function validateManifest(manifest) {
  if (
    !manifest ||
    manifest.version !== 1 ||
    !SHA256.test(manifest.fingerprint) ||
    !Array.isArray(manifest.files) ||
    manifest.files.length > MAX_FILES ||
    !exactKeys(manifest, ["version", "fingerprint", "files"])
  )
    fail("invalid archive manifest");
  const paths = new Set();
  let total = 0;
  const files = manifest.files.map((file, index) => {
    if (
      !file ||
      typeof file !== "object" ||
      !exactKeys(
        file,
        ["id", "path", "size", "sha256", "family"],
        ["libraryId"],
      )
    )
      fail("invalid archive file");
    const pathValue = cleanRelativePath(file.path, `archive file ${index}`);
    if (
      paths.has(pathValue) ||
      file.id !== hashText(pathValue) ||
      !SHA256.test(file.sha256) ||
      !Number.isSafeInteger(file.size) ||
      file.size < 0 ||
      typeof file.family !== "string" ||
      !file.family ||
      /[\u0000-\u001f\u007f]/u.test(file.family) ||
      Buffer.byteLength(file.family, "utf8") > MAX_FAMILY_BYTES
    )
      fail("invalid archive file");
    if (
      file.libraryId !== undefined &&
      (typeof file.libraryId !== "string" || !UUID.test(file.libraryId))
    )
      fail("invalid archive library id");
    paths.add(pathValue);
    total += file.size;
    if (total > MAX_TOTAL_BYTES) fail("archive exceeds byte limit");
    return file.libraryId === undefined
      ? {
          id: file.id,
          path: pathValue,
          size: file.size,
          sha256: file.sha256,
          family: file.family,
        }
      : {
          id: file.id,
          path: pathValue,
          size: file.size,
          sha256: file.sha256,
          family: file.family,
          libraryId: file.libraryId,
        };
  });
  return { version: 1, fingerprint: manifest.fingerprint, files };
}

async function listSnapshotFiles(root, current = root, result = []) {
  const entries = await readdir(current, { withFileTypes: true });
  for (const entry of entries) {
    const child = join(current, entry.name);
    if (entry.isSymbolicLink()) fail("snapshot contains a symbolic link");
    if (entry.isDirectory()) {
      await listSnapshotFiles(root, child, result);
      continue;
    }
    const stat = await lstat(child);
    assertRegular(stat, "snapshot file");
    const pathValue = relative(root, child).split(sep).join("/");
    cleanRelativePath(pathValue, "snapshot");
    result.push({ path: pathValue, size: stat.size });
  }
  return result;
}

async function assertSnapshotMatches(snapshot, acquisition) {
  await assertNoSymlinkAncestors(snapshot, "snapshot");
  const listed = new Map(
    (await listSnapshotFiles(snapshot)).map((file) => [file.path, file]),
  );
  if (listed.size !== acquisition.files.length)
    fail("snapshot does not exactly match acquisition");
  for (const file of acquisition.files) {
    const actual = listed.get(file.path);
    if (!actual || actual.size !== file.size)
      fail("snapshot does not exactly match acquisition");
    await streamFileDigest(safeSourcePath(snapshot, file.path), {
      expectedSha256: file.sha256,
      expectedSize: file.size,
      maxBytes: MAX_TOTAL_BYTES,
      label: "vault source",
    });
  }
}

async function assertArchiveLayout(root) {
  await assertDirectory(root, "archive");
  const entries = await readdir(root, { withFileTypes: true });
  const allowed = new Set([
    VAULT_ARCHIVE_MANIFEST,
    VAULT_ARCHIVE_ACQUISITION,
    VAULT_ARCHIVE_INDEX,
    "blobs",
  ]);
  for (const entry of entries) {
    if (!allowed.has(entry.name) || entry.isSymbolicLink())
      fail("archive contains unexpected entries");
  }
  await assertDirectory(join(root, "blobs"), "archive blobs");
}

async function readArchiveMetadata(root) {
  const archive = absoluteRoot(root, "archive");
  await assertNoSymlinkAncestors(archive, "archive");
  await assertArchiveLayout(archive);
  const acquisition = validateAcquisition(
    await readBoundedJson(
      join(archive, VAULT_ARCHIVE_ACQUISITION),
      "archive acquisition",
    ),
  );
  const index = validateIndex(
    await readBoundedJson(join(archive, VAULT_ARCHIVE_INDEX), "archive index"),
    acquisition,
  );
  const manifest = validateManifest(
    await readBoundedJson(
      join(archive, VAULT_ARCHIVE_MANIFEST),
      "archive manifest",
    ),
  );
  const expected = manifestFrom(acquisition, index);
  if (JSON.stringify(expected) !== JSON.stringify(manifest))
    fail("archive manifest does not match context");
  return { root: archive, acquisition, index, manifest };
}

async function verifyArchiveBlobs(metadata) {
  const expected = new Set(metadata.manifest.files.map((file) => file.sha256));
  const sizes = new Map(
    metadata.manifest.files.map((file) => [file.sha256, file.size]),
  );
  const entries = await readdir(join(metadata.root, "blobs"), {
    withFileTypes: true,
  });
  for (const entry of entries) {
    if (
      entry.isSymbolicLink() ||
      !entry.isFile() ||
      !SHA256.test(entry.name) ||
      !expected.has(entry.name)
    )
      fail("archive blob layout is invalid");
  }
  if (entries.filter((entry) => entry.isFile()).length !== expected.size)
    fail("archive blob set does not match manifest");
  for (const checksum of expected) {
    await streamFileDigest(join(metadata.root, "blobs", checksum), {
      expectedSha256: checksum,
      expectedSize: sizes.get(checksum),
      maxBytes: MAX_TOTAL_BYTES,
      label: "archive blob",
    });
  }
  return metadata;
}

export function vaultSourceCopyRoot(
  assetRoot = process.env.MOMENTUM_ASSET_ROOT,
) {
  return join(
    absoluteRoot(assetRoot, "MOMENTUM_ASSET_ROOT"),
    VAULT_SOURCE_COPY_DIRECTORY,
  );
}

export async function readVaultArchive(root) {
  try {
    await lstat(root);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
  return (await readArchiveMetadata(root)).manifest;
}

export async function openVaultArchiveSource(root, file) {
  const metadata = await readArchiveMetadata(root);
  const selected = metadata.manifest.files.find(
    (entry) =>
      entry.id === file.id &&
      entry.path === file.path &&
      entry.size === file.size &&
      entry.sha256 === file.sha256,
  );
  if (!selected) fail("archive source is not declared");
  const blob = join(metadata.root, "blobs", selected.sha256);
  const blobEntry = await lstat(blob);
  assertRegular(blobEntry, "archive blob");
  const handle = await openFile(
    blob,
    fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0),
  );
  try {
    const before = await handle.stat();
    assertRegular(before, "archive blob");
    if (before.size !== selected.size)
      fail("archive blob size does not match manifest");
    const digest = createHash("sha256");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let total = 0;
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, total);
      if (!bytesRead) break;
      total += bytesRead;
      digest.update(buffer.subarray(0, bytesRead));
    }
    const after = await handle.stat();
    if (
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs ||
      before.ctimeMs !== after.ctimeMs ||
      total !== selected.size ||
      digest.digest("hex") !== selected.sha256
    )
      fail("archive blob changed or does not match manifest");
    return handle;
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
}

export async function verifyVaultArchive(root) {
  const metadata = await readArchiveMetadata(root);
  await verifyArchiveBlobs(metadata);
  return summary("verified", metadata.manifest);
}

function normalizePublishArgs(args) {
  if (!args || typeof args !== "object") fail("publish options are required");
  return {
    snapshot: absoluteRoot(args.snapshot, "snapshot"),
    acquisition: args.acquisition,
    index: args.index,
    out: absoluteRoot(args.out ?? vaultSourceCopyRoot(), "archive output"),
  };
}

async function loadContextValue(value, label) {
  if (typeof value === "string")
    return readBoundedJson(absoluteRoot(value, label), label);
  return value;
}

export async function publishVaultArchive(args) {
  const options = normalizePublishArgs(args);
  assertOutside(options.out, options.snapshot, "archive output");
  if (typeof args.acquisition === "string")
    assertOutside(options.out, args.acquisition, "archive output");
  if (typeof args.index === "string")
    assertOutside(options.out, args.index, "archive output");
  await assertDirectory(options.snapshot, "snapshot");
  const acquisition = validateAcquisition(
    await loadContextValue(options.acquisition, "acquisition"),
  );
  const index = validateIndex(
    await loadContextValue(options.index, "index"),
    acquisition,
  );
  await assertSnapshotMatches(options.snapshot, acquisition);
  const manifest = manifestFrom(acquisition, index);
  try {
    await lstat(options.out);
    const existing = await readArchiveMetadata(options.out);
    if (JSON.stringify(existing.manifest) !== JSON.stringify(manifest))
      fail("archive output already contains a different archive");
    await verifyArchiveBlobs(existing);
    return summary("replay", manifest);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const parent = dirname(options.out);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  await assertNoSymlinkAncestors(parent, "archive output");
  const stage = join(parent, `.vault-source-copy-${randomUUID()}.partial`);
  try {
    await mkdir(join(stage, "blobs"), { recursive: true, mode: 0o700 });
    for (const source of acquisition.files) {
      const destination = join(stage, "blobs", source.sha256);
      let exists = false;
      try {
        const entry = await lstat(destination);
        assertRegular(entry, "staged archive blob");
        exists = true;
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
      if (exists) {
        await streamFileDigest(destination, {
          expectedSha256: source.sha256,
          expectedSize: source.size,
          label: "staged archive blob",
        });
      } else {
        await copyFileVerified(
          safeSourcePath(options.snapshot, source.path),
          destination,
          {
            expectedSha256: source.sha256,
            expectedSize: source.size,
            maxBytes: MAX_TOTAL_BYTES,
            label: "vault source",
          },
        );
      }
    }
    await writeFile(
      join(stage, VAULT_ARCHIVE_ACQUISITION),
      canonicalJson(acquisition),
      { flag: "wx", mode: 0o600 },
    );
    await writeFile(join(stage, VAULT_ARCHIVE_INDEX), canonicalJson(index), {
      flag: "wx",
      mode: 0o600,
    });
    await writeFile(
      join(stage, VAULT_ARCHIVE_MANIFEST),
      canonicalJson(manifest),
      { flag: "wx", mode: 0o600 },
    );
    try {
      await publishNoReplace(stage, options.out);
    } catch (error) {
      if (error?.code !== "EEXIST" && error?.code !== "ENOTEMPTY") throw error;
      const existing = await readArchiveMetadata(options.out);
      if (JSON.stringify(existing.manifest) !== JSON.stringify(manifest))
        fail("archive output already contains a different archive");
      await verifyArchiveBlobs(existing);
      return summary("replay", manifest);
    }
    return summary("published", manifest);
  } finally {
    await rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}

export async function restoreVaultArchive({ archive, out }) {
  const metadata = await verifyArchiveBlobs(await readArchiveMetadata(archive));
  const destination = absoluteRoot(out, "restore output");
  assertOutside(destination, metadata.root, "restore output");
  await assertNoSymlinkAncestors(destination, "restore output");
  try {
    await lstat(destination);
    fail("restore output must not already exist");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const parent = dirname(destination);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const stage = join(parent, `.vault-restore-${randomUUID()}.partial`);
  try {
    await mkdir(join(stage, "blobs"), { recursive: true, mode: 0o700 });
    for (const name of [
      VAULT_ARCHIVE_MANIFEST,
      VAULT_ARCHIVE_ACQUISITION,
      VAULT_ARCHIVE_INDEX,
    ]) {
      const source = join(/* turbopackIgnore: true */ metadata.root, name);
      const digest = await streamFileDigest(source, {
        maxBytes: MAX_METADATA_BYTES,
        label: "archive context",
      });
      await copyFileVerified(source, join(stage, name), {
        expectedSha256: digest.sha256,
        expectedSize: digest.size,
        maxBytes: MAX_METADATA_BYTES,
        label: "archive context",
      });
    }
    for (const checksum of new Set(
      metadata.manifest.files.map((file) => file.sha256),
    )) {
      await copyFileVerified(
        join(metadata.root, "blobs", checksum),
        join(stage, "blobs", checksum),
        {
          expectedSha256: checksum,
          expectedSize: metadata.manifest.files.find(
            (file) => file.sha256 === checksum,
          ).size,
          maxBytes: MAX_TOTAL_BYTES,
          label: "archive blob",
        },
      );
    }
    await verifyArchiveBlobs(await readArchiveMetadata(stage));
    try {
      await publishNoReplace(stage, destination);
    } catch (error) {
      if (error?.code === "EEXIST" || error?.code === "ENOTEMPTY")
        fail("restore output must not already exist");
      throw error;
    }
  } finally {
    await rm(stage, { recursive: true, force: true }).catch(() => {});
  }
  return summary("restored", metadata.manifest);
}
