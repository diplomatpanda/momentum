import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const { createJiti } = await import("jiti");
const jiti = createJiti(import.meta.url);
const {
  ImageStorageError,
  managedRepresentationPath,
  publishManagedImage,
  readManagedImage,
  verifyManagedImage,
} = await jiti.import("../lib/image-storage.ts");
const { checksumForBytes } = await jiti.import("../lib/asset-storage.ts");

async function withRoot(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "momentum-m28-images-"));
  const previousRoot = process.env.MOMENTUM_ASSET_ROOT;
  const previousMax = process.env.MOMENTUM_ASSET_MAX_BYTES;
  process.env.MOMENTUM_ASSET_ROOT = root;
  process.env.MOMENTUM_ASSET_MAX_BYTES = String(1024 * 1024);
  t.after(async () => {
    if (previousRoot === undefined) delete process.env.MOMENTUM_ASSET_ROOT;
    else process.env.MOMENTUM_ASSET_ROOT = previousRoot;
    if (previousMax === undefined) delete process.env.MOMENTUM_ASSET_MAX_BYTES;
    else process.env.MOMENTUM_ASSET_MAX_BYTES = previousMax;
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

test("managed image publisher keeps original identity and uses gzip only when smaller", async (t) => {
  const root = await withRoot(t);
  const original = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    Buffer.alloc(4096, 0x41),
  ]);
  const checksum = checksumForBytes(original);
  const published = await publishManagedImage(original, {
    originalChecksumSha256: checksum,
    originalMediaType: "image/png",
  });
  assert.equal(published.originalChecksumSha256, checksum);
  assert.equal(published.originalByteSize, original.byteLength);
  assert.equal(published.storageFormat, "gzip");
  assert.ok(published.storedByteSize < published.originalByteSize);
  assert.equal(
    published.path,
    managedRepresentationPath(checksum, "gzip", root),
  );
  assert.deepEqual(await readManagedImage(published), original);
  assert.deepEqual(await verifyManagedImage(published), {
    checksumSha256: checksum,
    byteSize: original.byteLength,
    mediaType: "image/png",
  });
});

test("managed image publisher preserves raw representation when compression is not smaller", async (t) => {
  const root = await withRoot(t);
  const original = randomBytes(8192);
  const checksum = checksumForBytes(original);
  const published = await publishManagedImage(original, {
    originalChecksumSha256: checksum,
    originalMediaType: "application/octet-stream",
  });
  assert.equal(published.storageFormat, "raw");
  assert.equal(published.storedChecksumSha256, checksum);
  assert.deepEqual(await readManagedImage(published), original);
  assert.match(
    published.path,
    new RegExp(`${checksum.slice(0, 2)}[\\\\/]${checksum}$`),
  );
});

test("publisher rejects a mismatched original hash before writing", async (t) => {
  await withRoot(t);
  await assert.rejects(
    () =>
      publishManagedImage(Buffer.from("bytes"), {
        originalChecksumSha256: "0".repeat(64),
        originalMediaType: "text/plain",
      }),
    (error) =>
      error instanceof ImageStorageError &&
      error.code === "image-storage-corrupt",
  );
});
