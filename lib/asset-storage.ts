import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  open,
  readdir,
  rename,
  rm,
  lstat,
  link,
} from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import path from "node:path";

export const DEFAULT_ASSET_MAX_BYTES = 50 * 1024 * 1024;
export const MAX_ASSET_MAX_BYTES = 512 * 1024 * 1024;
const SHA256 = /^[a-f0-9]{64}$/;
const SOURCE_KEY = /^[^\x00-\x1f\x7f/\\]{1,200}$/;
const SAFE_INLINE_TYPES = new Set(["image/png", "image/jpeg"]);
const STAGING_NAME = /^\.asset-([a-f0-9]{64})-([0-9a-f-]+)\.tmp$/;
const PARTIAL_STAGING_NAME = /^\.asset-([a-f0-9]{64})-([0-9a-f-]+)\.partial$/;
const PENDING_STAGING_NAME = /^\.asset-pending-([0-9a-f-]+)\.partial$/;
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
  mtimeMs: number;
  ctimeMs: number;
  birthtimeMs: number;
};

function fingerprint(entry: {
  dev: number;
  ino: number;
  nlink: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  birthtimeMs: number;
}): Fingerprint {
  return {
    dev: entry.dev,
    ino: entry.ino,
    nlink: entry.nlink,
    size: entry.size,
    mtimeMs: entry.mtimeMs,
    ctimeMs: entry.ctimeMs,
    birthtimeMs: entry.birthtimeMs,
  };
}

function sameFingerprint(left: Fingerprint, right: Fingerprint) {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.nlink === right.nlink &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs &&
    left.birthtimeMs === right.birthtimeMs
  );
}

export type VerifiedAsset = {
  handle: FileHandle;
  path: string;
  checksum: string;
  byteSize: number;
  mediaType: string;
  identity: Fingerprint;
};

async function openVerifiedAsset(
  filePath: string,
  checksum: string | undefined,
  maxBytes: number,
  expectedByteSize?: number,
  expectedMediaType?: string,
  allowSharedLink = false,
  signal?: AbortSignal,
): Promise<VerifiedAsset> {
  const throwIfAborted = () => {
    if (signal?.aborted)
      throw new DOMException("The asset request was aborted.", "AbortError");
  };
  throwIfAborted();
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
  if (!pathEntry.isFile() || (!allowSharedLink && pathEntry.nlink !== 1))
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
  if (
    !sameFingerprint(opened, expected) ||
    (!allowSharedLink && opened.nlink !== 1)
  ) {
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
  if (expectedByteSize !== undefined && opened.size !== expectedByteSize) {
    await handle.close();
    throw new AssetStorageError(
      "asset-checksum-mismatch",
      "Managed asset size does not match its descriptor.",
    );
  }
  let total = 0;
  const digest = createHash("sha256");
  const magic = Buffer.alloc(12);
  const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, Math.max(1, maxBytes)));
  try {
    let position = 0;
    while (true) {
      throwIfAborted();
      const result = await handle.read(chunk, 0, chunk.length, position);
      throwIfAborted();
      if (!result.bytesRead) break;
      position += result.bytesRead;
      total += result.bytesRead;
      if (total > maxBytes)
        throw new AssetStorageError(
          "asset-too-large",
          "Managed asset exceeds the byte limit.",
        );
      const part = chunk.subarray(0, result.bytesRead);
      digest.update(part);
      if (total <= magic.length) {
        part.copy(magic, total - result.bytesRead);
      } else if (total - result.bytesRead < magic.length) {
        part.copy(
          magic,
          total - result.bytesRead,
          0,
          magic.length - (total - result.bytesRead),
        );
      }
    }
    const afterRead = fingerprint(await handle.stat());
    const mediaType = detectMediaType(
      magic.subarray(0, Math.min(total, magic.length)),
    );
    if (
      !sameFingerprint(opened, afterRead) ||
      total !== opened.size ||
      (expectedByteSize !== undefined && total !== expectedByteSize) ||
      (checksum !== undefined && digest.digest("hex") !== checksum) ||
      (expectedMediaType !== undefined && mediaType !== expectedMediaType)
    )
      throw new AssetStorageError(
        "asset-checksum-mismatch",
        "Managed asset identity or checksum does not match its address.",
      );
    return {
      handle,
      path: filePath,
      checksum: checksum ?? digest.digest("hex"),
      byteSize: total,
      mediaType,
      identity: opened,
    };
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
}

export async function closeVerifiedAsset(asset: VerifiedAsset) {
  await asset.handle.close().catch(() => undefined);
}

async function readVerifiedAsset(asset: VerifiedAsset): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const chunk = Buffer.allocUnsafe(
    Math.min(64 * 1024, Math.max(1, asset.byteSize)),
  );
  let position = 0;
  let total = 0;
  try {
    while (position < asset.byteSize) {
      const result = await asset.handle.read(
        chunk,
        0,
        Math.min(chunk.length, asset.byteSize - position),
        position,
      );
      if (!result.bytesRead)
        throw new AssetStorageError(
          "asset-checksum-mismatch",
          "Managed asset ended before its verified size.",
        );
      position += result.bytesRead;
      total += result.bytesRead;
      chunks.push(Buffer.from(chunk.subarray(0, result.bytesRead)));
    }
    const afterRead = fingerprint(await asset.handle.stat());
    if (!sameFingerprint(asset.identity, afterRead))
      throw new AssetStorageError(
        "asset-checksum-mismatch",
        "Managed asset changed while being read.",
      );
    return Buffer.concat(chunks, total);
  } finally {
    await closeVerifiedAsset(asset);
  }
}

export async function verifyPublishedAsset(
  checksum: string,
  expectedByteSize?: number,
  expectedMediaType?: string,
) {
  const asset = await openVerifiedAsset(
    blobPath(checksum),
    checksum,
    assetMaxBytes(),
    expectedByteSize,
    expectedMediaType,
  );
  const result = { byteSize: asset.byteSize, mediaType: asset.mediaType };
  await closeVerifiedAsset(asset);
  return result;
}

export async function openPublishedAsset(
  checksum: string,
  expectedByteSize?: number,
  expectedMediaType?: string,
  signal?: AbortSignal,
) {
  return openVerifiedAsset(
    blobPath(checksum),
    checksum,
    assetMaxBytes(),
    expectedByteSize,
    expectedMediaType,
    false,
    signal,
  );
}

export function streamVerifiedAsset(
  asset: VerifiedAsset,
  signal?: AbortSignal,
): ReadableStream<Uint8Array> {
  const chunkSize = 64 * 1024;
  let position = 0;
  let closed = false;
  const abortError = () =>
    new DOMException("The asset request was aborted.", "AbortError");
  let activeController: ReadableStreamDefaultController<Uint8Array> | undefined;
  const onAbort = () => {
    void close().then(() => {
      try {
        activeController?.error(abortError());
      } catch {
        // The consumer may have cancelled or closed the stream concurrently.
      }
    });
  };
  const close = async () => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener("abort", onAbort);
    await closeVerifiedAsset(asset);
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  return new ReadableStream<Uint8Array>({
    start(controller) {
      activeController = controller;
    },
    async pull(controller) {
      if (closed) return;
      try {
        if (signal?.aborted) throw abortError();
        if (position >= asset.byteSize) {
          const afterRead = fingerprint(await asset.handle.stat());
          if (!sameFingerprint(asset.identity, afterRead))
            throw new AssetStorageError(
              "asset-checksum-mismatch",
              "Managed asset changed while being streamed.",
            );
          await close();
          controller.close();
          return;
        }
        const buffer = Buffer.allocUnsafe(
          Math.min(chunkSize, asset.byteSize - position),
        );
        const result = await asset.handle.read(
          buffer,
          0,
          buffer.length,
          position,
        );
        if (closed || signal?.aborted) {
          controller.error(abortError());
          return;
        }
        if (!result.bytesRead)
          throw new AssetStorageError(
            "asset-checksum-mismatch",
            "Managed asset ended before its verified size.",
          );
        position += result.bytesRead;
        if (position === asset.byteSize) {
          const afterRead = fingerprint(await asset.handle.stat());
          if (!sameFingerprint(asset.identity, afterRead))
            throw new AssetStorageError(
              "asset-checksum-mismatch",
              "Managed asset changed while being streamed.",
            );
          if (closed || signal?.aborted) {
            controller.error(abortError());
            return;
          }
        }
        controller.enqueue(buffer.subarray(0, result.bytesRead));
        if (position === asset.byteSize) {
          await close();
          controller.close();
        }
      } catch (error) {
        await close();
        controller.error(error);
      }
    },
    cancel: close,
  });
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

async function recoverLinkedPublication(
  stagingPath: string,
  destination: string,
  checksum: string,
  maxBytes: number,
) {
  let stagingEntry;
  let destinationEntry;
  try {
    stagingEntry = await lstat(stagingPath);
    destinationEntry = await lstat(destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  if (
    stagingEntry.isSymbolicLink() ||
    destinationEntry.isSymbolicLink() ||
    !stagingEntry.isFile() ||
    !destinationEntry.isFile() ||
    stagingEntry.nlink !== 2 ||
    destinationEntry.nlink !== 2 ||
    stagingEntry.dev !== destinationEntry.dev ||
    stagingEntry.ino !== destinationEntry.ino
  )
    return false;

  const verified = await openVerifiedAsset(
    stagingPath,
    checksum,
    maxBytes,
    undefined,
    undefined,
    true,
  );
  await closeVerifiedAsset(verified);
  try {
    await rm(stagingPath, { force: false });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await syncDirectory(path.dirname(stagingPath));
  await syncDirectory(path.dirname(destination));
  await closeVerifiedAsset(
    await openVerifiedAsset(destination, checksum, maxBytes),
  );
  return true;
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
    await closeVerifiedAsset(
      await openVerifiedAsset(destination, checksum, maxBytes),
    );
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
    await closeVerifiedAsset(
      await openVerifiedAsset(canonicalStagingPath, checksum, maxBytes),
    );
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
    if (
      !["EEXIST", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")
    )
      throw error;
    await closeVerifiedAsset(
      await openVerifiedAsset(canonicalStagingPath, checksum, maxBytes),
    );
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
    await closeVerifiedAsset(
      await openVerifiedAsset(
        destination,
        publication.checksum,
        assetMaxBytes(),
      ),
    );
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
  if (
    await recoverLinkedPublication(
      stagingPath,
      destination,
      publication.checksum,
      assetMaxBytes(),
    )
  ) {
    return {
      ...publication,
      path: destination,
      stagingName: null,
      state: "published",
    };
  }
  try {
    await closeVerifiedAsset(
      await openVerifiedAsset(
        stagingPath,
        publication.checksum,
        assetMaxBytes(),
        undefined,
        undefined,
        true,
      ),
    );
  } catch (error) {
    if (!(error instanceof AssetStorageError)) throw error;
    if (error.code !== "asset-missing" && error.code !== "asset-invalid-blob")
      throw error;
    try {
      await closeVerifiedAsset(
        await openVerifiedAsset(
          destination,
          publication.checksum,
          assetMaxBytes(),
        ),
      );
      return {
        ...publication,
        path: destination,
        stagingName: null,
        state: "published",
      };
    } catch {
      if (error.code !== "asset-missing") throw error;
      throw error;
    }
  }
  try {
    // Never let a replay overwrite an existing checksum blob. Hard-linking
    // then unlinking the stage is atomic on the same filesystem and leaves
    // the destination with one link after publication.
    try {
      await closeVerifiedAsset(
        await openVerifiedAsset(
          destination,
          publication.checksum,
          assetMaxBytes(),
        ),
      );
      await rm(stagingPath, { force: true });
      return {
        ...publication,
        path: destination,
        stagingName: null,
        state: "published",
      };
    } catch (error) {
      if (
        !(error instanceof AssetStorageError) ||
        !["asset-missing", "asset-invalid-blob"].includes(error.code)
      )
        throw error;
    }
    await link(stagingPath, destination);
    await rm(stagingPath, { force: false });
    await syncDirectory(path.dirname(destination));
    await syncDirectory(root);
  } catch (error) {
    if (
      !["EEXIST", "ENOENT"].includes(
        (error as NodeJS.ErrnoException).code ?? "",
      )
    )
      throw error;
    await closeVerifiedAsset(
      await openVerifiedAsset(
        destination,
        publication.checksum,
        assetMaxBytes(),
      ),
    );
  }
  await closeVerifiedAsset(
    await openVerifiedAsset(destination, publication.checksum, assetMaxBytes()),
  );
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

export async function stageAssetFile(
  sourcePath: string,
  expectedChecksum?: string,
): Promise<StagedAsset> {
  const maxBytes = assetMaxBytes();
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
  if (entry.size > maxBytes)
    throw new AssetStorageError(
      "asset-too-large",
      "Source asset exceeds the configured byte limit.",
    );
  if (expectedChecksum !== undefined && !SHA256.test(expectedChecksum))
    throw new AssetStorageError(
      "asset-checksum-mismatch",
      "Invalid SHA-256 checksum.",
    );

  const root = requireRoot();
  await mkdir(root, { recursive: true, mode: 0o700 });
  await assertNoSymlinkAncestors(root);
  const staging = path.join(root, ".staging");
  await mkdir(staging, { recursive: true, mode: 0o700 });
  await assertNoSymlinkAncestors(staging);
  const temporary = path.join(
    staging,
    `.asset-pending-${randomUUID()}.partial`,
  );
  let sourceHandle: FileHandle | undefined;
  let outputHandle: FileHandle | undefined;
  try {
    try {
      sourceHandle = await open(source, fsConstants.O_RDONLY | noFollow);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ELOOP")
        throw new AssetStorageError(
          "asset-source-symlink",
          "Source asset cannot be a symbolic link.",
        );
      throw error;
    }
    const opened = fingerprint(await sourceHandle.stat());
    const initial = fingerprint(entry);
    if (!sameFingerprint(opened, initial) || opened.nlink !== 1)
      throw new AssetStorageError(
        "asset-source-invalid",
        "Source asset changed while being opened.",
      );
    outputHandle = await open(
      temporary,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL,
      0o600,
    );
    const digest = createHash("sha256");
    const buffer = Buffer.allocUnsafe(
      Math.min(64 * 1024, Math.max(1, maxBytes)),
    );
    let total = 0;
    let position = 0;
    while (true) {
      const result = await sourceHandle.read(
        buffer,
        0,
        buffer.length,
        position,
      );
      if (!result.bytesRead) break;
      position += result.bytesRead;
      total += result.bytesRead;
      if (total > maxBytes)
        throw new AssetStorageError(
          "asset-too-large",
          "Source asset exceeds the configured byte limit.",
        );
      digest.update(buffer.subarray(0, result.bytesRead));
      let written = 0;
      while (written < result.bytesRead) {
        const output = await outputHandle.write(
          buffer,
          written,
          result.bytesRead - written,
        );
        written += output.bytesWritten;
      }
    }
    const afterRead = fingerprint(await sourceHandle.stat());
    if (!sameFingerprint(initial, afterRead) || total !== initial.size)
      throw new AssetStorageError(
        "asset-source-invalid",
        "Source asset changed while being read.",
      );
    const checksum = digest.digest("hex");
    if (expectedChecksum !== undefined && checksum !== expectedChecksum)
      throw new AssetStorageError(
        "asset-checksum-mismatch",
        "Asset checksum does not match the supplied checksum.",
      );
    await outputHandle.sync();
    await outputHandle.close();
    outputHandle = undefined;
    await sourceHandle.close();
    sourceHandle = undefined;
    await syncDirectory(staging);

    await ensureBlobParent(root, checksum);
    const destination = blobPath(checksum, root);
    try {
      await closeVerifiedAsset(
        await openVerifiedAsset(destination, checksum, maxBytes),
      );
      await rm(temporary, { force: true });
      return {
        checksum,
        byteSize: total,
        path: destination,
        stagingName: null,
        state: "published",
      };
    } catch (error) {
      if (
        !(error instanceof AssetStorageError) ||
        error.code !== "asset-missing"
      )
        throw error;
    }
    const stagingName = expectedChecksum
      ? stagingNameForChecksum(checksum)
      : stagingNameForChecksum(checksum);
    const canonicalStagingPath = path.join(staging, stagingName);
    try {
      await rename(temporary, canonicalStagingPath);
      await syncDirectory(staging);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      await closeVerifiedAsset(
        await openVerifiedAsset(canonicalStagingPath, checksum, maxBytes),
      );
      await rm(temporary, { force: true });
    }
    return {
      checksum,
      byteSize: total,
      path: destination,
      stagingName,
      state: "staged",
    };
  } catch (error) {
    await outputHandle?.close().catch(() => undefined);
    await sourceHandle?.close().catch(() => undefined);
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function publishAssetFile(
  sourcePath: string,
  expectedChecksum?: string,
) {
  // M26 path imports must bind the immutable source snapshot checksum before
  // any bytes become managed; descriptor identity checks reject in-place edits.
  if (expectedChecksum === undefined) {
    try {
      await assertNoSymlinkAncestors(path.resolve(sourcePath));
      const sourceEntry = await lstat(path.resolve(sourcePath));
      if (sourceEntry.size > assetMaxBytes())
        throw new AssetStorageError(
          "asset-too-large",
          "Source asset exceeds the configured byte limit.",
        );
      if (sourceEntry.nlink !== 1)
        throw new AssetStorageError(
          "asset-source-hardlink",
          "Hard-linked source assets are not accepted.",
        );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        throw new AssetStorageError(
          "asset-missing",
          "Source asset bytes are missing.",
        );
      throw error;
    }
    throw new AssetStorageError(
      "asset-checksum-mismatch",
      "Path imports require the expected source checksum.",
    );
  }
  const staged = await stageAssetFile(sourcePath, expectedChecksum);
  return publishStagedAsset(staged);
}

export async function readPublishedAsset(checksum: string) {
  const asset = await openPublishedAsset(checksum);
  return readVerifiedAsset(asset);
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
          await closeVerifiedAsset(
            await openVerifiedAsset(
              path.join(
                /* turbopackIgnore: true */ root,
                group.name,
                entry.name,
              ),
              match[1],
              assetMaxBytes(),
            ),
          );
          staged.push(match[1]);
        } else if (
          PARTIAL_STAGING_NAME.test(entry.name) ||
          PENDING_STAGING_NAME.test(entry.name)
        ) {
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
      await closeVerifiedAsset(
        await openVerifiedAsset(
          path.join(/* turbopackIgnore: true */ root, group.name, entry.name),
          entry.name,
          assetMaxBytes(),
        ),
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
