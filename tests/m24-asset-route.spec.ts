import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import {
  checksumForBytes,
  publishAssetBytes,
  stageAssetBytes,
  stagingNameForChecksum,
} from "../lib/asset-storage";
import { isLocalTestTarget } from "./local-test-target";

test("attachment delivery is scoped to an existing library item", async ({
  request,
  baseURL,
}) => {
  test.skip(
    !isLocalTestTarget(baseURL) || !process.env.TEST_DATABASE_URL,
    "M24 route checks run against the disposable integration database.",
  );
  const response = await request.get(
    `/api/library/00000000-0000-4000-8000-000000000001/attachments/00000000-0000-4000-8000-000000000002`,
  );
  expect(response.status()).toBe(404);
});

test("attachment delivery preserves archived sources and fails closed for bad bytes", async ({
  request,
  baseURL,
}) => {
  const database = process.env.TEST_DATABASE_URL;
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !database ||
      process.env.DATABASE_URL !== database ||
      !process.env.MOMENTUM_ASSET_ROOT,
    "Positive M24 route checks run against a disposable database and private asset root.",
  );
  const sql = postgres(database!, { max: 1, prepare: false });
  try {
    const requestId = randomUUID();
    const itemResponse = await request.post("/api/library", {
      data: { requestId, text: "M24 route fixture" },
    });
    expect(itemResponse.status()).toBe(201);
    const { item } = await itemResponse.json();
    const bytes = Uint8Array.from([
      137,
      80,
      78,
      71,
      13,
      10,
      26,
      10,
      ...randomUUID()
        .split("")
        .map((x) => x.charCodeAt(0)),
    ]);
    const checksum = checksumForBytes(bytes);
    await sql`
    INSERT INTO content_asset_blobs (owner_key, checksum_sha256, byte_size, state, staging_name)
    VALUES ('local', ${checksum}, ${bytes.byteLength}, 'staged', ${stagingNameForChecksum(checksum)})
  `;
    const published = await publishAssetBytes(bytes);
    const attachmentId = randomUUID();
    await sql`
      UPDATE content_asset_blobs SET state = 'published', staging_name = null, published_at = now()
      WHERE owner_key = 'local' AND checksum_sha256 = ${published.checksum}
    `;
    await sql`
      INSERT INTO content_item_attachments
        (id, owner_key, content_item_id, source_key, original_reference,
         source_media_type, detected_media_type, checksum_sha256, byte_size, position)
      VALUES (${attachmentId}, 'local', ${item.id}, 'embed:fixture', 'attachments/fixture.png',
        'image/png', 'image/png', ${published.checksum}, ${bytes.byteLength}, 0)
    `;
    const delivered = await request.get(
      `/api/library/${item.id}/attachments/${attachmentId}`,
    );
    expect(delivered.status()).toBe(200);
    expect(delivered.headers()).toMatchObject({
      "content-type": "image/png",
      "content-disposition": `inline; filename="${published.checksum}"`,
      "x-content-type-options": "nosniff",
    });
    expect(Buffer.from(await delivered.body())).toEqual(Buffer.from(bytes));
    const head = await request.fetch(
      `/api/library/${item.id}/attachments/${attachmentId}`,
      { method: "HEAD" },
    );
    expect(head.status()).toBe(200);
    expect(head.headers()).toMatchObject({
      "content-type": "image/png",
      "content-disposition": `inline; filename="${published.checksum}"`,
    });
    expect(await head.body()).toHaveLength(0);

    const archived = await request.patch(`/api/library/${item.id}`, {
      data: { version: item.version, status: "archived" },
    });
    expect(archived.status()).toBe(200);
    expect(
      (
        await request.get(`/api/library/${item.id}/attachments/${attachmentId}`)
      ).status(),
    ).toBe(200);

    const otherItemResponse = await request.post("/api/library", {
      data: { requestId: randomUUID(), text: "M24 other owner-scope fixture" },
    });
    expect(otherItemResponse.status()).toBe(201);
    const { item: otherItem } = await otherItemResponse.json();
    expect(
      (
        await request.get(
          `/api/library/${otherItem.id}/attachments/${attachmentId}`,
        )
      ).status(),
    ).toBe(404);
    const wrongItem = randomUUID();
    expect(
      (
        await request.get(
          `/api/library/${wrongItem}/attachments/${attachmentId}`,
        )
      ).status(),
    ).toBe(404);
    const videoBytes = Uint8Array.from([
      0,
      0,
      0,
      24,
      102,
      116,
      121,
      112,
      105,
      115,
      111,
      109,
      ...randomUUID()
        .split("")
        .map((x) => x.charCodeAt(0)),
    ]);
    const video = await publishAssetBytes(videoBytes);
    const videoAttachmentId = randomUUID();
    await sql`
    INSERT INTO content_asset_blobs (owner_key, checksum_sha256, byte_size, state, published_at)
    VALUES ('local', ${video.checksum}, ${videoBytes.byteLength}, 'published', now())
    ON CONFLICT (owner_key, checksum_sha256) DO UPDATE SET state = 'published', byte_size = EXCLUDED.byte_size
  `;
    await sql`
    INSERT INTO content_item_attachments
      (id, owner_key, content_item_id, source_key, original_reference,
       detected_media_type, checksum_sha256, byte_size, position)
    VALUES (${videoAttachmentId}, 'local', ${item.id}, 'embed:video', 'attachments/fixture.mp4',
      'video/mp4', ${video.checksum}, ${videoBytes.byteLength}, 2)
  `;
    const fallback = await request.get(
      `/api/library/${item.id}/attachments/${videoAttachmentId}`,
    );
    expect(fallback.status()).toBe(200);
    expect(fallback.headers()).toMatchObject({
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="${video.checksum}"`,
      "x-content-type-options": "nosniff",
    });
    const stagedBytes = Uint8Array.from([
      137,
      80,
      78,
      71,
      13,
      10,
      26,
      10,
      ...randomUUID()
        .split("")
        .map((x) => x.charCodeAt(0)),
    ]);
    const staged = await stageAssetBytes(stagedBytes);
    const stagedAttachmentId = randomUUID();
    await sql`
      INSERT INTO content_asset_blobs (owner_key, checksum_sha256, byte_size, state, staging_name)
      VALUES ('local', ${staged.checksum}, ${stagedBytes.byteLength}, 'staged', ${staged.stagingName})
    `;
    await sql`
      INSERT INTO content_item_attachments
        (id, owner_key, content_item_id, source_key, original_reference,
         detected_media_type, checksum_sha256, byte_size, position)
      VALUES (${stagedAttachmentId}, 'local', ${item.id}, 'embed:staged', 'attachments/staged.png',
        'image/png', ${staged.checksum}, ${stagedBytes.byteLength}, 3)
    `;
    expect(
      (
        await request.get(
          `/api/library/${item.id}/attachments/${stagedAttachmentId}`,
        )
      ).status(),
    ).toBe(404);
    const wrongAttachment = randomUUID();
    const missingBytes = Uint8Array.from([
      1,
      2,
      3,
      ...randomUUID()
        .split("")
        .map((x) => x.charCodeAt(0)),
    ]);
    const missingChecksum = checksumForBytes(missingBytes);
    await sql`
      INSERT INTO content_asset_blobs (owner_key, checksum_sha256, byte_size, state, staging_name)
      VALUES ('local', ${missingChecksum}, ${missingBytes.byteLength}, 'published', null)
    `;
    await sql`
      INSERT INTO content_item_attachments
        (id, owner_key, content_item_id, source_key, original_reference,
         detected_media_type, checksum_sha256, byte_size, position)
      VALUES (${wrongAttachment}, 'local', ${item.id}, 'embed:missing', 'attachments/missing.bin',
        'application/octet-stream', ${missingChecksum}, ${missingBytes.byteLength}, 1)
    `;
    expect(
      (
        await request.get(
          `/api/library/${item.id}/attachments/${wrongAttachment}`,
        )
      ).status(),
    ).toBe(404);

    await writeFile(published.path, Buffer.from("tampered"));
    expect(
      (
        await request.get(`/api/library/${item.id}/attachments/${attachmentId}`)
      ).status(),
    ).toBe(404);
  } finally {
    await sql.end();
  }
});
