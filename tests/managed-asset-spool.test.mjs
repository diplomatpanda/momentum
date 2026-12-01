import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const { createJiti } = await import("jiti");
const jiti = createJiti(import.meta.url);
const writer = await jiti.import("../lib/managed-asset-writer.ts");
const storage = await jiti.import("../lib/asset-storage.ts");

test("web spool handoff publishes through a separate writer process", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "momentum-spool-e2e-"));
  const previous = { ...process.env };
  process.env.MOMENTUM_ASSET_ROOT = root;
  process.env.MOMENTUM_UPLOAD_STAGING_ROOT = path.join(root, "incoming");
  process.env.MOMENTUM_ASSET_WRITER_SPOOL_ROOT = path.join(root, "spool");
  process.env.MOMENTUM_ASSET_WRITER_SECRET = "synthetic-spool-secret";
  process.env.MOMENTUM_ASSET_WRITER_TIMEOUT_MS = "10000";
  const child = spawn(
    process.execPath,
    ["scripts/asset-writer-spool.mjs", "--watch"],
    {
      cwd: process.cwd(),
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  child.stderr.on("data", (chunk) => process.stderr.write(chunk));
  t.after(async () => {
    child.kill();
    for (const key of Object.keys(process.env)) {
      if (!(key in previous)) delete process.env[key];
    }
    Object.assign(process.env, previous);
    await rm(root, { recursive: true, force: true });
  });
  const uploadId = randomUUID();
  const bytes = Buffer.from("spooled exact bytes");
  await mkdir(process.env.MOMENTUM_UPLOAD_STAGING_ROOT, { recursive: true });
  await writeFile(
    path.join(process.env.MOMENTUM_UPLOAD_STAGING_ROOT, `${uploadId}.upload`),
    bytes,
  );
  const receipt = await writer.publishThroughManagedWriter({
    uploadId,
    bytes,
    checksumSha256: storage.checksumForBytes(bytes),
    mediaType: "text/plain",
  });
  assert.equal(receipt.originalByteSize, bytes.length);
  assert.deepEqual(
    await storage.readPublishedAsset(receipt.originalChecksumSha256),
    bytes,
  );
});
