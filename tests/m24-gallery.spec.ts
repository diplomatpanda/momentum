import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { checksumForBytes, publishAssetBytes } from "../lib/asset-storage";
import { isLocalTestTarget } from "./local-test-target";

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
const heicBytes = Uint8Array.from([
  0, 0, 0, 24, 102, 116, 121, 112, 104, 101, 105, 99,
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
    const pngBytes = new Uint8Array(
      await readFile(
        join(
          process.cwd(),
          "tests",
          "fixtures",
          "vault-inventory",
          "attachments",
          "tiny.png",
        ),
      ),
    );
    const imageAsset = await publishAssetBytes(pngBytes);
    const video = await publishAssetBytes(videoBytes);
    const heic = await publishAssetBytes(heicBytes);
    for (const [checksum, bytes] of [
      [imageAsset.checksum, pngBytes],
      [video.checksum, videoBytes],
      [heic.checksum, heicBytes],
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
        checksum: imageAsset.checksum,
        bytes: pngBytes,
        mediaType: "image/png",
        position: 2,
        caption: 'Second & "intentional" <caption>',
      },
      {
        sourceKey: "embed:first",
        reference: "images/first.png",
        checksum: imageAsset.checksum,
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
    const heicAttachmentId = randomUUID();
    await sql`
      INSERT INTO content_item_attachments
        (id, owner_key, content_item_id, source_key, original_reference,
         detected_media_type, checksum_sha256, byte_size, position, caption)
      VALUES
        (${heicAttachmentId}, 'local', ${item.id}, 'embed:heic',
         'images/phone.heic', 'image/heic', ${heic.checksum},
         ${heicBytes.byteLength}, 4, 'HEIC fallback')
    `;

    await page.goto(`/library/${item.id}#media-gallery`);
    const gallery = page.locator("#media-gallery");
    await expect(gallery).toBeVisible();
    await expect(
      gallery.getByRole("link", { name: /Source note/ }).first(),
    ).toHaveAttribute("href", `/library/${item.id}#source-note`);
    await expect(gallery.locator(".media-gallery-position")).toHaveText(
      "Item 1 of 5",
    );
    await expect(gallery.locator("figcaption")).toContainText("First image");
    await gallery.getByRole("button", { name: "Edit caption" }).click();
    const captionEditor = gallery.getByRole("textbox", {
      name: "Caption",
      exact: true,
    });
    await expect(captionEditor).toBeFocused();
    await captionEditor.fill("Owner caption");
    await sql`
      UPDATE content_item_attachments
      SET caption = 'Newer caption', version = version + 1
      WHERE content_item_id = ${item.id} AND source_key = 'embed:first'
    `;
    await gallery
      .getByRole("button", { name: "Move earlier for Video fallback" })
      .click();
    await expect(
      gallery.getByText("The gallery changed elsewhere.", { exact: false }),
    ).toBeVisible();
    const saveCaption = gallery.getByRole("button", { name: "Save caption" });
    await saveCaption.click();
    await expect(
      gallery.getByText("Current saved caption: Newer caption"),
    ).toBeVisible();
    await expect(captionEditor).toHaveValue("Owner caption");
    await expect(captionEditor).toBeFocused();
    await saveCaption.click();
    await expect(
      gallery.getByText("Caption saved.", { exact: true }),
    ).toBeVisible();
    await expect(gallery.locator(".media-gallery-position")).toHaveText(
      "Item 1 of 5",
    );
    await expect(gallery.locator("figcaption")).toContainText("Owner caption");
    await expect(
      gallery.getByRole("button", { name: "Edit caption" }),
    ).toBeFocused();
    await gallery.press("ArrowRight");
    await expect(gallery.locator(".media-gallery-position")).toHaveText(
      "Item 2 of 5",
    );
    await expect(gallery.locator("figcaption")).toContainText("Video fallback");
    await expect(gallery).toContainText("MP4 video");
    await gallery.getByRole("button", { name: "Next gallery item" }).click();
    await expect(gallery.locator(".media-gallery-position")).toHaveText(
      "Item 3 of 5",
    );
    await expect(gallery).toContainText('Second & "intentional" <caption>');
    await expect(gallery.locator("script")).toHaveCount(0);
    await gallery.getByRole("button", { name: "Next gallery item" }).click();
    await expect(gallery.locator(".media-gallery-position")).toHaveText(
      "Item 4 of 5",
    );
    await expect(gallery).toContainText("Asset unavailable");
    await gallery.getByRole("button", { name: "Next gallery item" }).click();
    await expect(gallery.locator(".media-gallery-position")).toHaveText(
      "Item 5 of 5",
    );
    await expect(gallery.locator(".media-gallery-fallback")).toContainText(
      "HEIC image",
    );
    await expect(gallery.locator(".media-gallery-figure img")).toHaveCount(0);
    const heicDownload = gallery.getByRole("link", {
      name: "Download HEIC image",
    });
    await expect(heicDownload).toHaveAttribute(
      "href",
      `/api/library/${item.id}/attachments/${heicAttachmentId}`,
    );
    await expect(heicDownload).toHaveAttribute("download", "");
    const heicResponse = await request.get(
      `/api/library/${item.id}/attachments/${heicAttachmentId}`,
    );
    expect(heicResponse.status()).toBe(200);
    expect(heicResponse.headers()).toMatchObject({
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="${heic.checksum}"`,
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await gallery.getByRole("button", { name: "Show gallery item 1" }).click();
    const image = gallery.locator(".media-gallery-figure img");
    await expect(image).toBeVisible();
    await expect
      .poll(() =>
        image.evaluate((element) => (element as HTMLImageElement).naturalWidth),
      )
      .toBeGreaterThan(0);
    await expect(gallery).not.toContainText("Asset unavailable");
    await expect(image).not.toHaveCSS("animation-name", "media-gallery-fade");
    const moveVideoEarlier = gallery.getByRole("button", {
      name: "Move earlier for Video fallback",
    });
    await moveVideoEarlier.click();
    await expect(
      gallery.getByText("Gallery order saved.", { exact: true }),
    ).toBeVisible();
    await expect(gallery.locator(".media-gallery-position")).toHaveText(
      "Item 2 of 5",
    );
    await expect(
      gallery.getByRole("button", { name: "Show gallery item 1" }),
    ).toBeFocused();
    await expect(
      gallery.getByRole("button", { name: "Show gallery item 2" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(gallery.locator("figcaption")).toContainText("Owner caption");
    await page.reload();
    const reloadedGallery = page.locator("#media-gallery");
    await expect(reloadedGallery.locator("figcaption")).toContainText(
      "Video fallback",
    );
    await reloadedGallery
      .getByRole("button", { name: "Show gallery item 2" })
      .click();
    await expect(reloadedGallery.locator("figcaption")).toContainText(
      "Owner caption",
    );
    await page.route("**/api/library/*/attachments/reorder", async (route) => {
      await route.fetch();
      await route.abort("failed");
    });
    await reloadedGallery
      .getByRole("button", { name: "Move later for Owner caption" })
      .click();
    await expect(
      reloadedGallery.locator(".media-gallery-order-status"),
    ).toContainText("Reload to verify the authoritative gallery order");
    await page.unroute("**/api/library/*/attachments/reorder");
    await page.reload();
    await expect(
      page.locator("#media-gallery").locator("figcaption"),
    ).toContainText("Video fallback");
    await sql`UPDATE content_items SET status='archived' WHERE id=${item.id}`;
    await page.reload();
    const archivedGallery = page.locator("#media-gallery");
    await expect(archivedGallery).toBeVisible();
    await expect(
      archivedGallery.getByRole("button", { name: /Move (earlier|later)/ }),
    ).toHaveCount(0);
    await expect(
      archivedGallery.getByRole("button", { name: "Edit caption" }),
    ).toHaveCount(0);
    expect(testInfo.project.name).toMatch(/desktop|phone/);
  } finally {
    await sql.end();
  }
});
