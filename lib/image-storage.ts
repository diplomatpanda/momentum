import { randomUUID } from "node:crypto";
import { execFile as execFileCallback } from "node:child_process";
import { gzipSync, gunzipSync } from "node:zlib";
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  rm,
  stat,
  lstat,
  link,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import {
  assetMaxBytes,
  assetRoot,
  checksumForBytes,
  detectMediaType,
  publishAssetBytes,
  readPublishedAsset,
} from "./asset-storage";

const execFile = promisify(execFileCallback);
const SHA256 = /^[a-f0-9]{64}$/;
const FORMAT_EXTENSIONS = { raw: "", jxl: ".jxl", gzip: ".gz" } as const;
const MAX_DECODE_LIMIT = 512 * 1024 * 1024;

export type ImageStorageFormat = keyof typeof FORMAT_EXTENSIONS;

export type ManagedImageRepresentation = {
  originalChecksumSha256: string;
  originalByteSize: number;
  originalMediaType: string;
  storageFormat: ImageStorageFormat;
  storedChecksumSha256: string;
  storedByteSize: number;
  path: string;
};

export type ImageStorageErrorCode =
  | "image-storage-root-missing"
  | "image-storage-invalid"
  | "image-storage-missing"
  | "image-storage-corrupt"
  | "image-storage-tool-unavailable"
  | "image-storage-too-large";

export class ImageStorageError extends Error {
  readonly code: ImageStorageErrorCode;

  constructor(code: ImageStorageErrorCode, message: string) {
    super(message);
    this.name = "ImageStorageError";
    this.code = code;
  }
}

function requireImageRoot() {
  const root = assetRoot();
  if (!root)
    throw new ImageStorageError(
      "image-storage-root-missing",
      "Private image storage is not configured.",
    );
  return root;
}

function decodeLimit() {
  const configured = process.env.MOMENTUM_IMAGE_DECODE_MAX_BYTES?.trim();
  if (!configured) return Math.min(assetMaxBytes(), MAX_DECODE_LIMIT);
  const value = Number(configured);
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_DECODE_LIMIT)
    throw new ImageStorageError(
      "image-storage-invalid",
      `MOMENTUM_IMAGE_DECODE_MAX_BYTES must be between 1 and ${MAX_DECODE_LIMIT}.`,
    );
  return Math.min(value, assetMaxBytes());
}

function validateOriginal(input: {
  originalChecksumSha256: string;
  originalByteSize: number;
  originalMediaType: string;
}) {
  if (!SHA256.test(input.originalChecksumSha256))
    throw new ImageStorageError(
      "image-storage-invalid",
      "The original image checksum must be a lowercase SHA-256.",
    );
  if (
    !Number.isSafeInteger(input.originalByteSize) ||
    input.originalByteSize < 0 ||
    input.originalByteSize > assetMaxBytes()
  )
    throw new ImageStorageError(
      "image-storage-too-large",
      "The original image exceeds the configured asset limit.",
    );
  if (!input.originalMediaType || input.originalMediaType.includes("\0"))
    throw new ImageStorageError(
      "image-storage-invalid",
      "The original image media type is invalid.",
    );
}

function representationDirectory(root: string, checksum: string) {
  return path.join(root, ".representations", checksum.slice(0, 2));
}

async function assertNoSymlinkAncestors(target: string) {
  const absolute = path.resolve(target);
  const parsed = path.parse(absolute);
  let current = parsed.root;
  for (const segment of absolute
    .slice(parsed.root.length)
    .split(path.sep)
    .filter(Boolean)) {
    current = path.join(current, segment);
    try {
      if ((await lstat(current)).isSymbolicLink())
        throw new ImageStorageError(
          "image-storage-invalid",
          "Managed image paths cannot contain symbolic links.",
        );
    } catch (error) {
      if (error instanceof ImageStorageError) throw error;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

export function managedRepresentationPath(
  checksum: string,
  format: ImageStorageFormat,
  root = requireImageRoot(),
) {
  if (!SHA256.test(checksum))
    throw new ImageStorageError(
      "image-storage-invalid",
      "Invalid image checksum.",
    );
  if (format === "raw") return path.join(root, checksum.slice(0, 2), checksum);
  return path.join(
    representationDirectory(root, checksum),
    `${checksum}${FORMAT_EXTENSIONS[format]}`,
  );
}

async function writeManagedBytes(
  bytes: Uint8Array,
  checksum: string,
  format: Exclude<ImageStorageFormat, "raw">,
) {
  const root = requireImageRoot();
  const destination = managedRepresentationPath(checksum, format, root);
  const directory = representationDirectory(root, checksum);
  const staging = path.join(root, ".staging");
  await assertNoSymlinkAncestors(root);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await mkdir(staging, { recursive: true, mode: 0o700 });
  await assertNoSymlinkAncestors(directory);
  await assertNoSymlinkAncestors(staging);
  const temporary = path.join(
    staging,
    `.image-${checksum}-${randomUUID()}${FORMAT_EXTENSIONS[format]}.partial`,
  );
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await link(temporary, destination);
    await rm(temporary, { force: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      await rm(temporary, { force: true });
      throw error;
    }
    const existing = await readRepresentationFile(destination);
    if (checksumForBytes(existing) !== checksumForBytes(bytes)) {
      await rm(temporary, { force: true });
      throw new ImageStorageError(
        "image-storage-corrupt",
        "A different representation already occupies the managed path.",
      );
    }
    await rm(temporary, { force: true });
  }
  const stored = await readRepresentationFile(destination, bytes.byteLength);
  return {
    path: destination,
    storedChecksumSha256: checksumForBytes(stored),
    storedByteSize: stored.byteLength,
  };
}

async function runJxl(command: string, args: string[]) {
  try {
    await execFile(command, args, {
      maxBuffer: 16 * 1024,
      timeout: Number(process.env.MOMENTUM_IMAGE_TOOL_TIMEOUT_MS ?? 30_000),
      windowsHide: true,
    });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT")
      throw new ImageStorageError(
        "image-storage-tool-unavailable",
        `${command} (libjxl) is not installed.`,
      );
    throw new ImageStorageError(
      "image-storage-corrupt",
      `libjxl command failed: ${command}.`,
    );
  }
}

async function tryLosslessJxl(bytes: Uint8Array, checksum: string) {
  if (detectMediaType(bytes) !== "image/jpeg") return null;
  const root = requireImageRoot();
  const staging = path.join(root, ".staging", `jxl-${randomUUID()}`);
  await mkdir(staging, { recursive: true, mode: 0o700 });
  const input = path.join(staging, "source.jpg");
  const output = path.join(staging, "source.jxl");
  const decoded = path.join(staging, "decoded.jpg");
  try {
    await writeFile(input, bytes, { flag: "wx", mode: 0o600 });
    const cjxl = process.env.MOMENTUM_CJXL_PATH?.trim() || "cjxl";
    const djxl = process.env.MOMENTUM_DJXL_PATH?.trim() || "djxl";
    // --lossless_jpeg asks libjxl to retain the JPEG coefficient stream. The
    // decode/hash check below is mandatory: a visually lossless transcode is
    // never acceptable for an original-byte-addressed asset.
    await runJxl(cjxl, [input, output, "--lossless_jpeg=1", "--quiet"]);
    const encoded = await readFile(output);
    if (encoded.byteLength >= bytes.byteLength) return null;
    await runJxl(djxl, [output, decoded, "--quiet"]);
    const reconstructed = await readFile(decoded);
    if (
      reconstructed.byteLength !== bytes.byteLength ||
      checksumForBytes(reconstructed) !== checksum
    )
      return null;
    return encoded;
  } catch (error) {
    if (
      error instanceof ImageStorageError &&
      error.code === "image-storage-tool-unavailable"
    )
      return null;
    return null;
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Publish an image representation without changing the original identity.
 * JXL is used only after a byte-for-byte reconstruction check; gzip is a
 * deterministic fallback and is retained only when it is smaller.
 */
export async function publishManagedImage(
  input: Uint8Array,
  metadata?: {
    originalChecksumSha256?: string;
    originalMediaType?: string;
  },
): Promise<ManagedImageRepresentation> {
  const originalChecksumSha256 =
    metadata?.originalChecksumSha256 ?? checksumForBytes(input);
  const originalMediaType =
    metadata?.originalMediaType ?? detectMediaType(input);
  const originalByteSize = input.byteLength;
  validateOriginal({
    originalChecksumSha256,
    originalByteSize,
    originalMediaType,
  });
  if (checksumForBytes(input) !== originalChecksumSha256)
    throw new ImageStorageError(
      "image-storage-corrupt",
      "The supplied bytes do not match the original checksum.",
    );

  const jxl = await tryLosslessJxl(input, originalChecksumSha256);
  if (jxl) {
    const stored = await writeManagedBytes(jxl, originalChecksumSha256, "jxl");
    return {
      originalChecksumSha256,
      originalByteSize,
      originalMediaType,
      storageFormat: "jxl",
      ...stored,
    };
  }

  const gzipped = gzipSync(input, { level: 9 });
  if (gzipped.byteLength < input.byteLength) {
    const stored = await writeManagedBytes(
      gzipped,
      originalChecksumSha256,
      "gzip",
    );
    return {
      originalChecksumSha256,
      originalByteSize,
      originalMediaType,
      storageFormat: "gzip",
      ...stored,
    };
  }

  const raw = await publishAssetBytes(input, originalChecksumSha256);
  return {
    originalChecksumSha256,
    originalByteSize,
    originalMediaType,
    storageFormat: "raw",
    storedChecksumSha256: raw.checksum,
    storedByteSize: raw.byteSize,
    path: raw.path,
  };
}

/** Compute a representation choice without publishing it. JXL tooling may
 * use bounded private staging, but this function never changes the managed
 * representation namespace. */
export async function estimateManagedImage(
  input: Uint8Array,
  metadata?: {
    originalChecksumSha256?: string;
    originalMediaType?: string;
  },
) {
  const originalChecksumSha256 =
    metadata?.originalChecksumSha256 ?? checksumForBytes(input);
  const originalMediaType =
    metadata?.originalMediaType ?? detectMediaType(input);
  validateOriginal({
    originalChecksumSha256,
    originalByteSize: input.byteLength,
    originalMediaType,
  });
  if (checksumForBytes(input) !== originalChecksumSha256)
    throw new ImageStorageError(
      "image-storage-corrupt",
      "The supplied bytes do not match the original checksum.",
    );
  const jxl = await tryLosslessJxl(input, originalChecksumSha256);
  const gzipped = gzipSync(input, { level: 9 });
  const choice =
    jxl && jxl.byteLength < gzipped.byteLength
      ? { storageFormat: "jxl" as const, storedByteSize: jxl.byteLength }
      : gzipped.byteLength < input.byteLength
        ? { storageFormat: "gzip" as const, storedByteSize: gzipped.byteLength }
        : { storageFormat: "raw" as const, storedByteSize: input.byteLength };
  return {
    originalChecksumSha256,
    originalByteSize: input.byteLength,
    originalMediaType,
    ...choice,
    savings: input.byteLength - choice.storedByteSize,
  };
}

async function readRepresentationFile(filePath: string, expectedSize?: number) {
  let entry;
  try {
    entry = await stat(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new ImageStorageError(
        "image-storage-missing",
        "The managed image representation is missing.",
      );
    throw error;
  }
  const limit = assetMaxBytes();
  const descriptor = await lstat(filePath);
  if (
    !entry.isFile() ||
    descriptor.isSymbolicLink() ||
    descriptor.nlink !== 1 ||
    entry.size > limit
  )
    throw new ImageStorageError(
      "image-storage-too-large",
      "The managed image representation exceeds the byte limit.",
    );
  if (expectedSize !== undefined && entry.size !== expectedSize)
    throw new ImageStorageError(
      "image-storage-corrupt",
      "The managed image representation size changed.",
    );
  return readFile(filePath);
}

async function decodeJxl(filePath: string) {
  // Readers have a read-only managed volume. Codec scratch files belong in a
  // private OS temporary directory and never mutate the representation store.
  const staging = await mkdtemp(path.join(tmpdir(), "momentum-image-decode-"));
  const output = path.join(staging, "decoded.jpg");
  try {
    await runJxl(process.env.MOMENTUM_DJXL_PATH?.trim() || "djxl", [
      filePath,
      output,
      "--quiet",
    ]);
    const result = await readRepresentationFile(output);
    if (result.byteLength > decodeLimit())
      throw new ImageStorageError(
        "image-storage-too-large",
        "Decoded image exceeds the bounded decode window.",
      );
    return result;
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function readManagedImage(
  representation: Omit<ManagedImageRepresentation, "path"> & { path?: string },
) {
  validateOriginal(representation);
  const pathName =
    representation.path ??
    managedRepresentationPath(
      representation.originalChecksumSha256,
      representation.storageFormat,
    );
  const stored =
    representation.storageFormat === "raw"
      ? await readPublishedAsset(representation.originalChecksumSha256)
      : await readRepresentationFile(pathName, representation.storedByteSize);
  if (
    checksumForBytes(stored) !== representation.storedChecksumSha256 ||
    stored.byteLength !== representation.storedByteSize
  )
    throw new ImageStorageError(
      "image-storage-corrupt",
      "The stored image representation checksum changed.",
    );
  let original: Buffer;
  if (representation.storageFormat === "jxl")
    original = await decodeJxl(pathName);
  else if (representation.storageFormat === "gzip") {
    original = gunzipSync(stored);
    if (original.byteLength > decodeLimit())
      throw new ImageStorageError(
        "image-storage-too-large",
        "Decoded image exceeds the bounded decode window.",
      );
  } else original = Buffer.from(stored);
  if (
    original.byteLength !== representation.originalByteSize ||
    checksumForBytes(original) !== representation.originalChecksumSha256 ||
    detectMediaType(original) !== representation.originalMediaType
  )
    throw new ImageStorageError(
      "image-storage-corrupt",
      "The image did not reconstruct to its original identity.",
    );
  return original;
}

export async function verifyManagedImage(
  representation: Omit<ManagedImageRepresentation, "path"> & { path?: string },
) {
  const bytes = await readManagedImage(representation);
  return {
    checksumSha256: checksumForBytes(bytes),
    byteSize: bytes.byteLength,
    mediaType: detectMediaType(bytes),
  };
}
