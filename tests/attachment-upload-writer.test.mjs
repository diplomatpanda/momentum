import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const { createJiti } = await import("jiti");
const jiti = createJiti(import.meta.url);
const writer = await jiti.import("../lib/managed-asset-writer.ts");
const storage = await jiti.import("../lib/asset-storage.ts");

test("upload writer resumes at a bounded offset and makes duplicate chunks idempotent", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "momentum-upload-writer-"));
  const previous = process.env.MOMENTUM_UPLOAD_STAGING_ROOT;
  const previousAssetRoot = process.env.MOMENTUM_ASSET_ROOT;
  process.env.MOMENTUM_UPLOAD_STAGING_ROOT = root;
  process.env.MOMENTUM_ASSET_ROOT = root;
  t.after(async () => {
    if (previous === undefined) delete process.env.MOMENTUM_UPLOAD_STAGING_ROOT;
    else process.env.MOMENTUM_UPLOAD_STAGING_ROOT = previous;
    if (previousAssetRoot === undefined) delete process.env.MOMENTUM_ASSET_ROOT;
    else process.env.MOMENTUM_ASSET_ROOT = previousAssetRoot;
    await rm(root, { recursive: true, force: true });
  });
  const uploadId = randomUUID();
  const first = Buffer.from("hello ");
  const second = Buffer.from("world");
  assert.equal(
    await writer.appendUploadChunk(uploadId, first, 0),
    first.length,
  );
  assert.equal(
    await writer.appendUploadChunk(uploadId, first, 0),
    first.length,
  );
  assert.equal(
    await writer.appendUploadChunk(uploadId, second, first.length),
    11,
  );
  const bytes = await writer.readUploadBytes(uploadId, 11);
  assert.equal(bytes.toString(), "hello world");
  const published = await writer.publishThroughManagedWriter({
    uploadId,
    bytes,
    checksumSha256: storage.checksumForBytes(bytes),
    mediaType: "text/plain",
  });
  assert.equal(published.originalByteSize, 11);
  assert.deepEqual(
    await storage.readPublishedAsset(published.originalChecksumSha256),
    bytes,
  );
});
