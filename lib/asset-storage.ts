import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readdir, rename, rm, lstat } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import path from "node:path";

export const DEFAULT_ASSET_MAX_BYTES = 50 * 1024 * 1024;
export const MAX_ASSET_MAX_BYTES = 512 * 1024 * 1024;
const SHA256 = /^[a-f0-9]{64}$/;
const SOURCE_KEY = /^[^\x00-\x1f\x7f/\\]{1,200}$/;
const SAFE_INLINE_TYPES = new Set(["image/png", "image/jpeg"]);
const STAGING_NAME = /^\.asset-([a-f0-9]{64})-([0-9a-f-]+)\.tmp$/;
const PARTIAL_STAGING_NAME = /^\.asset-([a-f0-9]{64})-([0-9a-f-]+)\.partial$/;
const noFollow =
  typeof (fsConstants as { O_NOFOLLOW?: number }).O_NOFOLLOW === "number"
    ? (fsConstants as { O_NOFOLLOW: number }).O_NOFOLLOW
    : 0;

export type AssetStorageErrorCode =
  | "asset-root-missing"
  | "asset-root-invalid"
  | "asset-source-invalid"
  | "asset-source-symlink"
  | "asset-source-hardlink"
  | "asset-too-large"
  | "asset-checksum-mismatch"
  | "asset-missing"
  | "asset-invalid-blob";

export class AssetStorageError extends Error {
  readonly code: AssetStorageErrorCode;

  constructor(code: AssetStorageErrorCode, message: string) {
    super(message);
    this.name = "AssetStorageError";
    this.code = code;
  }
}

export function assetRoot(): string | null {
  const configured = process.env.MOMENTUM_ASSET_ROOT?.trim();
  if (!configured) return null;
  if (!path.isAbsolute(configured))
    throw new AssetStorageError(
      "asset-root-invalid",
      "MOMENTUM_ASSET_ROOT must be an absolute private directory.",
    );
  return path.resolve(configured);
}

export function assetMaxBytes(): number {
  const configured = process.env.MOMENTUM_ASSET_MAX_BYTES?.trim();
  if (!configured) return DEFAULT_ASSET_MAX_BYTES;
  const value = Number(configured);
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_ASSET_MAX_BYTES)
    throw new AssetStorageError(
      "asset-root-invalid",
      `MOMENTUM_ASSET_MAX_BYTES must be between 1 and ${MAX_ASSET_MAX_BYTES} bytes.`,
    );
  return value;
}

function requireRoot() {
  const root = assetRoot();
  if (!root)
    throw new AssetStorageError(
      "asset-root-missing",
      "Private asset storage is not configured.",
    );
  return root;
}

export function validateSourceKey(value: string): string {
  if (typeof value !== "string" || !SOURCE_KEY.test(value))
    throw new AssetStorageError(
      "asset-source-invalid",
      "Attachment source key must be a non-path opaque key.",
    );
  return value;
}

/** Normalize only metadata. This value is never used to locate a blob. */
export function normalizeOriginalReference(value: string): string {
  if (typeof value !== "string" || !value.trim() || value.includes("\0"))
    throw new AssetStorageError(
      "asset-source-invalid",
      "Attachment reference must be a non-empty relative path.",
    );
  const normalized = value.trim().replaceAll("\\", "/");
  if (
    normalized.startsWith("/") ||
    /^[a-z][a-z0-9+.-]*:/i.test(normalized) ||
    /^[a-z]:(?:\/|$)/i.test(normalized)
  )
    throw new AssetStorageError(
      "asset-source-invalid",
      "Attachment reference must be relative metadata.",
    );
  const parts = normalized.split("/").filter((part) => part !== ".");
  if (!parts.length || parts.some((part) => !part || part === ".."))
    throw new AssetStorageError(
      "asset-source-invalid",
      "Attachment reference cannot escape its source note.",
    );
  return parts.join("/");
}

export function detectMediaType(bytes: Uint8Array): string {
  if (
    bytes.length >= 8 &&
    Buffer.from(bytes.subarray(0, 8)).equals(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    )
  )
    return "image/png";
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  )
    return "image/jpeg";
  if (
    bytes.length >= 5 &&
    Buffer.from(bytes.subarray(0, 5)).toString() === "%PDF-"
  )
    return "application/pdf";
  if (
    bytes.length >= 12 &&
    Buffer.from(bytes.subarray(4, 8)).toString() === "ftyp"
  ) {
    const brand = Buffer.from(bytes.subarray(8, 12)).toString();
    if (["heic", "heix", "hevc", "hevx", "mif1", "msf1"].includes(brand))
      return "image/heic";
    return "video/mp4";
  }
  return "application/octet-stream";
}

export function checksumForBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function isSafeInlineMediaType(mediaType: string): boolean {
  return SAFE_INLINE_TYPES.has(mediaType.toLowerCase());
}

export function blobPath(checksum: string, root = requireRoot()): string {
  if (!SHA256.test(checksum))
    throw new AssetStorageError(
      "asset-checksum-mismatch",
      "Invalid SHA-256 checksum.",
    );
  return path.join(
    /* turbopackIgnore: true */ root,
    checksum.slice(0, 2),
    checksum,
  );
}

async function assertNoSymlinkAncestors(target: string) {
  const absolute = path.resolve(target);
  const parsed = path.parse(absolute);
  let current = parsed.root;
  const rest = absolute
    .slice(parsed.root.length)
    .split(path.sep)
    .filter(Boolean);
  for (const segment of rest) {
    current = path.join(current, segment);
    try {
      const entry = await lstat(current);
      if (entry.isSymbolicLink())
        throw new AssetStorageError(
          "asset-source-symlink",
          "Asset paths cannot contain symbolic links.",
        );
    } catch (error) {
      if (error instanceof AssetStorageError) throw error;
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
  }
}

async function syncFile(handle: Awaited<ReturnType<typeof open>>) {
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function syncDirectory(directory: string) {
  try {
    const handle = await open(directory, fsConstants.O_RDONLY);
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!["EINVAL", "EISDIR", "EPERM", "ENOTSUP"].includes(code ?? ""))
      throw error;
  }
}

async function ensureBlobParent(root: string, checksum: string) {
  await assertNoSymlinkAncestors(root);
  await mkdir(path.join(root, checksum.slice(0, 2)), {
    recursive: true,
    mode: 0o700,
  });
  await assertNoSymlinkAncestors(path.join(root, checksum.slice(0, 2)));
}

type Fingerprint = {
  dev: number;
  ino: number;
  nlink: number;
  size: number;
};

function fingerprint(entry: {
  dev: number;
  ino: number;
  nlink: number;
  size: number;
}): Fingerprint {
  return {
    dev: entry.dev,
    ino: entry.ino,
    nlink: entry.nlink,
    size: entry.size,
  };
}

function sameFingerprint(left: Fingerprint, right: Fingerprint) {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.nlink === right.nlink &&
    left.size === right.size
  );
}

async function openVerifiedFile(
  filePath: string,
  checksum: string | undefined,
  maxBytes: number,
) {
  await assertNoSymlinkAncestors(filePath);
  let pathEntry;
  try {
    pathEntry = await lstat(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new AssetStorageError(
        "asset-missing",
        "Managed asset bytes are missing.",
      );
    throw error;
  }
  if (pathEntry.isSymbolicLink())
    throw new AssetStorageError(
      "asset-source-symlink",
      "Managed asset paths cannot contain symbolic links.",
    );
  if (!pathEntry.isFile() || pathEntry.nlink !== 1)
    throw new AssetStorageError(
      "asset-invalid-blob",
      "Managed asset must be a private regular file.",
    );
  if (pathEntry.size > maxBytes)
    throw new AssetStorageError(
      "asset-too-large",
      "Managed asset exceeds the byte limit.",
    );
  let handle;
  try {
    handle = await open(filePath, fsConstants.O_RDONLY | noFollow);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ELOOP")
      throw new AssetStorageError(
        "asset-source-symlink",
        "Managed asset cannot be a symbolic link.",
      );
    throw error;
  }
  let opened: Fingerprint;
  try {
    opened = fingerprint(await handle.stat());
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
  const expected = fingerprint(pathEntry);
  if (!sameFingerprint(opened, expected) || opened.nlink !== 1) {
    await handle.close();
    throw new AssetStorageError(
      "asset-invalid-blob",
      "Managed asset identity could not be verified.",
    );
  }
  if (opened.size > maxBytes) {
    await handle.close();
    throw new AssetStorageError(
      "asset-too-large",
      "Managed asset exceeds the byte limit.",
    );
  }
  const chunks: Buffer[] = [];
  let total = 0;
  const digest = createHash("sha256");
  const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, maxBytes + 1));
  try {
    while (true) {
      const result = await handle.read(chunk, 0, chunk.length, null);
      if (!result.bytesRead) break;
      total += result.bytesRead;
      if (total > maxBytes)
        throw new AssetStorageError(
          "asset-too-large",
          "Managed asset exceeds the byte limit.",
        );
      const part = Buffer.from(chunk.subarray(0, result.bytesRead));
      chunks.push(part);
      digest.update(part);
    }
    const afterRead = fingerprint(await handle.stat());
    await handle.close();
    if (
      !sameFingerprint(opened, afterRead) ||
      total !== opened.size ||
      (checksum !== undefined && digest.digest("hex") !== checksum)
    )
      throw new AssetStorageError(
        "asset-checksum-mismatch",
        "Managed asset identity or checksum does not match its address.",
      );
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
  return Buffer.concat(chunks, total);
}

export type StagedAsset = {
  checksum: string;
  byteSize: number;
  path: string;
  stagingName: string | null;
  state: "staged" | "published";
};

export function stagingNameForChecksum(checksum: string) {
  if (!SHA256.test(checksum))
    throw new AssetStorageError(
      "asset-checksum-mismatch",
      "Invalid SHA-256 checksum.",
    );
  return `.asset-${checksum}-${randomUUID()}.tmp`;
}

function validateStagingName(stagingName: string, checksum: string) {
  const match = STAGING_NAME.exec(stagingName);
  if (!match || match[1] !== checksum)
    throw new AssetStorageError(
      "asset-source-invalid",
      "Invalid managed staging name.",
    );
}

export async function stageAssetBytes(
  bytes: Uint8Array,
  expectedChecksum?: string,
  requestedStagingName?: string,
): Promise<StagedAsset> {
  const root = requireRoot();
  const maxBytes = assetMaxBytes();
  if (bytes.byteLength > maxBytes)
    throw new AssetStorageError(
      "asset-too-large",
      "Asset exceeds the configured byte limit.",
    );
  const checksum = checksumForBytes(bytes);
  if (expectedChecksum !== undefined && expectedChecksum !== checksum)
    throw new AssetStorageError(
      "asset-checksum-mismatch",
      "Asset checksum does not match the supplied checksum.",
    );
  await mkdir(root, { recursive: true, mode: 0o700 });
  await assertNoSymlinkAncestors(root);
  await ensureBlobParent(root, checksum);
  const destination = blobPath(checksum, root);
  try {
    await openVerifiedFile(destination, checksum, maxBytes);
    return {
      checksum,
      byteSize: bytes.byteLength,
      path: destination,
      stagingName: null,
      state: "published",
    };
  } catch (error) {
    if (!(error instanceof AssetStorageError) || error.code !== "asset-missing")
      throw error;
  }
  const staging = path.join(root, ".staging");
  await mkdir(staging, { recursive: true, mode: 0o700 });
  await assertNoSymlinkAncestors(staging);
  const stagingName = requestedStagingName ?? stagingNameForChecksum(checksum);
  validateStagingName(stagingName, checksum);
  const canonicalStagingPath = path.join(staging, stagingName);
  try {
    await openVerifiedFile(canonicalStagingPath, checksum, maxBytes);
    return {
      checksum,
      byteSize: bytes.byteLength,
      path: destination,
      stagingName,
      state: "staged",
    };
  } catch (error) {
    if (!(error instanceof AssetStorageError) || error.code !== "asset-missing")
      throw error;
  }
  const temporary = path.join(
    staging,
    `.asset-${checksum}-${randomUUID()}.partial`,
  );
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(
      temporary,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL,
      0o600,
    );
    await handle.writeFile(bytes);
    await syncFile(handle);
    handle = undefined;
  } catch (error) {
    await handle?.close().catch(() => undefined);
    throw error;
  }
  try {
    await rename(temporary, canonicalStagingPath);
    await syncDirectory(staging);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    await openVerifiedFile(canonicalStagingPath, checksum, maxBytes);
    await rm(temporary, { force: true });
  }
  return {
    checksum,
    byteSize: bytes.byteLength,
    path: destination,
    stagingName,
    state: "staged",
  };
}

export async function publishStagedAsset(
  publication: StagedAsset,
): Promise<StagedAsset> {
  const root = requireRoot();
  const destination = blobPath(publication.checksum, root);
  if (publication.state === "published") {
    await openVerifiedFile(destination, publication.checksum, assetMaxBytes());
    return {
      ...publication,
      path: destination,
      stagingName: null,
      state: "published",
    };
  }
  if (!publication.stagingName)
    throw new AssetStorageError(
      "asset-source-invalid",
      "Staged asset has no staging name.",
    );
  validateStagingName(publication.stagingName, publication.checksum);
  await assertNoSymlinkAncestors(root);
  const stagingPath = path.join(root, ".staging", publication.stagingName);
  try {
    await openVerifiedFile(stagingPath, publication.checksum, assetMaxBytes());
  } catch (error) {
    if (!(error instanceof AssetStorageError) || error.code !== "asset-missing")
      throw error;
    await openVerifiedFile(destination, publication.checksum, assetMaxBytes());
    return {
      ...publication,
      path: destination,
      stagingName: null,
      state: "published",
    };
  }
  try {
    await rename(stagingPath, destination);
    await syncDirectory(path.dirname(destination));
    await syncDirectory(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await openVerifiedFile(destination, publication.checksum, assetMaxBytes());
  }
  await openVerifiedFile(destination, publication.checksum, assetMaxBytes());
  return {
    ...publication,
    path: destination,
    stagingName: null,
    state: "published",
  };
}

export async function publishAssetBytes(
  bytes: Uint8Array,
  expectedChecksum?: string,
) {
  const staged = await stageAssetBytes(bytes, expectedChecksum);
  return publishStagedAsset(staged);
}

async function readSourceFile(source: string) {
  const maxBytes = assetMaxBytes();
  await assertNoSymlinkAncestors(source);
  let entry;
  try {
    entry = await lstat(source);
  } catch {
    throw new AssetStorageError(
      "asset-missing",
      "Source asset bytes are missing.",
    );
  }
  if (!entry.isFile())
    throw new AssetStorageError(
      "asset-source-invalid",
      "Source asset must be a regular file.",
    );
  if (entry.nlink !== 1)
    throw new AssetStorageError(
      "asset-source-hardlink",
      "Hard-linked source assets are not accepted.",
    );
  if (entry.size > maxBytes)
    throw new AssetStorageError(
      "asset-too-large",
      "Source asset exceeds the configured byte limit.",
    );
  return openVerifiedFile(source, undefined, maxBytes).catch((error) => {
    if (
      error instanceof AssetStorageError &&
      error.code === "asset-checksum-mismatch"
    )
      throw new AssetStorageError(
        "asset-source-invalid",
        "Source asset changed while being read.",
      );
    throw error;
  });
}

export async function publishAssetFile(
  sourcePath: string,
  expectedChecksum?: string,
) {
  // M26 path imports must bind the immutable source snapshot checksum before
  // any bytes become managed; descriptor identity checks reject in-place edits.
  const bytes = await readSourceFile(path.resolve(sourcePath));
  if (expectedChecksum === undefined)
    throw new AssetStorageError(
      "asset-checksum-mismatch",
      "Path imports require the expected source checksum.",
    );
  return publishAssetBytes(bytes, expectedChecksum);
}

export async function readPublishedAsset(checksum: string) {
  const root = requireRoot();
  const filePath = blobPath(checksum, root);
  return openVerifiedFile(filePath, checksum, assetMaxBytes());
}

export async function hasPublishedAsset(checksum: string) {
  try {
    await readPublishedAsset(checksum);
    return true;
  } catch (error) {
    if (
      error instanceof AssetStorageError &&
      [
        "asset-missing",
        "asset-invalid-blob",
        "asset-checksum-mismatch",
      ].includes(error.code)
    )
      return false;
    throw error;
  }
}

export async function classifyAssetBlobs(
  referencedChecksums: Iterable<string>,
) {
  const root = assetRoot();
  if (!root)
    return {
      referenced: [],
      unreferenced: [],
      staged: [],
      unreferencedStaging: [],
    };
  await assertNoSymlinkAncestors(root);
  const referenced = new Set(referencedChecksums);
  const blobs: string[] = [];
  const staged: string[] = [];
  const unreferencedStaging: string[] = [];
  let groups;
  try {
    groups = await readdir(/* turbopackIgnore: true */ root, {
      withFileTypes: true,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return {
        referenced: [],
        unreferenced: [],
        staged: [],
        unreferencedStaging: [],
      };
    throw error;
  }
  for (const group of groups) {
    if (group.isSymbolicLink())
      throw new AssetStorageError(
        "asset-source-symlink",
        "Managed asset directories cannot be symbolic links.",
      );
    if (group.name === ".staging") {
      await assertNoSymlinkAncestors(
        path.join(/* turbopackIgnore: true */ root, group.name),
      );
      const entries = await readdir(
        path.join(/* turbopackIgnore: true */ root, group.name),
        {
          withFileTypes: true,
        },
      );
      for (const entry of entries) {
        if (entry.isSymbolicLink())
          throw new AssetStorageError(
            "asset-source-symlink",
            "Managed staging cannot contain symbolic links.",
          );
        const match = STAGING_NAME.exec(entry.name);
        if (match) {
          await openVerifiedFile(
            path.join(/* turbopackIgnore: true */ root, group.name, entry.name),
            match[1],
            assetMaxBytes(),
          );
          staged.push(match[1]);
        } else if (PARTIAL_STAGING_NAME.test(entry.name)) {
          unreferencedStaging.push(entry.name);
        }
      }
      continue;
    }
    if (!group.isDirectory() || !/^[a-f0-9]{2}$/.test(group.name)) continue;
    await assertNoSymlinkAncestors(
      path.join(/* turbopackIgnore: true */ root, group.name),
    );
    const entries = await readdir(
      path.join(/* turbopackIgnore: true */ root, group.name),
      {
        withFileTypes: true,
      },
    );
    for (const entry of entries) {
      if (entry.isSymbolicLink())
        throw new AssetStorageError(
          "asset-source-symlink",
          "Managed asset cannot be a symbolic link.",
        );
      if (!entry.isFile() || !SHA256.test(entry.name)) continue;
      await openVerifiedFile(
        path.join(/* turbopackIgnore: true */ root, group.name, entry.name),
        entry.name,
        assetMaxBytes(),
      );
      blobs.push(entry.name);
    }
  }
  blobs.sort();
  staged.sort();
  return {
    referenced: blobs.filter((checksum) => referenced.has(checksum)),
    unreferenced: blobs.filter((checksum) => !referenced.has(checksum)),
    staged,
    unreferencedStaging,
  };
}
