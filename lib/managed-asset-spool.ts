import { createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export function assetSpoolRoot() {
  const configured = process.env.MOMENTUM_ASSET_WRITER_SPOOL_ROOT?.trim();
  if (configured && !path.isAbsolute(configured))
    throw new Error("MOMENTUM_ASSET_WRITER_SPOOL_ROOT must be absolute.");
  return configured || path.join(os.tmpdir(), "momentum-asset-spool");
}
function secret() {
  const value = process.env.MOMENTUM_ASSET_WRITER_SECRET;
  if (!value) throw new Error("The asset writer secret is not configured.");
  return value;
}
export function spoolSignature(value: string) {
  return createHmac("sha256", secret()).update(value).digest("hex");
}
export async function enqueueAssetPublication(input: {
  uploadId: string;
  inputPath: string;
  checksumSha256: string;
  mediaType: string;
}) {
  const root = assetSpoolRoot();
  const pending = path.join(root, "pending");
  await mkdir(pending, { recursive: true, mode: 0o700 });
  const jobId = randomUUID();
  const manifest = JSON.stringify({ ...input, jobId });
  const name = `${jobId}.json`;
  await writeFile(
    path.join(pending, `${name}.partial`),
    `${manifest}\n${spoolSignature(manifest)}\n`,
    { mode: 0o600 },
  );
  await rename(path.join(pending, `${name}.partial`), path.join(pending, name));
  return { jobId, receiptPath: path.join(root, "receipts", `${jobId}.json`) };
}
export async function readSpoolReceipt(receiptPath: string) {
  const text = await readFile(receiptPath, "utf8");
  const parsed = JSON.parse(text) as { receipt?: unknown; signature?: unknown };
  if (
    typeof parsed.signature !== "string" ||
    typeof parsed.receipt === "undefined"
  )
    throw new Error("Invalid asset writer receipt.");
  const receipt = JSON.stringify(parsed.receipt);
  if (spoolSignature(receipt) !== parsed.signature)
    throw new Error("Asset writer receipt signature is invalid.");
  return parsed.receipt;
}
