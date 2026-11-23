import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  lstat,
} from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import path from "node:path";

export const DEFAULT_ASSET_MAX_BYTES = 50 * 1024 * 1024;
const SHA256 = /^[a-f0-9]{64}$/;
const SOURCE_KEY = /^[^\x00-\x1f\x7f/\\]{1,200}$/;
const SAFE_INLINE_TYPES = new Set(["image/png", "image/jpeg"]);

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
  if (!Number.isSafeInteger(value) || value < 1)
    throw new AssetStorageError(
      "asset-root-invalid",
      "MOMENTUM_ASSET_MAX_BYTES must be a positive integer.",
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
  return path.join(root, checksum.slice(0, 2), checksum);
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

async function verifyBlob(
  filePath: string,
  checksum: string,
  maxBytes: number,
) {
  let entry;
  try {
    entry = await lstat(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new AssetStorageError(
        "asset-missing",
        "Managed asset bytes are missing.",
      );
    throw error;
  }
  if (entry.isSymbolicLink())
    throw new AssetStorageError(
      "asset-source-symlink",
      "Managed asset cannot be a symbolic link.",
    );
  if (!entry.isFile() || entry.nlink !== 1)
    throw new AssetStorageError(
      "asset-invalid-blob",
      "Managed asset must be a private regular file.",
    );
  if (entry.size > maxBytes)
    throw new AssetStorageError(
      "asset-too-large",
      "Managed asset exceeds the byte limit.",
    );
  const bytes = await readFile(filePath);
  if (bytes.length !== entry.size || checksumForBytes(bytes) !== checksum)
    throw new AssetStorageError(
      "asset-checksum-mismatch",
      "Managed asset checksum does not match its address.",
    );
  return bytes;
}

export async function publishAssetBytes(
  bytes: Uint8Array,
  expectedChecksum?: string,
) {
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
    await verifyBlob(destination, checksum, maxBytes);
    return { checksum, byteSize: bytes.byteLength, path: destination };
  } catch (error) {
    if (!(error instanceof AssetStorageError) || error.code !== "asset-missing")
      throw error;
  }
  const staging = path.join(root, ".staging");
  await mkdir(staging, { recursive: true, mode: 0o700 });
  await assertNoSymlinkAncestors(staging);
  const temporary = path.join(staging, `.asset-${randomUUID()}.tmp`);
  try {
    const handle = await open(
      temporary,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL,
      0o600,
    );
    await handle.writeFile(bytes);
    await syncFile(handle);
    await rename(temporary, destination);
    await syncDirectory(path.dirname(destination));
    await syncDirectory(root);
    await verifyBlob(destination, checksum, maxBytes);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
  return { checksum, byteSize: bytes.byteLength, path: destination };
}

export async function publishAssetFile(
  sourcePath: string,
  expectedChecksum?: string,
) {
  const source = path.resolve(sourcePath);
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
  if (entry.size > assetMaxBytes())
    throw new AssetStorageError(
      "asset-too-large",
      "Source asset exceeds the configured byte limit.",
    );
  const bytes = await readFile(source);
  if (bytes.length !== entry.size)
    throw new AssetStorageError(
      "asset-source-invalid",
      "Source asset changed while being read.",
    );
  return publishAssetBytes(bytes, expectedChecksum);
}

export async function readPublishedAsset(checksum: string) {
  const root = requireRoot();
  const filePath = blobPath(checksum, root);
  await assertNoSymlinkAncestors(filePath);
  return verifyBlob(filePath, checksum, assetMaxBytes());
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
  if (!root) return { referenced: [], unreferenced: [] };
  const referenced = new Set(referencedChecksums);
  const blobs: string[] = [];
  const groups = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const group of groups) {
    if (!group.isDirectory() || !/^[a-f0-9]{2}$/.test(group.name)) continue;
    const entries = await readdir(path.join(root, group.name), {
      withFileTypes: true,
    });
    for (const entry of entries)
      if (entry.isFile() && SHA256.test(entry.name)) blobs.push(entry.name);
  }
  blobs.sort();
  return {
    referenced: blobs.filter((checksum) => referenced.has(checksum)),
    unreferenced: blobs.filter((checksum) => !referenced.has(checksum)),
  };
}
