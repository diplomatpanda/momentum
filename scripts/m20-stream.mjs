import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, constants } from "node:fs";
import { lstat, open, rm, statfs } from "node:fs/promises";
import { once } from "node:events";

const DEFAULT_HIGH_WATER_MARK = 64 * 1024;

function regularFile(stat, label) {
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
    throw new Error(`${label} must be an immutable regular file`);
}

/** Hash a file without retaining its bytes. */
export async function streamFileDigest(
  path,
  {
    expectedSha256,
    expectedSize,
    maxBytes,
    prefixBytes = 0,
    label = "file",
  } = {},
) {
  const handle = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  );
  const before = await handle.stat();
  try {
    regularFile(before, label);
    if (expectedSize !== undefined && before.size !== expectedSize)
      throw new Error(`${label} size does not match its declaration`);
    if (maxBytes !== undefined && before.size > maxBytes)
      throw new Error(`${label} exceeds its byte limit`);
  } catch (error) {
    await handle.close();
    throw error;
  }
  const hash = createHash("sha256");
  let size = 0;
  const prefix = Buffer.alloc(Math.max(0, prefixBytes));
  let prefixSize = 0;
  const buffer = Buffer.allocUnsafe(DEFAULT_HIGH_WATER_MARK);
  try {
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      const chunk = buffer.subarray(0, bytesRead);
      size += bytesRead;
      if (
        (maxBytes !== undefined && size > maxBytes) ||
        (expectedSize !== undefined && size > expectedSize)
      )
        throw new Error(`${label} exceeds its byte limit`);
      hash.update(chunk);
      if (prefixSize < prefix.length) {
        const copySize = Math.min(prefix.length - prefixSize, chunk.length);
        chunk.copy(prefix, prefixSize, 0, copySize);
        prefixSize += copySize;
      }
    }
    const after = await handle.stat();
    regularFile(after, label);
    if (
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs ||
      before.ctimeMs !== after.ctimeMs
    )
      throw new Error(`${label} changed while it was read`);
  } finally {
    await handle.close();
  }
  const sha256 = hash.digest("hex");
  if (expectedSize !== undefined && size !== expectedSize)
    throw new Error(`${label} size does not match its declaration`);
  if (expectedSha256 !== undefined && sha256 !== expectedSha256)
    throw new Error(`${label} checksum does not match its declaration`);
  return { size, sha256, prefix: prefix.subarray(0, prefixSize) };
}

/** Copy one file through a unique staging path while hashing both the input and output. */
export async function copyFileVerified(
  source,
  destination,
  { expectedSha256, expectedSize, maxBytes, label = "file", mode = 0o600 } = {},
) {
  const sourceHandle = await open(
    source,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  );
  const sourceBefore = await sourceHandle.stat();
  try {
    regularFile(sourceBefore, label);
    if (expectedSize !== undefined && sourceBefore.size !== expectedSize)
      throw new Error(`${label} size does not match its declaration`);
    if (maxBytes !== undefined && sourceBefore.size > maxBytes)
      throw new Error(`${label} exceeds its byte limit`);
  } catch (error) {
    await sourceHandle.close();
    throw error;
  }
  const inputHash = createHash("sha256");
  let size = 0;
  let outputHandle;
  try {
    outputHandle = await open(destination, "wx", mode);
  } catch (error) {
    await sourceHandle.close();
    throw error;
  }
  const destinationIdentity = await outputHandle.stat();
  let failed = true;
  try {
    const buffer = Buffer.allocUnsafe(DEFAULT_HIGH_WATER_MARK);
    while (true) {
      const { bytesRead } = await sourceHandle.read(
        buffer,
        0,
        buffer.length,
        null,
      );
      if (!bytesRead) break;
      const chunk = buffer.subarray(0, bytesRead);
      size += bytesRead;
      if (
        (maxBytes !== undefined && size > maxBytes) ||
        (expectedSize !== undefined && size > expectedSize)
      )
        throw new Error(`${label} exceeds its byte limit`);
      inputHash.update(chunk);
      let offset = 0;
      while (offset < chunk.length) {
        const { bytesWritten } = await outputHandle.write(
          chunk,
          offset,
          chunk.length - offset,
        );
        offset += bytesWritten;
      }
    }
    await outputHandle.sync();
    const sourceAfter = await sourceHandle.stat();
    regularFile(sourceAfter, label);
    if (
      sourceBefore.dev !== sourceAfter.dev ||
      sourceBefore.ino !== sourceAfter.ino ||
      sourceBefore.size !== sourceAfter.size ||
      sourceBefore.mtimeMs !== sourceAfter.mtimeMs ||
      sourceBefore.ctimeMs !== sourceAfter.ctimeMs
    )
      throw new Error(`${label} changed while it was copied`);
    if (expectedSize !== undefined && size !== expectedSize)
      throw new Error(`${label} size does not match its declaration`);
    const sha256 = inputHash.digest("hex");
    if (expectedSha256 !== undefined && sha256 !== expectedSha256)
      throw new Error(`${label} checksum does not match its declaration`);
    await outputHandle.close();
    const output = await streamFileDigest(destination, {
      expectedSha256: sha256,
      expectedSize: size,
      maxBytes,
      label: `${label} staged output`,
    });
    if (output.sha256 !== sha256 || output.size !== size)
      throw new Error(`${label} staged checksum does not match its input`);
    failed = false;
    return { size, sha256 };
  } finally {
    await sourceHandle.close().catch(() => {});
    await outputHandle.close().catch(() => {});
    if (failed) {
      try {
        const current = await lstat(destination);
        if (
          current.isFile() &&
          current.nlink === 1 &&
          current.dev === destinationIdentity.dev &&
          current.ino === destinationIdentity.ino
        )
          await rm(destination, { force: true });
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
    }
  }
}

/** Return free bytes available at a staging filesystem. */
export async function freeBytes(path) {
  const info = await statfs(path);
  return Number(info.bavail) * Number(info.bsize);
}

export async function assertFreeBytes(path, required, label = "staging") {
  if (!Number.isSafeInteger(required) || required < 0)
    throw new Error(`${label} byte requirement is invalid`);
  const available = await freeBytes(path);
  if (available < required)
    throw new Error(`${label} does not have enough free space`);
  return available;
}

/** Iterate LF-delimited UTF-8 text while hashing the original file bytes. */
export async function readUtf8Lines(
  path,
  { maxBytes, maxLineBytes, label = "records file", onLine } = {},
) {
  const stat = await lstat(path);
  regularFile(stat, label);
  if (maxBytes !== undefined && stat.size > maxBytes)
    throw new Error(`${label} exceeds its byte limit`);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const hash = createHash("sha256");
  let size = 0;
  let pending = "";
  let count = 0;
  const consume = async (text) => {
    pending += text;
    if (maxLineBytes !== undefined && Buffer.byteLength(pending) > maxLineBytes)
      throw new Error(`${label} line exceeds its byte limit`);
    let index;
    while ((index = pending.indexOf("\n")) !== -1) {
      const line = pending.slice(0, index);
      pending = pending.slice(index + 1);
      if (line.includes("\r"))
        throw new Error(`${label} must use LF line endings`);
      if (!line) throw new Error(`${label} must not contain blank lines`);
      count += 1;
      await onLine?.(line, count);
    }
  };
  for await (const chunk of createReadStream(path, {
    highWaterMark: DEFAULT_HIGH_WATER_MARK,
  })) {
    size += chunk.length;
    if (maxBytes !== undefined && size > maxBytes)
      throw new Error(`${label} exceeds its byte limit`);
    hash.update(chunk);
    await consume(decoder.decode(chunk, { stream: true }));
  }
  await consume(decoder.decode());
  if (pending) throw new Error(`${label} must end with LF`);
  return { size, sha256: hash.digest("hex"), count };
}

/** Write LF-delimited UTF-8 records without joining the complete file. */
export async function writeUtf8Lines(path, lines, { mode = 0o600 } = {}) {
  const hash = createHash("sha256");
  let size = 0;
  const output = createWriteStream(path, { flags: "wx", mode });
  try {
    for (const line of lines) {
      const bytes = Buffer.from(`${line}\n`, "utf8");
      size += bytes.length;
      hash.update(bytes);
      if (!output.write(bytes)) await once(output, "drain");
    }
    output.end();
    await once(output, "finish");
    return { size, sha256: hash.digest("hex") };
  } finally {
    output.destroy();
  }
}
