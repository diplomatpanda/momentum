import { createHash, randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import {
  dryRunRestore,
  restoreToDisposable,
  runSelectedRestoreCli,
} from "./m20-restore.mjs";
import {
  SELECTED_RECOVERY_FORMAT,
  readRecoveryManifestFormat,
} from "./m20-selection.mjs";
import { createDisposableDatabase } from "./m20-disposable-destination.mjs";

async function manifestHash(path) {
  if ((await stat(path)).size > 1024 * 1024)
    throw new Error("The bundle manifest exceeds the verification limit.");
  const bytes = await readFile(path);
  return {
    checksum: createHash("sha256").update(bytes).digest("hex"),
    manifest: JSON.parse(bytes.toString("utf8")),
  };
}
export async function verifyAndRecordBackup({
  sql,
  bundleDirectory,
  label,
  drill = false,
}) {
  if (!label?.trim() || label.trim().length > 200)
    throw new Error("Provide a backup label up to 200 characters.");
  const path = join(bundleDirectory, "manifest.json");
  const { checksum, manifest } = await manifestHash(path);
  const verified = await dryRunRestore(bundleDirectory);
  if (drill) {
    if (
      (await readRecoveryManifestFormat(bundleDirectory)) ===
      SELECTED_RECOVERY_FORMAT
    ) {
      await runSelectedRestoreCli([
        "--restore-disposable",
        "--bundle",
        bundleDirectory,
      ]);
    } else {
      const scratch = await createDisposableDatabase("momentum_m20_receipt");
      try {
        await restoreToDisposable({
          sandbox: scratch.restoreSandbox,
          bundleDirectory,
          disposable: true,
          assetRoot: scratch.assetRoot,
        });
      } finally {
        await scratch.close();
      }
    }
  }
  if ((await manifestHash(path)).checksum !== checksum)
    throw new Error("The bundle changed during verification.");
  const included = verified.recordCounts ?? verified.counts;
  const capturedAt =
    manifest.generatedAt ??
    manifest.exportedAt ??
    manifest.createdAt ??
    (await stat(path)).mtime;
  const [receipt] =
    await sql`INSERT INTO verified_backup_receipts(id,request_id,backup_label,checksum_sha256,captured_at,restored_at,included,verified,verifier,verified_at)
    VALUES(${randomUUID()},${randomUUID()},${label.trim()},${checksum},${new Date(capturedAt)},${drill ? new Date() : null},
    ${sql.json(included)},true,'momentum-bundle-verifier/1',now()) RETURNING id`;
  return receipt.id;
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [bundleDirectory, label, option, ...extra] = process.argv.slice(2);
  if (
    !bundleDirectory ||
    !label ||
    extra.length ||
    (option && option !== "--restore-drill") ||
    !process.env.DATABASE_URL
  ) {
    console.error(
      "Set DATABASE_URL and provide a bundle directory, label, and optional --restore-drill.",
    );
    process.exitCode = 2;
  } else {
    const sql = postgres(process.env.DATABASE_URL, { max: 1 });
    try {
      await verifyAndRecordBackup({
        sql,
        bundleDirectory,
        label,
        drill: Boolean(option),
      });
      console.log("Verified backup receipt recorded.");
    } catch {
      console.error("Verification failed. No backup receipt was recorded.");
      process.exitCode = 1;
    } finally {
      await sql.end();
    }
  }
}
