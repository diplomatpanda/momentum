import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(async ({ baseURL }) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a disposable local database.");
});

test("toolbar uploads update the gallery after the editor closes", async ({
  page,
  request,
}) => {
  const itemResponse = await request.post("/api/library", {
    data: { requestId: randomUUID(), text: `Attachment note ${randomUUID()}` },
  });
  expect(itemResponse.status()).toBe(201);
  const item = (await itemResponse.json()).item as { id: string };
  const attachmentIds = [randomUUID(), randomUUID()];
  const uploadIds = [randomUUID(), randomUUID()];
  let uploadIndex = -1;
  let currentUploadId = "";
  let requestId = "";
  let sourceKey = "";
  let originalReference = "";
  let finalizeStarted = false;

  await page.route("**/api/library/*/attachments/uploads**", async (route) => {
    const uploadRequest = route.request();
    const url = new URL(uploadRequest.url());
    if (uploadRequest.method() === "PATCH") {
      const chunk = uploadRequest.postDataBuffer();
      return route.fulfill({ json: { offset: chunk?.byteLength ?? 0 } });
    }
    if (uploadRequest.method() !== "POST") return route.continue();
    if (url.pathname.endsWith("/uploads")) {
      const body = JSON.parse(uploadRequest.postData() ?? "{}") as {
        requestId?: string;
        sourceKey?: string;
        originalReference?: string;
      };
      uploadIndex += 1;
      currentUploadId = uploadIds[uploadIndex];
      requestId = body.requestId ?? "";
      sourceKey = body.sourceKey ?? "";
      originalReference = body.originalReference ?? "attachment.bin";
      return route.fulfill({
        json: {
          uploadId: currentUploadId,
          requestId,
          offset: 0,
          chunkSize: 1024 * 1024,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
      });
    }
    finalizeStarted = true;
    await new Promise((resolve) => setTimeout(resolve, 250));
    return route.fulfill({
      json: {
        requestId,
        attachment: {
          id: attachmentIds[uploadIndex],
          contentItemId: item.id,
          sourceKey,
          originalReference,
          detectedMediaType: "image/png",
          byteSize: 68,
          position: 0,
          caption: null,
          version: 1,
        },
      },
    });
  });
  for (const attachmentId of attachmentIds)
    await page.route(
      `**/api/library/${item.id}/attachments/${attachmentId}`,
      (route) =>
        route.fulfill({
          contentType: "image/png",
          body: Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
            "base64",
          ),
        }),
    );

  try {
    await page.goto(`/library/${item.id}`);
    await page
      .getByRole("button", { name: "Edit note text", exact: true })
      .click();
    const file = page.locator(".attachment-picker-toolbar input[type=file]");
    await file.setInputFiles({
      name: "tiny.png",
      mimeType: "image/png",
      buffer: Buffer.from("tiny attachment"),
    });
    await expect.poll(() => finalizeStarted).toBe(true);
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: /Attachment note/ }),
    ).toBeVisible();
    await expect(page.locator("#media-gallery")).toBeVisible();
    await expect(page.locator("#media-gallery")).toContainText("tiny.png");
    await expect(
      page.getByText("Attachment saved to gallery.", { exact: true }),
    ).toBeVisible();

    finalizeStarted = false;
    await page
      .getByRole("button", { name: "Edit note text", exact: true })
      .click();
    await page
      .locator(".attachment-picker-toolbar input[type=file]")
      .setInputFiles({
        name: "second.png",
        mimeType: "image/png",
        buffer: Buffer.from("second attachment"),
      });
    await expect.poll(() => finalizeStarted).toBe(true);
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(page.locator("#media-gallery")).toBeVisible();
    await expect(
      page.locator("#media-gallery .media-gallery-thumb"),
    ).toHaveCount(2);
  } finally {
    await page.unroute("**/api/library/*/attachments/uploads**");
    for (const attachmentId of attachmentIds)
      await page.unroute(
        `**/api/library/${item.id}/attachments/${attachmentId}`,
      );
    await request.delete(`/api/library/${item.id}`);
  }
});

test("retries a queued batch in Source mode without replacing the note draft", async ({
  page,
  request,
}) => {
  const created = await request.post("/api/library", {
    data: { requestId: randomUUID(), text: "Note with queued attachments." },
  });
  expect(created.status()).toBe(201);
  const { item } = await created.json();
  const path = `/library/${item.id}`;
  const positions = new Map<string, number>();
  const completed = new Set<string>();
  const sessions = new Map<
    string,
    {
      requestId: string;
      sourceKey: string;
      originalReference: string;
      position: number;
      byteSize: number;
    }
  >();
  let failFirst = true;
  const uploads = `**/api${path}/attachments/uploads**`;
  await page.route(uploads, async (route) => {
    const upload = route.request();
    const segments = new URL(upload.url()).pathname.split("/");
    const sessionId = segments.at(-1)!;
    if (sessionId === "uploads") {
      const entry = upload.postDataJSON();
      positions.set(entry.requestId, entry.position);
      const uploadId = randomUUID();
      sessions.set(uploadId, entry);
      return route.fulfill({
        json: {
          uploadId,
          requestId: entry.requestId,
          offset: 0,
          chunkSize: 1024 * 1024,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
      });
    }
    if (upload.method() === "PATCH")
      return route.fulfill({
        json: { offset: upload.postDataBuffer()?.byteLength },
      });
    const entry = sessions.get(sessionId)!;
    if (failFirst && entry.position === 0) {
      failFirst = false;
      return route.fulfill({
        status: 503,
        json: { error: "Retry this upload." },
      });
    }
    completed.add(entry.requestId);
    return route.fulfill({
      json: {
        requestId: entry.requestId,
        attachment: {
          ...entry,
          id: randomUUID(),
          contentItemId: item.id,
          detectedMediaType: "application/pdf",
          caption: null,
          version: 1,
        },
      },
    });
  });

  try {
    await page.goto(path);
    await page
      .getByRole("button", { name: "Edit note text", exact: true })
      .click();
    await page.getByRole("button", { name: "Source", exact: true }).click();
    const source = page.getByRole("textbox", {
      name: "Note text",
      exact: true,
    });
    await source.fill("A Markdown draft with **emphasis**.");
    const chooser = page.waitForEvent("filechooser");
    await page
      .getByRole("button", { name: "Add attachment", exact: true })
      .press("Enter");
    await (
      await chooser
    ).setFiles(
      ["first.pdf", "second.pdf"].map((name) => ({
        name,
        mimeType: "application/pdf",
        buffer: Buffer.from("%PDF-1.4\n" + name),
      })),
    );
    const retry = page.getByRole("button", {
      name: "Retry uploads",
      exact: true,
    });
    await expect(retry).toBeEnabled();
    await expect(page.getByText(/1 attachment still queued/)).toBeVisible();
    await retry.click();
    await expect.poll(() => completed.size).toBe(2);
    expect([...positions.values()].sort()).toEqual([0, 1]);
    await expect(
      page.locator("#media-gallery .media-gallery-thumb"),
    ).toHaveCount(2);
    await expect(retry).toHaveCount(0);
    await expect(source).toHaveValue("A Markdown draft with **emphasis**.");
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(page.locator("#note-body")).toContainText(
      "A Markdown draft with emphasis.",
    );
  } finally {
    await page.unroute(uploads);
    await request.delete(`/api${path}`);
  }
});
