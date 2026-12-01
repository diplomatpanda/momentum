import { expect, test } from "@playwright/test";
import postgres from "postgres";

test("renders the last saved preview after a failed refresh and removes it on request", async ({
  baseURL,
  page,
  request,
}) => {
  test.skip(
    !baseURL ||
      new URL(baseURL).hostname !== "127.0.0.1" ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Use the disposable test database.",
  );
  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
  const source =
    "https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API";
  let itemId: string | undefined;
  try {
    const created = await request.post("/api/library", {
      data: { text: source, requestId: crypto.randomUUID() },
    });
    expect(created.status()).toBe(201);
    const { item } = await created.json();
    itemId = item.id as string;
    await sql`INSERT INTO library_item_previews
      (item_id,request_id,source_url,final_url,title,excerpt,status,content_sha256,fetched_at,error_code)
      VALUES(${itemId},${crypto.randomUUID()},${source},${source},'IndexedDB fixture',
        'Previously fetched sample text.','failed',${"a".repeat(64)},'2026-11-21 12:34:56+00','timeout')`;
    await page.goto("/library/" + itemId);
    const preview = page.getByRole("region", { name: "Source preview" });
    await expect(
      preview.getByRole("heading", { name: "IndexedDB fixture" }),
    ).toBeVisible();
    await expect(preview.locator("time")).toHaveAttribute(
      "datetime",
      "2026-11-21T12:34:56.000Z",
    );
    await expect(preview).toContainText("Showing the last saved excerpt.");
    await preview.getByRole("button", { name: "Remove preview" }).click();
    await expect(preview).toContainText("No preview is stored yet.");
    expect(
      (await (await request.get("/api/library/" + itemId + "/preview")).json())
        .preview,
    ).toBeNull();
  } finally {
    if (itemId) await request.delete("/api/library/" + itemId);
    await sql.end();
  }
});

test("compares a refreshed excerpt when the saved title is unchanged", async ({
  baseURL,
  page,
  request,
}) => {
  test.setTimeout(120_000);
  test.skip(
    !baseURL ||
      new URL(baseURL).hostname !== "127.0.0.1" ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Use the disposable test database.",
  );
  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
  const source = "https://example.com/momentum-preview-fixture";
  let itemId: string | undefined;
  try {
    const created = await request.post("/api/library", {
      data: { text: source, requestId: crypto.randomUUID() },
    });
    expect(created.status()).toBe(201);
    const { item } = await created.json();
    itemId = item.id as string;
    await sql`INSERT INTO library_item_previews
      (item_id,request_id,source_url,final_url,title,excerpt,status,content_sha256,fetched_at,error_code)
      VALUES(${itemId},${crypto.randomUUID()},${source},${source},'Stable fixture title',
        'Previously saved description.','ready',${"b".repeat(64)},'2026-11-21 12:34:56+00',NULL)`;
    await page.route(
      new RegExp(`/api/library/${itemId}/preview`),
      async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (
          route.request().method() !== "POST" ||
          path !== `/api/library/${itemId}/preview`
        )
          return route.continue();
        await route.fulfill({
          json: {
            preview: {
              sourceUrl: source,
              finalUrl: source,
              title: "Stable fixture title",
              excerpt: "Updated description from the intercepted refresh.",
              status: "ready",
              errorCode: null,
              fetchedAt: "2026-11-30T12:34:56.000Z",
            },
          },
        });
      },
    );
    await page.goto(`/library/${itemId}`);
    const preview = page.getByRole("region", { name: "Source preview" });
    await expect(
      preview.getByRole("heading", { name: "Stable fixture title" }),
    ).toBeVisible();
    await preview.getByRole("button", { name: "Refresh preview" }).click();
    await expect(
      preview.getByText("Compare with previous preview", { exact: true }),
    ).toBeVisible();
    await expect(preview).toContainText("Previously saved description.");
  } finally {
    if (itemId) await request.delete(`/api/library/${itemId}`);
    await sql.end();
  }
});
