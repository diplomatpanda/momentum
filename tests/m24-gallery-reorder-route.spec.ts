import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { createHash, randomUUID } from "node:crypto";
import { isLocalTestTarget } from "./local-test-target";

test("M24 owner-only gallery order and caption routes preserve versioned metadata", async ({
  request,
  baseURL,
}) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL,
    "M24 route checks run against the disposable local database.",
  );
  const sql = postgres(process.env.TEST_DATABASE_URL!, {
    max: 1,
    prepare: false,
  });
  try {
    const itemResponse = await request.post("/api/library", {
      data: { requestId: randomUUID(), text: `M24 route ${randomUUID()}` },
    });
    expect(itemResponse.status()).toBe(201);
    const { item } = await itemResponse.json();
    const rows = [];
    for (const [index, sourceKey] of [
      "route:first",
      "route:second",
      "route:third",
    ].entries()) {
      const id = randomUUID();
      const checksum = createHash("sha256")
        .update(`${item.id}:${index}`)
        .digest("hex");
      await sql`
        INSERT INTO content_asset_blobs
          (owner_key, checksum_sha256, byte_size, state, published_at)
        VALUES ('local', ${checksum}, ${index + 5}, 'published', now())
      `;
      await sql`
        INSERT INTO content_item_attachments
          (id, owner_key, content_item_id, source_key, original_reference,
           detected_media_type, checksum_sha256, byte_size, position, caption, version)
        VALUES
          (${id}, 'local', ${item.id}, ${sourceKey}, ${`notes/${sourceKey}.png`},
           'image/png', ${checksum}, ${index + 5}, ${index}, ${`Caption ${index}`}, 1)
      `;
      rows.push({ id, sourceKey, position: index, version: 1 });
    }
    const expectedRows = rows.map(({ id, sourceKey, position, version }) => ({
      id,
      sourceKey,
      position,
      version,
    }));
    const nextOrder = [
      { id: rows[2].id, position: 0 },
      { id: rows[1].id, position: 1 },
      { id: rows[0].id, position: 2 },
    ];
    const success = await request.patch(
      `/api/library/${item.id}/attachments/reorder`,
      {
        headers: { "content-type": "application/json" },
        data: { expectedRows, nextOrder },
      },
    );
    expect(success.status()).toBe(200);
    const successBody = (await success.json()) as {
      gallery: {
        attachments: Array<{
          id: string;
          sourceKey: string;
          position: number;
          version: number;
          ownerKey?: string;
        }>;
        fingerprint: string;
      };
    };
    expect(successBody.gallery.attachments.map((row) => row.sourceKey)).toEqual(
      ["route:third", "route:second", "route:first"],
    );
    expect(successBody.gallery.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(
      successBody.gallery.attachments.every(
        (row) => row.ownerKey === undefined,
      ),
    ).toBe(true);

    const stale = await request.patch(
      `/api/library/${item.id}/attachments/reorder`,
      {
        headers: { "content-type": "application/json" },
        data: { expectedRows, nextOrder },
      },
    );
    expect(stale.status()).toBe(409);
    const staleBody = (await stale.json()) as {
      error: string;
      gallery: { attachments: Array<{ position: number }> };
    };
    expect(staleBody.error).toMatch(/gallery changed/i);
    expect(staleBody.gallery.attachments.map((row) => row.position)).toEqual([
      0, 1, 2,
    ]);

    const secondItemResponse = await request.post("/api/library", {
      data: {
        requestId: randomUUID(),
        text: `M24 route other ${randomUUID()}`,
      },
    });
    expect(secondItemResponse.status()).toBe(201);
    const { item: secondItem } = await secondItemResponse.json();
    const crossItemAttachmentId = randomUUID();
    const crossItemChecksum = createHash("sha256")
      .update(`${secondItem.id}:cross-item`)
      .digest("hex");
    await sql`
      INSERT INTO content_asset_blobs
        (owner_key, checksum_sha256, byte_size, state, published_at)
      VALUES ('local', ${crossItemChecksum}, 11, 'published', now())
    `;
    await sql`
      INSERT INTO content_item_attachments
        (id, owner_key, content_item_id, source_key, original_reference,
         detected_media_type, checksum_sha256, byte_size, position, caption, version)
      VALUES
        (${crossItemAttachmentId}, 'local', ${secondItem.id}, 'cross-item:row',
         'notes/cross-item.png', 'image/png', ${crossItemChecksum}, 11, 0,
         'Cross-item row', 1)
    `;
    const mixedSnapshot = successBody.gallery.attachments.map(
      ({ id, sourceKey, position, version }) =>
        position === 0
          ? {
              id: crossItemAttachmentId,
              sourceKey: "cross-item:row",
              position,
              version: 1,
            }
          : { id, sourceKey, position, version },
    );
    const crossItemAttempt = await request.patch(
      `/api/library/${item.id}/attachments/reorder`,
      {
        headers: { "content-type": "application/json" },
        data: {
          expectedRows: mixedSnapshot,
          nextOrder: mixedSnapshot.map(({ id, position }) => ({
            id,
            position: id === crossItemAttachmentId ? 77 : position,
          })),
        },
      },
    );
    expect(crossItemAttempt.status()).toBe(409);
    const crossItemBody = (await crossItemAttempt.json()) as {
      gallery: { attachments: Array<{ id: string }> };
    };
    expect(crossItemBody.gallery.attachments).toEqual(
      successBody.gallery.attachments,
    );
    const [crossItemRow] = await sql`
      SELECT position, version, caption
      FROM content_item_attachments
      WHERE id=${crossItemAttachmentId} AND content_item_id=${secondItem.id}
    `;
    expect(crossItemRow).toEqual({
      position: 0,
      version: 1,
      caption: "Cross-item row",
    });

    const current = successBody.gallery.attachments[0];
    const captionEndpoint =
      "/api/library/" + item.id + "/attachments/" + current.id;
    const headers = { "content-type": "application/json" };
    const authoredCaption = "Owner caption & <source>";
    const saved = await request.patch(captionEndpoint, {
      headers,
      data: { version: current.version, caption: authoredCaption },
    });
    expect(saved.status()).toBe(200);
    const savedAttachment = {
      id: current.id,
      contentItemId: item.id,
      caption: authoredCaption,
      version: current.version + 1,
    };
    expect(await saved.json()).toEqual({ attachment: savedAttachment });
    const staleCaption = await request.patch(captionEndpoint, {
      headers,
      data: { version: current.version, caption: "Stale owner edit" },
    });
    expect(staleCaption.status()).toBe(409);
    expect(await staleCaption.json()).toMatchObject({
      attachment: savedAttachment,
    });

    const [attachmentBlob] = await sql`
      SELECT checksum_sha256 FROM content_item_attachments WHERE id=${current.id}
    `;
    const checksum = attachmentBlob.checksum_sha256 as string;
    const stagingName = `.asset-${checksum}-${randomUUID()}.tmp`;
    await sql`
      UPDATE content_asset_blobs
      SET state='staged', staging_name=${stagingName}, published_at=NULL
      WHERE owner_key='local' AND checksum_sha256=${checksum}
    `;
    expect((await request.get(captionEndpoint)).status()).toBe(404);
    const staleUnavailableCaption = await request.patch(captionEndpoint, {
      headers,
      data: { version: current.version, caption: "Stale while unavailable" },
    });
    expect(staleUnavailableCaption.status()).toBe(409);
    expect(await staleUnavailableCaption.json()).toMatchObject({
      attachment: savedAttachment,
    });

    const oversizedCaption = await request.patch(captionEndpoint, {
      headers,
      data: { version: savedAttachment.version, caption: "a".repeat(501) },
    });
    expect(oversizedCaption.status()).toBe(400);
    const crossItemCaption = await request.patch(
      "/api/library/" + item.id + "/attachments/" + crossItemAttachmentId,
      { headers, data: { version: 1, caption: "Wrong gallery" } },
    );
    expect(crossItemCaption.status()).toBe(404);

    const [captionRow] = await sql`SELECT position, version, caption
      FROM content_item_attachments WHERE id=${current.id}`;
    expect(captionRow).toEqual({
      position: current.position,
      version: savedAttachment.version,
      caption: authoredCaption,
    });

    const cleared = await request.patch(captionEndpoint, {
      headers,
      data: { version: savedAttachment.version, caption: null },
    });
    expect(cleared.status()).toBe(200);
    expect(await cleared.json()).toEqual({
      attachment: {
        ...savedAttachment,
        caption: null,
        version: savedAttachment.version + 1,
      },
    });

    await sql`UPDATE content_item_attachments SET version=2147483647 WHERE id=${current.id}`;
    const exhausted = await request.patch(captionEndpoint, {
      headers,
      data: { version: 2_147_483_647, caption: "Unsaveable" },
    });
    expect(exhausted.status()).toBe(409);
    expect(await exhausted.json()).toMatchObject({
      error: "This attachment has reached its version limit.",
      attachment: { caption: null, version: 2_147_483_647 },
    });

    await sql`UPDATE content_items SET status='archived' WHERE id=${item.id}`;
    const archived = await request.patch(
      `/api/library/${item.id}/attachments/reorder`,
      {
        headers: { "content-type": "application/json" },
        data: {
          expectedRows: successBody.gallery.attachments.map(
            ({ id, sourceKey, position, version }) => ({
              id,
              sourceKey,
              position,
              version,
            }),
          ),
          nextOrder: successBody.gallery.attachments.map(
            ({ id }, position) => ({
              id,
              position,
            }),
          ),
        },
      },
    );
    expect(archived.status()).toBe(404);
    const archivedCaption = await request.patch(captionEndpoint, {
      headers,
      data: { version: savedAttachment.version, caption: null },
    });
    expect(archivedCaption.status()).toBe(404);
  } finally {
    await sql.end();
  }
});

test("M24 gallery reorder route rejects cross-origin, malformed, unknown, oversized, and owner-claim input", async ({
  request,
  baseURL,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a disposable local application.");
  const itemId = randomUUID();
  const endpoint = `/api/library/${itemId}/attachments/reorder`;
  const valid = { expectedRows: [], nextOrder: [] };

  const captionEndpoint =
    "/api/library/" + itemId + "/attachments/" + randomUUID();
  const captionInput = { version: 1, caption: "Caption" };
  const jsonHeaders = { "content-type": "application/json" };
  const crossOriginCaption = await request.patch(captionEndpoint, {
    headers: { ...jsonHeaders, origin: "https://unrelated.example" },
    data: captionInput,
  });
  expect(crossOriginCaption.status()).toBe(403);
  for (const data of [
    "{",
    { ...captionInput, ownerKey: "foreign" },
    { ...captionInput, caption: "bad\0caption" },
  ]) {
    const rejectedCaption = await request.patch(captionEndpoint, {
      headers: jsonHeaders,
      data,
    });
    expect(rejectedCaption.status()).toBe(400);
  }
  const oversizedCaption = await request.patch(captionEndpoint, {
    headers: jsonHeaders,
    data: { ...captionInput, caption: "a".repeat(4096) },
  });
  expect(oversizedCaption.status()).toBe(413);

  const crossOrigin = await request.patch(endpoint, {
    headers: {
      origin: "https://unrelated.example",
      "content-type": "application/json",
    },
    data: "{",
  });
  expect(crossOrigin.status()).toBe(403);
  expect(await crossOrigin.json()).toEqual({
    error: "Cross-origin writes are not allowed.",
  });

  const wrongType = await request.patch(endpoint, {
    headers: { "content-type": "text/plain" },
    data: JSON.stringify(valid),
  });
  expect(wrongType.status()).toBe(400);

  const malformed = await request.patch(endpoint, {
    headers: { "content-type": "application/json" },
    data: "{",
  });
  expect(malformed.status()).toBe(400);

  const unknown = await request.patch(endpoint, {
    headers: { "content-type": "application/json" },
    data: { ...valid, ownerKey: "foreign" },
  });
  expect(unknown.status()).toBe(400);

  const oversized = await request.patch(endpoint, {
    headers: { "content-type": "application/json" },
    data: JSON.stringify({
      expectedRows: [],
      nextOrder: [],
      padding: "x".repeat(131_072),
    }),
  });
  expect(oversized.status()).toBe(400);

  const missing = await request.patch(endpoint, {
    headers: { "content-type": "application/json" },
    data: valid,
  });
  expect(missing.status()).toBe(404);
});
