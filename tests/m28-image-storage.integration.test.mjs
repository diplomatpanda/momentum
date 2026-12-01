import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createDisposableDatabase } from "./disposable-database.mjs";
import {
  canonicalJson,
  createSyntheticMediaFixture,
  makeRecords,
  manifestFor,
  sha256,
  validateBundle,
} from "../scripts/m20-export.mjs";
import { verifyAndRecordBackup } from "../scripts/record-verified-backup.mjs";
import { args, main } from "../scripts/image-storage-maintenance.mjs";

const PNG = join(
  process.cwd(),
  "tests",
  "fixtures",
  "vault-inventory",
  "attachments",
  "tiny.png",
);
const JPEG = Buffer.concat([
  Buffer.from(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAH/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAEFAqf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/AX//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAECAQE/AX//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAY/Aqf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwD/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/EH//2gAMAwEAAgADAAAAEP/EABQRAQAAAAAAAAAAAAAAAAAAABD/2gAIAQMBAT8QH//EABQRAQAAAAAAAAAAAAAAAAAAABD/2gAIAQIBAT8QH//EABQQAQAAAAAAAAAAAAAAAAAAABD/2gAIAQEAAT8QH//Z",
    "base64",
  ),
  randomBytes(2 * 1024 * 1024),
]);

function attachmentWithBytes(attachment, bytes, mediaType) {
  const checksum = sha256(bytes);
  return {
    ...attachment,
    path: `attachments/${checksum}`,
    sha256: checksum,
    size: bytes.length,
    mediaType,
    detectedMediaType: mediaType,
    checksumSha256: checksum,
    byteSize: bytes.length,
    bytes,
  };
}

async function makeBackup(bundle, png, jpeg) {
  const fixture = createSyntheticMediaFixture();
  fixture.attachments = [
    attachmentWithBytes(fixture.attachments[0], png, "image/png"),
    attachmentWithBytes(fixture.attachments[1], jpeg, "image/jpeg"),
  ];
  const rows = makeRecords(fixture);
  const recordsBytes = Buffer.from(
    `${rows.map((row) => canonicalJson(row)).join("\n")}\n`,
    "utf8",
  );
  await mkdir(join(bundle, "attachments"), { recursive: true });
  await writeFile(join(bundle, "records.jsonl"), recordsBytes, { flag: "wx" });
  for (const attachment of fixture.attachments)
    await writeFile(join(bundle, attachment.path), attachment.bytes, {
      flag: "wx",
    });
  await writeFile(
    join(bundle, "manifest.json"),
    `${JSON.stringify(manifestFor(fixture, rows, sha256(recordsBytes)), null, 2)}\n`,
    { flag: "wx" },
  );
  return validateBundle(bundle);
}

test(
  "M28 real PNG/JPEG candidates backfill idempotently and purge only after verified restore",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const database = await createDisposableDatabase("momentum_m28_images");
    const root = database.assetRoot;
    const bundle = join(root, "..", `m28-backup-${Date.now()}`);
    const statePath = join(root, "..", `m28-state-${Date.now()}.json`);
    const previous = {
      database: process.env.DATABASE_URL,
      assetRoot: process.env.MOMENTUM_ASSET_ROOT,
      rollback: process.env.MOMENTUM_IMAGE_ROLLBACK_WINDOW_MS,
    };
    const png = await readFile(PNG);
    try {
      await mkdir(bundle, { recursive: true });
      await makeBackup(bundle, png, JPEG);
      const manifestBefore = await readFile(join(bundle, "manifest.json"));
      process.env.DATABASE_URL = database.url;
      process.env.MOMENTUM_ASSET_ROOT = root;
      process.env.MOMENTUM_IMAGE_ROLLBACK_WINDOW_MS = "0";
      const candidates = [
        { bytes: png, mediaType: "image/png" },
        { bytes: JPEG, mediaType: "image/jpeg" },
      ];
      for (const candidate of candidates) {
        const checksum = createHash("sha256")
          .update(candidate.bytes)
          .digest("hex");
        const path = join(root, checksum.slice(0, 2), checksum);
        await mkdir(join(root, checksum.slice(0, 2)), { recursive: true });
        await writeFile(path, candidate.bytes, { flag: "wx" });
        await database.sql`
          INSERT INTO content_asset_blobs
            (owner_key,checksum_sha256,byte_size,state,staging_name,published_at,original_media_type)
          VALUES ('local',${checksum},${candidate.bytes.length},'published',NULL,now(),${candidate.mediaType})
        `;
      }

      let receipt;
      const run = (phase) =>
        main(
          args([
            "--phase",
            phase,
            "--state",
            statePath,
            "--batch-size",
            "100",
            ...(phase === "reclaim"
              ? [
                  "--backup-manifest",
                  join(bundle, "manifest.json"),
                  "--backup-receipt",
                  receipt,
                ]
              : []),
          ]),
        );
      await run("inventory");
      await main(
        args(["--phase", "backfill", "--state", statePath, "--dry-run"]),
      );
      await run("backfill");
      await run("backfill");
      const rows = await database.sql`
        SELECT checksum_sha256,byte_size,storage_format,stored_checksum_sha256,
          stored_byte_size,original_media_type
        FROM content_asset_blobs ORDER BY checksum_sha256
      `;
      assert.equal(rows.length, 2);
      assert.ok(rows.some((row) => row.storage_format === "gzip"));
      assert.ok(rows.some((row) => row.storage_format === "raw"));
      await run("verify");

      const { readManagedImage } =
        await import("../worker-dist/lib/image-storage.js");
      for (const row of rows) {
        const bytes = await readManagedImage({
          originalChecksumSha256: String(row.checksum_sha256),
          originalByteSize: Number(row.byte_size),
          originalMediaType: String(row.original_media_type),
          storageFormat: String(row.storage_format),
          storedChecksumSha256: String(row.stored_checksum_sha256),
          storedByteSize: Number(row.stored_byte_size),
        });
        assert.equal(sha256(bytes), String(row.checksum_sha256));
      }

      receipt = await verifyAndRecordBackup({
        sql: database.sql,
        bundleDirectory: bundle,
        label: "M28 compressed image restore drill",
        drill: true,
      });
      const [receiptRow] = await database.sql`
        SELECT verified, restored_at, checksum_sha256
        FROM verified_backup_receipts WHERE id=${receipt}
      `;
      assert.equal(receiptRow.verified, true);
      assert.ok(receiptRow.restored_at);

      const firstReclaim = await run("reclaim");
      assert.equal(firstReclaim.freedBytes, 0);
      assert.ok(firstReclaim.counts.staged >= 1);
      const packed = rows.find((row) => row.storage_format !== "raw");
      const packedPath = join(
        root,
        String(packed.checksum_sha256).slice(0, 2),
        packed.checksum_sha256,
      );
      const rollbackPath = join(
        root,
        ".rollback",
        String(packed.checksum_sha256).slice(0, 2),
        packed.checksum_sha256,
      );
      await assert.rejects(() => readFile(packedPath), /ENOENT/);
      assert.equal(
        (await readFile(rollbackPath)).length,
        Number(packed.byte_size),
      );
      const secondReclaim = await run("reclaim");
      assert.ok(secondReclaim.counts.purged >= 1);
      assert.ok(secondReclaim.freedBytes >= Number(packed.byte_size));
      await assert.rejects(() => readFile(rollbackPath), /ENOENT/);
      assert.equal(
        (
          await database.sql`SELECT count(*)::int AS n FROM verified_backup_receipts`
        )[0].n,
        1,
      );
      assert.deepEqual(
        await readFile(join(bundle, "manifest.json")),
        manifestBefore,
      );
    } finally {
      if (previous.database === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous.database;
      if (previous.assetRoot === undefined)
        delete process.env.MOMENTUM_ASSET_ROOT;
      else process.env.MOMENTUM_ASSET_ROOT = previous.assetRoot;
      if (previous.rollback === undefined)
        delete process.env.MOMENTUM_IMAGE_ROLLBACK_WINDOW_MS;
      else process.env.MOMENTUM_IMAGE_ROLLBACK_WINDOW_MS = previous.rollback;
      await rm(bundle, { recursive: true, force: true });
      await rm(statePath, { force: true });
      await database.close();
    }
  },
);
