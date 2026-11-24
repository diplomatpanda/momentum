import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const {
  AssetStorageError,
  classifyAssetBlobs,
  checksumForBytes,
  detectMediaType,
  isSafeInlineMediaType,
  normalizeOriginalReference,
  publishAssetBytes,
  publishAssetFile,
  publishStagedAsset,
  openPublishedAsset,
  readPublishedAsset,
  stageAssetBytes,
  stageAssetFile,
  streamVerifiedAsset,
  stagingNameForChecksum,
  verifyPublishedAsset,
} = await import("../lib/asset-storage.ts");

const fixtures = [
  ["png", Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]), "image/png"],
  ["jpeg", Uint8Array.from([255, 216, 255, 224]), "image/jpeg"],
  [
    "heic",
    Uint8Array.from([0, 0, 0, 24, 102, 116, 121, 112, 104, 101, 105, 99]),
    "image/heic",
  ],
  [
    "mp4",
    Uint8Array.from([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109]),
    "video/mp4",
  ],
  ["pdf", Uint8Array.from([37, 80, 68, 70, 45]), "application/pdf"],
];

test("M24 metadata fixtures detect supported media and preserve safe delivery policy", () => {
  for (const [, bytes, mediaType] of fixtures)
    assert.equal(detectMediaType(bytes), mediaType);
  assert.equal(isSafeInlineMediaType("image/png"), true);
  assert.equal(isSafeInlineMediaType("image/jpeg"), true);
  assert.equal(isSafeInlineMediaType("image/heic"), false);
  assert.equal(isSafeInlineMediaType("video/mp4"), false);
  assert.equal(isSafeInlineMediaType("application/pdf"), false);
});

test("M24 publishes immutable checksum blobs and classifies, but never removes, orphans", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "momentum-m24-assets-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  process.env.MOMENTUM_ASSET_ROOT = root;
  process.env.MOMENTUM_ASSET_MAX_BYTES = "64";
  const bytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const staged = await stageAssetBytes(bytes);
  assert.equal(staged.state, "staged");
  assert.deepEqual((await classifyAssetBlobs([])).staged, [staged.checksum]);
  const published = await publishStagedAsset(staged);
  assert.equal(published.checksum, checksumForBytes(bytes));
  assert.deepEqual(
    Buffer.from(await readPublishedAsset(published.checksum)),
    Buffer.from(bytes),
  );
  await publishAssetBytes(bytes, published.checksum);
  const classification = await classifyAssetBlobs([]);
  assert.deepEqual(classification.unreferenced, [published.checksum]);
  assert.deepEqual(
    Buffer.from(await readPublishedAsset(published.checksum)),
    Buffer.from(bytes),
  );
  await writeFile(published.path, Buffer.from("tampered"));
  await assert.rejects(
    () => readPublishedAsset(published.checksum),
    /checksum|identity/i,
  );
  await assert.rejects(() => classifyAssetBlobs([]), /checksum|identity/i);
});

test("M24 rejects traversal, oversized, missing, symlink and hard-linked sources", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "momentum-m24-sources-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  process.env.MOMENTUM_ASSET_ROOT = path.join(root, "assets");
  process.env.MOMENTUM_ASSET_MAX_BYTES = String(512 * 1024 * 1024 + 1);
  await assert.rejects(
    () => publishAssetBytes(Uint8Array.from([1])),
    /between/i,
  );
  process.env.MOMENTUM_ASSET_MAX_BYTES = "4";
  assert.throws(
    () => normalizeOriginalReference("../outside.png"),
    AssetStorageError,
  );
  await assert.rejects(
    () => publishAssetFile(path.join(root, "missing.bin")),
    /missing/i,
  );
  const source = path.join(root, "source.bin");
  await writeFile(source, Buffer.from([1, 2, 3, 4, 5]));
  await assert.rejects(() => publishAssetFile(source), /exceeds/i);
  process.env.MOMENTUM_ASSET_MAX_BYTES = "64";
  const alias = path.join(root, "alias.bin");
  await link(source, alias);
  await assert.rejects(() => publishAssetFile(source), /hard-linked/i);
  await rm(alias);
  const sourceChecksum = checksumForBytes(Buffer.from([1, 2, 3, 4, 5]));
  await assert.rejects(
    () => publishAssetFile(source),
    /expected source checksum/i,
  );
  await publishAssetFile(source, sourceChecksum);
  const linkRoot = path.join(root, "linked");
  try {
    await symlink(root, linkRoot, "junction");
    await assert.rejects(
      () => publishAssetFile(path.join(linkRoot, "source.bin")),
      /symbolic/i,
    );
  } catch (error) {
    if (error?.code !== "EPERM") throw error;
  }
});

test("M24 publication replays valid stages and tolerates concurrent publish", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "momentum-m24-replay-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  process.env.MOMENTUM_ASSET_ROOT = root;
  process.env.MOMENTUM_ASSET_MAX_BYTES = "64";
  const bytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 42]);
  const checksum = checksumForBytes(bytes);
  const stagingName = stagingNameForChecksum(checksum);
  const partialBytes = Uint8Array.from([1, 2, 3]);
  const partialChecksum = checksumForBytes(partialBytes);
  const partialName = `.asset-${partialChecksum}-${randomUUID()}.partial`;
  await mkdir(path.join(root, ".staging"), { recursive: true });
  await writeFile(path.join(root, ".staging", partialName), partialBytes);
  const [staged, replayed] = await Promise.all([
    stageAssetBytes(bytes, checksum, stagingName),
    stageAssetBytes(bytes, checksum, stagingName),
  ]);
  assert.equal(replayed.stagingName, stagingName);
  assert.deepEqual((await classifyAssetBlobs([])).unreferencedStaging, [
    partialName,
  ]);
  const published = await Promise.all([
    publishStagedAsset(staged),
    publishStagedAsset(replayed),
  ]);
  assert.deepEqual(
    published.map((entry) => entry.state),
    ["published", "published"],
  );
  assert.ok(published.every((entry) => entry.path === staged.path));
  const stalePathReplay = await publishStagedAsset({
    ...staged,
    path: path.join(root, "attacker-controlled-path"),
  });
  assert.equal(stalePathReplay.path, staged.path);
  assert.deepEqual(
    Buffer.from(await readPublishedAsset(checksum)),
    Buffer.from(bytes),
  );
});

test("M24 publication recovers a crash after linking the stage", async (t) => {
  const root = await mkdtemp(
    path.join(os.tmpdir(), "momentum-m24-link-recovery-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  process.env.MOMENTUM_ASSET_ROOT = root;
  process.env.MOMENTUM_ASSET_MAX_BYTES = "64";
  const bytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 7]);
  const staged = await stageAssetBytes(bytes);
  const stagePath = path.join(root, ".staging", staged.stagingName);
  await link(stagePath, staged.path);
  const replayed = await publishStagedAsset(staged);
  assert.equal(replayed.state, "published");
  assert.equal(replayed.stagingName, null);
  assert.deepEqual(
    Buffer.from(await readPublishedAsset(staged.checksum)),
    Buffer.from(bytes),
  );
  await assert.rejects(() => lstat(stagePath), {
    code: "ENOENT",
  });
});

test("M24 classifies an interrupted complete staging file without publishing a direct blob", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "momentum-m24-staging-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  process.env.MOMENTUM_ASSET_ROOT = root;
  const bytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const checksum = checksumForBytes(bytes);
  await mkdir(path.join(root, ".staging"), { recursive: true, mode: 0o700 });
  await writeFile(
    path.join(
      root,
      ".staging",
      `.asset-${checksum}-11111111-1111-4111-8111-111111111111.tmp`,
    ),
    bytes,
    { mode: 0o600 },
  );
  const classification = await classifyAssetBlobs([]);
  assert.deepEqual(classification.staged, [checksum]);
  await assert.rejects(() => readPublishedAsset(checksum), /missing/i);
});

test("M24 file-backed staging and streaming stay bounded at an exact chunk boundary", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "momentum-m24-stream-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  process.env.MOMENTUM_ASSET_ROOT = root;
  process.env.MOMENTUM_ASSET_MAX_BYTES = String(128 * 1024);
  const bytes = Buffer.alloc(64 * 1024, 0x61);
  bytes[0] = 0x25;
  bytes[1] = 0x50;
  bytes[2] = 0x44;
  bytes[3] = 0x46;
  bytes[4] = 0x2d;
  const source = path.join(root, "source.bin");
  await writeFile(source, bytes);
  const checksum = checksumForBytes(bytes);
  const staged = await stageAssetFile(source, checksum);
  assert.equal(staged.byteSize, bytes.byteLength);
  const published = await publishStagedAsset(staged);
  const asset = await openPublishedAsset(
    published.checksum,
    bytes.byteLength,
    "application/pdf",
  );
  const reader = streamVerifiedAsset(asset).getReader();
  const chunks = [];
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    chunks.push(Buffer.from(part.value));
  }
  assert.deepEqual(Buffer.concat(chunks), bytes);
});

test("M24 streaming cancellation closes the descriptor and rejects corrupt publication", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "momentum-m24-abort-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  process.env.MOMENTUM_ASSET_ROOT = root;
  process.env.MOMENTUM_ASSET_MAX_BYTES = "128";
  const bytes = Buffer.from("%PDF-" + "x".repeat(100));
  const published = await publishAssetBytes(bytes);
  const asset = await openPublishedAsset(
    published.checksum,
    bytes.byteLength,
    "application/pdf",
  );
  const stream = streamVerifiedAsset(asset);
  const reader = stream.getReader();
  const first = await reader.read();
  assert.equal(first.done, false);
  await reader.cancel("client disconnected");
  await writeFile(
    published.path,
    Buffer.from("tampered".padEnd(bytes.byteLength, "!")),
  );
  await assert.rejects(
    () =>
      openPublishedAsset(
        published.checksum,
        bytes.byteLength,
        "application/pdf",
      ),
    /checksum|identity/i,
  );
  await rm(root, { recursive: true, force: true });
});

test("M24 abort signals stop pre-header verification and active streaming", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "momentum-m24-signal-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  process.env.MOMENTUM_ASSET_ROOT = root;
  process.env.MOMENTUM_ASSET_MAX_BYTES = String(128 * 1024);
  const bytes = Buffer.from("%PDF-" + "z".repeat(100 * 1024));
  const published = await publishAssetBytes(bytes);
  const before = new AbortController();
  before.abort();
  await assert.rejects(
    () =>
      openPublishedAsset(
        published.checksum,
        bytes.byteLength,
        "application/pdf",
        before.signal,
      ),
    /abort/i,
  );
  const during = new AbortController();
  const asset = await openPublishedAsset(
    published.checksum,
    bytes.byteLength,
    "application/pdf",
  );
  const reader = streamVerifiedAsset(asset, during.signal).getReader();
  assert.equal((await reader.read()).done, false);
  during.abort();
  await assert.rejects(() => reader.read(), /abort/i);
});

test("M24 verifies an asset at each exact MiB limit and rejects the next byte", async (t) => {
  const root = await mkdtemp(
    path.join(os.tmpdir(), "momentum-m24-thresholds-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  process.env.MOMENTUM_ASSET_ROOT = root;
  const block = Buffer.alloc(64 * 1024);
  for (const capMiB of [50, 128, 512]) {
    const size = capMiB * 1024 * 1024;
    process.env.MOMENTUM_ASSET_MAX_BYTES = String(size);
    const hash = createHash("sha256");
    for (let offset = 0; offset < size; offset += block.length)
      hash.update(block);
    const checksum = hash.digest("hex");
    const directory = path.join(root, checksum.slice(0, 2));
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const filename = path.join(directory, checksum);
    const fixture = await open(filename, "wx", 0o600);
    try {
      await fixture.truncate(size);
      const metadata = await verifyPublishedAsset(checksum, size);
      assert.equal(metadata.byteSize, size);
      await fixture.truncate(size + 1);
      await assert.rejects(
        () => verifyPublishedAsset(checksum, size + 1),
        (error) =>
          error instanceof AssetStorageError &&
          error.code === "asset-too-large",
      );
    } finally {
      await fixture.close();
      await rm(filename);
    }
  }
});
