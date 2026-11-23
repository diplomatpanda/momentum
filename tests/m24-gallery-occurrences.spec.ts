import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { publishAssetBytes } from "../lib/asset-storage";
import { isLocalTestTarget } from "./local-test-target";

async function applyHeldGallerySchema(sql: postgres.Sql) {
  await sql`SELECT pg_advisory_lock(hashtext('momentum:m24-held-gallery'))`;
  try {
    const [{ exists }] = await sql`
      SELECT to_regclass('public.content_item_gallery_occurrences') IS NOT NULL AS exists
    `;
    if (!exists) {
      await sql.unsafe(
        await readFile(
          join(
            process.cwd(),
            "migrations",
            "held",
            "0036_gallery_occurrences.sql",
          ),
          "utf8",
        ),
      );
    }
  } finally {
    await sql`SELECT pg_advisory_unlock(hashtext('momentum:m24-held-gallery'))`;
  }
}

test("M24 imported occurrence gallery stays accessible at narrow and wide widths", async ({
  page,
  request,
  baseURL,
}) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL ||
      !process.env.MOMENTUM_ASSET_ROOT,
    "M24 occurrence checks require the disposable database and private asset root.",
  );
  const sql = postgres(process.env.TEST_DATABASE_URL!, {
    max: 1,
    prepare: false,
  });
  try {
    await applyHeldGallerySchema(sql);
    const itemResponse = await request.post("/api/library", {
      data: { requestId: randomUUID(), text: `M24 occurrence ${randomUUID()}` },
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
    const image = await publishAssetBytes(pngBytes);
    await sql`
      INSERT INTO content_asset_blobs
        (owner_key, checksum_sha256, byte_size, state, published_at)
      VALUES ('local', ${image.checksum}, ${pngBytes.byteLength}, 'published', now())
    `;
    const attachmentId = randomUUID();
    const secondAttachmentId = randomUUID();
    await sql`
      INSERT INTO content_item_attachments
        (id, owner_key, content_item_id, source_key, original_reference,
         detected_media_type, checksum_sha256, byte_size, position, caption)
      VALUES (${attachmentId}, 'local', ${item.id}, 'embed:first', 'images/first.png',
              'image/png', ${image.checksum}, ${pngBytes.byteLength}, 0, 'First image')
    `;
    await sql`
      INSERT INTO content_item_attachments
        (id, owner_key, content_item_id, source_key, original_reference,
         detected_media_type, checksum_sha256, byte_size, position, caption)
      VALUES (${secondAttachmentId}, 'local', ${item.id}, 'embed:second', 'images/second.png',
              'image/png', ${image.checksum}, ${pngBytes.byteLength}, 2, 'Second image')
    `;
    await sql`
      INSERT INTO content_item_gallery_occurrences
        (owner_key, occurrence_key, content_item_id, source_version,
         source_checksum_sha256, occurrence_locator, source_position,
         raw_reference, raw_pipe, status, attachment_id)
      VALUES ('local', 'occurrence:first', ${item.id}, 1, ${"c".repeat(64)},
              'line:1:0', 0, '![[images/first.png]]', NULL, 'resolved', ${attachmentId})
    `;
    await sql`
      INSERT INTO content_item_gallery_occurrences
        (owner_key, occurrence_key, content_item_id, source_version,
         source_checksum_sha256, occurrence_locator, source_position,
         raw_reference, raw_pipe, status)
      VALUES ('local', 'occurrence:missing', ${item.id}, 1, ${"c".repeat(64)},
              'line:2:0', 1, '![[images/missing.png|Unresolved source]]',
              'Unresolved source', 'unresolved')
    `;
    await sql`
      INSERT INTO content_item_gallery_occurrences
        (owner_key, occurrence_key, content_item_id, source_version,
         source_checksum_sha256, occurrence_locator, source_position,
         raw_reference, raw_pipe, alt_text, confirmed_width, status, attachment_id)
      VALUES ('local', 'occurrence:second', ${item.id}, 1, ${"c".repeat(64)},
              'line:3:0', 2, '![[images/second.png]]', NULL, 'Second alt', 120,
              'resolved', ${secondAttachmentId})
    `;

    for (const width of [320, 393, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/library/${item.id}#media-gallery`);
      const gallery = page.locator("#media-gallery");
      await expect(gallery).toBeVisible();
      await expect(gallery.locator(".media-gallery-position")).toHaveText(
        "Item 1 of 3",
      );
      if (width === 320) {
        await gallery
          .getByRole("button", { name: "Show gallery item 3" })
          .click();
        await expect(
          gallery.locator(".media-gallery-figure img"),
        ).toHaveAttribute("alt", "Second alt");
        await expect
          .poll(() =>
            gallery
              .locator(".media-gallery-figure img")
              .evaluate((element) => element.getBoundingClientRect().width),
          )
          .toBeLessThanOrEqual(120);
        await gallery
          .getByRole("button", { name: "Move gallery item 3 earlier" })
          .click();
        await expect(
          gallery.getByText("Gallery order saved.", { exact: true }),
        ).toBeVisible();
        await expect(
          gallery.locator(".media-gallery-figure img"),
        ).toHaveAttribute("alt", "Second alt");
        await expect
          .poll(() =>
            gallery
              .locator(".media-gallery-figure img")
              .evaluate((element) => element.getBoundingClientRect().width),
          )
          .toBeLessThanOrEqual(120);
      }
      await gallery
        .getByRole("button", { name: "Show gallery item 2" })
        .click();
      const placeholder = gallery.locator(
        ".media-gallery-occurrence-placeholder",
      );
      await expect(placeholder).toBeVisible();
      await expect(placeholder).toHaveAttribute(
        "aria-label",
        "Unresolved source media reference",
      );
      await expect(
        gallery.getByRole("button", { name: "Move gallery item 2 earlier" }),
      ).toBeDisabled();
      await expect(
        gallery.getByRole("button", { name: "Move gallery item 2 later" }),
      ).toBeDisabled();
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth,
      );
      expect(overflow, `horizontal overflow at ${width}px`).toBe(false);
      const placeholderWidth = await placeholder.evaluate(
        (element) => element.getBoundingClientRect().width,
      );
      expect(placeholderWidth).toBeLessThanOrEqual(width);
    }
  } finally {
    await sql.end();
  }
});
