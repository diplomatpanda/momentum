import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { checksumForBytes, publishAssetBytes } from "../lib/asset-storage";
import { isLocalTestTarget } from "./local-test-target";

const pngBytes = Uint8Array.from([
  137,
  80,
  78,
  71,
  13,
  10,
  26,
  10,
  ...Buffer.from("gallery-fixture"),
]);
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
  ...Buffer.from("gallery-video"),
]);

test("orders media, preserves intentional duplicates, and supports keyboard/touch review", async ({
  page,
  request,
  baseURL,
}, testInfo) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL ||
      !process.env.MOMENTUM_ASSET_ROOT,
    "M24 gallery checks run against the disposable database and private asset root.",
  );
  const sql = postgres(process.env.TEST_DATABASE_URL!, {
    max: 1,
    prepare: false,
  });
  try {
    const itemResponse = await request.post("/api/library", {
      data: { requestId: randomUUID(), text: `M24 gallery ${randomUUID()}` },
    });
    expect(itemResponse.status()).toBe(201);
    const { item } = await itemResponse.json();
    const image = await publishAssetBytes(pngBytes);
    const video = await publishAssetBytes(videoBytes);
    for (const [checksum, bytes] of [
      [image.checksum, pngBytes],
      [video.checksum, videoBytes],
    ] as const) {
      await sql`
        INSERT INTO content_asset_blobs
          (owner_key, checksum_sha256, byte_size, state, published_at)
        VALUES ('local', ${checksum}, ${bytes.byteLength}, 'published', now())
        ON CONFLICT (owner_key, checksum_sha256) DO UPDATE
        SET state='published', byte_size=EXCLUDED.byte_size, published_at=now()
      `;
    }
    const missingBytes = Uint8Array.from([
      1,
      2,
      3,
      4,
      ...Buffer.from(`missing-${randomUUID()}`),
    ]);
    const missingChecksum = checksumForBytes(missingBytes);
    await sql`
      INSERT INTO content_asset_blobs
        (owner_key, checksum_sha256, byte_size, state, published_at)
      VALUES ('local', ${missingChecksum}, ${missingBytes.byteLength}, 'published', now())
    `;
    const attachments = [
      {
        sourceKey: "embed:second",
        reference: "images/repeated.png",
        checksum: image.checksum,
        bytes: pngBytes,
        mediaType: "image/png",
        position: 2,
        caption: 'Second & "intentional" <caption>',
      },
      {
        sourceKey: "embed:first",
        reference: "images/first.png",
        checksum: image.checksum,
        bytes: pngBytes,
        mediaType: "image/png",
        position: 0,
        caption: "First image",
      },
      {
        sourceKey: "embed:video",
        reference: "video/demo.mp4",
        checksum: video.checksum,
        bytes: videoBytes,
        mediaType: "video/mp4",
        position: 1,
        caption: "Video fallback",
      },
      {
        sourceKey: "embed:missing",
        reference: "images/missing.png",
        checksum: missingChecksum,
        bytes: missingBytes,
        mediaType: "image/png",
        position: 3,
        caption: "Missing media",
      },
    ];
    for (const attachment of attachments) {
      await sql`
        INSERT INTO content_item_attachments
          (id, owner_key, content_item_id, source_key, original_reference,
           detected_media_type, checksum_sha256, byte_size, position, caption)
        VALUES
          (${randomUUID()}, 'local', ${item.id}, ${attachment.sourceKey},
           ${attachment.reference}, ${attachment.mediaType}, ${attachment.checksum},
           ${attachment.bytes.byteLength}, ${attachment.position}, ${attachment.caption})
      `;
    }

    await page.goto(`/library/${item.id}#media-gallery`);
    const gallery = page.locator("#media-gallery");
    await expect(gallery).toBeVisible();
    await expect(gallery.locator(".media-gallery-position")).toHaveText(
      "Item 1 of 4",
    );
    await expect(gallery.locator("figcaption")).toContainText("First image");
    await gallery.press("ArrowRight");
    await expect(gallery.locator(".media-gallery-position")).toHaveText(
      "Item 2 of 4",
    );
    await expect(gallery.locator("figcaption")).toContainText("Video fallback");
    await expect(gallery).toContainText("MP4 video");
    await gallery.getByRole("button", { name: "Next gallery item" }).click();
    await expect(gallery.locator(".media-gallery-position")).toHaveText(
      "Item 3 of 4",
    );
    await expect(gallery).toContainText('Second & "intentional" <caption>');
    await expect(gallery.locator("script")).toHaveCount(0);
    await gallery.getByRole("button", { name: "Next gallery item" }).click();
    await expect(gallery.locator(".media-gallery-position")).toHaveText(
      "Item 4 of 4",
    );
    await expect(gallery).toContainText("Asset unavailable");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await gallery.getByRole("tab", { name: "Show gallery item 1" }).click();
    await expect(gallery.locator(".media-gallery-figure img")).toBeVisible();
    await expect(gallery.locator(".media-gallery-figure img")).not.toHaveCSS(
      "animation-name",
      "media-gallery-fade",
    );
    expect(testInfo.project.name).toMatch(/desktop|phone/);
  } finally {
    await sql.end();
  }
});
