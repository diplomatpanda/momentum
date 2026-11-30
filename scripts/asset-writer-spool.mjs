import {
  readdir,
  readFile,
  rename,
  rm,
  mkdir,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHmac } from "node:crypto";

const { publishManagedImage } =
  await import("../worker-dist/lib/image-storage.js");
const configuredRoot = process.env.MOMENTUM_ASSET_WRITER_SPOOL_ROOT?.trim();
if (configuredRoot && !path.isAbsolute(configuredRoot))
  throw new Error("MOMENTUM_ASSET_WRITER_SPOOL_ROOT must be absolute.");
const root = configuredRoot || path.join(os.tmpdir(), "momentum-asset-spool");
const spoolSignature = (value) => {
  if (!process.env.MOMENTUM_ASSET_WRITER_SECRET)
    throw new Error("The asset writer secret is not configured.");
  return createHmac("sha256", process.env.MOMENTUM_ASSET_WRITER_SECRET)
    .update(value)
    .digest("hex");
};
const pending = path.join(root, "pending");
const receipts = path.join(root, "receipts");

async function once() {
  await mkdir(receipts, { recursive: true, mode: 0o700 });
  let names = [];
  try {
    names = (await readdir(pending))
      .filter((name) => name.endsWith(".json"))
      .sort();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  for (const name of names) {
    const jobPath = path.join(pending, name);
    const lines = (await readFile(jobPath, "utf8")).trim().split("\n");
    const manifest = JSON.parse(lines[0]);
    if (spoolSignature(lines[0]) !== lines[1])
      throw new Error(`Invalid spool signature: ${name}`);
    const bytes = await readFile(manifest.inputPath);
    const receipt = await publishManagedImage(bytes, {
      originalChecksumSha256: manifest.checksumSha256,
      originalMediaType: manifest.mediaType,
    });
    const body = JSON.stringify({
      receipt,
      signature: spoolSignature(JSON.stringify(receipt)),
    });
    const target = path.join(receipts, `${manifest.jobId}.json`);
    await writeFile(`${target}.partial`, `${body}\n`, { mode: 0o600 });
    await rename(`${target}.partial`, target);
    await rm(jobPath, { force: true });
  }
}

if (process.argv.includes("--watch")) {
  while (true) {
    await once();
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
} else {
  await once();
}
