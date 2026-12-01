import { execFile } from "node:child_process";
import { mkdir, open, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  assetMaxBytes,
  checksumForBytes,
  detectMediaType,
} from "./asset-storage";
import {
  type ManagedImageRepresentation,
  publishManagedImage,
} from "./image-storage";
import {
  enqueueAssetPublication,
  readSpoolReceipt,
} from "./managed-asset-spool";

const exec = promisify(execFile);
const MAX_CHUNK_BYTES = 1024 * 1024;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function stagingRoot() {
  const configured = process.env.MOMENTUM_UPLOAD_STAGING_ROOT?.trim();
  if (configured && !path.isAbsolute(configured))
    throw new Error("MOMENTUM_UPLOAD_STAGING_ROOT must be absolute.");
  return configured || path.join(os.tmpdir(), "momentum-uploads");
}

export function uploadStagingPath(uploadId: string) {
  if (!UUID.test(uploadId)) throw new Error("Invalid upload session ID.");
  return path.join(stagingRoot(), `${uploadId}.upload`);
}

async function ensureRoot() {
  const root = stagingRoot();
  await mkdir(root, { recursive: true, mode: 0o700 });
  return root;
}

export async function appendUploadChunk(
  uploadId: string,
  bytes: Uint8Array,
  expectedOffset: number,
) {
  if (bytes.byteLength < 1 || bytes.byteLength > MAX_CHUNK_BYTES)
    throw new Error("Upload chunks must be between 1 byte and 1 MiB.");
  if (!Number.isSafeInteger(expectedOffset) || expectedOffset < 0)
    throw new Error("Invalid upload offset.");
  await ensureRoot();
  const destination = uploadStagingPath(uploadId);
  let current = 0;
  try {
    current = (await stat(destination)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (current !== expectedOffset)
    if (current > expectedOffset) {
      const existing = await readFile(destination);
      const prior = existing.subarray(
        expectedOffset,
        expectedOffset + bytes.byteLength,
      );
      if (
        prior.length === bytes.byteLength &&
        checksumForBytes(prior) === checksumForBytes(bytes)
      )
        return current;
      throw new Error(`Upload offset conflict; expected ${current}.`);
    } else throw new Error(`Upload offset conflict; expected ${current}.`);
  const handle = await open(destination, "a", 0o600);
  try {
    await handle.write(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  return current + bytes.byteLength;
}

export async function readUploadBytes(uploadId: string, expectedSize: number) {
  if (
    !Number.isSafeInteger(expectedSize) ||
    expectedSize < 0 ||
    expectedSize > assetMaxBytes()
  )
    throw new Error("Upload size exceeds the configured limit.");
  const bytes = await readFile(uploadStagingPath(uploadId));
  if (bytes.byteLength !== expectedSize)
    throw new Error("Upload is incomplete.");
  return bytes;
}

export async function replaceUploadBytes(uploadId: string, bytes: Uint8Array) {
  if (bytes.byteLength > assetMaxBytes())
    throw new Error("Upload exceeds the configured limit.");
  await ensureRoot();
  await writeFile(uploadStagingPath(uploadId), bytes, { mode: 0o600 });
}

export async function publishThroughManagedWriter(input: {
  uploadId: string;
  bytes: Uint8Array;
  checksumSha256: string;
  mediaType: string;
}) {
  if (checksumForBytes(input.bytes) !== input.checksumSha256)
    throw new Error("Upload checksum does not match the declared checksum.");
  await replaceUploadBytes(input.uploadId, input.bytes);
  if (process.env.MOMENTUM_ASSET_WRITER_SPOOL_ROOT?.trim()) {
    const job = await enqueueAssetPublication({
      ...input,
      inputPath: uploadStagingPath(input.uploadId),
    });
    const deadline =
      Date.now() +
      Number(process.env.MOMENTUM_ASSET_WRITER_TIMEOUT_MS ?? 120_000);
    while (Date.now() < deadline) {
      try {
        const receipt = await readSpoolReceipt(job.receiptPath);
        return receipt as ManagedImageRepresentation;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    throw new Error("The managed asset writer did not acknowledge the upload.");
  }
  const command = process.env.MOMENTUM_ASSET_WRITER_COMMAND?.trim();
  if (!command) {
    if (process.env.MOMENTUM_ASSET_ROOT_READ_ONLY === "1")
      throw new Error("The managed asset writer is unavailable.");
    return publishManagedImage(input.bytes, {
      originalChecksumSha256: input.checksumSha256,
      originalMediaType: input.mediaType || detectMediaType(input.bytes),
    });
  }
  const result = await exec(
    command,
    [
      "--input",
      uploadStagingPath(input.uploadId),
      "--checksum",
      input.checksumSha256,
      "--media-type",
      input.mediaType,
    ],
    {
      timeout: Number(process.env.MOMENTUM_ASSET_WRITER_TIMEOUT_MS ?? 120_000),
      windowsHide: true,
      maxBuffer: 64 * 1024,
    },
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout.trim());
  } catch {
    throw new Error("The managed asset writer returned invalid JSON.");
  }
  if (!parsed || typeof parsed !== "object")
    throw new Error("The managed asset writer returned no receipt.");
  const row = parsed as Partial<ManagedImageRepresentation>;
  if (
    row.originalChecksumSha256 !== input.checksumSha256 ||
    row.originalByteSize !== input.bytes.byteLength ||
    typeof row.originalMediaType !== "string" ||
    !["raw", "jxl", "gzip"].includes(row.storageFormat ?? "") ||
    typeof row.storedChecksumSha256 !== "string" ||
    !Number.isSafeInteger(row.storedByteSize) ||
    typeof row.path !== "string"
  )
    throw new Error("The managed asset writer returned an invalid receipt.");
  return row as ManagedImageRepresentation;
}

export { MAX_CHUNK_BYTES };
