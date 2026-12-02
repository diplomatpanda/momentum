import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import postgres from "postgres";
import type { LibraryCardPage } from "../lib/library-cards";
import { isLocalTestTarget } from "./local-test-target";

test("finds an older link after returning to a capped search", async ({
  page,
  request,
  baseURL,
}, testInfo) => {
  const database = process.env.TEST_DATABASE_URL;
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !database ||
      database !== process.env.DATABASE_URL,
    "Use a disposable local database.",
  );
  const sql = postgres(database!, { max: 1 });
  const key = `cedar-${randomUUID().slice(0, 8)}`;
  const old = randomUUID();
  const archived = randomUUID();
  const url = `https://fieldnotes.example.test/${key}/lantern-index`;
  const width = testInfo.project.name === "phone" ? 320 : 1366;
  await page.setViewportSize({ width, height: width === 320 ? 740 : 900 });
  try {
    await sql.begin(async (tx) => {
      for (let index = 0; index < 25; index++) {
        const title = `${key} candidate ${index}`;
        await tx`INSERT INTO content_items
          (id, request_id, kind, title, body, original_url, tags, captured_at, created_at, updated_at)
          VALUES (${randomUUID()}, ${randomUUID()}, 'Link', ${title}, ${title}, ${`https://example.test/${key}/${index}`},
            ARRAY[${key}], now(), now(), '2026-10-08T12:00:00.000456Z')`;
      }
      await tx`INSERT INTO content_items
        (id, request_id, kind, title, body, original_url, tags, status, captured_at, created_at, updated_at)
        VALUES
        (${old}, ${randomUUID()}, 'Link', ${`${key} lantern index`}, ${url}, ${url}, ARRAY[${key}], 'active',
          '2026-10-01', '2026-10-01', '2026-10-01'),
        (${archived}, ${randomUUID()}, 'Link', ${`${key} archived`}, 'archived body', null, ARRAY[${key}], 'archived',
          '2026-10-08', '2026-10-08', '2026-10-08T12:00:00.000455Z')`;
    });

    const params = { q: key, kind: "link", tag: key, status: "all" };
    const firstResponse = await request.get("/api/library/cards", { params });
    expect(firstResponse.ok()).toBeTruthy();
    const first = (await firstResponse.json()) as LibraryCardPage;
    expect(first.items).toHaveLength(25);
    expect(first.items[0]).not.toHaveProperty("body");
    expect(first.nextCursor).toBeTruthy();
    const second = await request.get("/api/library/cards", {
      params: { ...params, cursor: first.nextCursor! },
    });
    expect(second.ok()).toBeTruthy();
    expect(
      ((await second.json()) as LibraryCardPage).items.map((item) => item.id),
    ).toEqual([archived, old]);
    expect(
      (
        await request.get("/api/library/cards", {
          params: { ...params, status: "active", cursor: first.nextCursor! },
        })
      ).status(),
    ).toBe(400);

    const searchPath =
      "/library?" +
      new URLSearchParams({
        q: key,
        tag: key,
        subtype: "link",
      });
    const oldLink = page.locator(`a[href="/library/${old}"]`);
    await page.goto(searchPath);
    await expect(oldLink).toHaveCount(0);
    await page.getByRole("button", { name: "Load more" }).click();
    await oldLink.click();
    await expect(page).toHaveURL(new RegExp(`/library/${old}$`));
    await expect(
      page.getByRole("link", { name: "Open original URL" }),
    ).toHaveAttribute("href", url);
    await expect(
      page.getByRole("heading", { name: `${key} lantern index`, level: 1 }),
    ).toBeVisible();
    const back = page.getByRole("link", { name: "Back to Library" });
    await expect(back).toHaveAttribute("href", searchPath);
    await back.click();
    await expect(page).toHaveURL(searchPath);
    await expect(oldLink).toBeVisible();
  } finally {
    await sql`DELETE FROM content_items WHERE tags @> ARRAY[${key}]`;
    await sql.end();
  }
});
