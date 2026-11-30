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

    await page.goto("/library");
    const navMore = page
      .locator("button[aria-expanded]:visible")
      .filter({ hasText: "More" });
    await expect(navMore).toHaveCount(1);
    await navMore.click();
    await page
      .locator(".more-panel:visible")
      .getByRole("button", { name: "Search", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Search" });
    await dialog.locator("details.search-filters-disclosure summary").click();
    const field = dialog.getByRole("textbox", {
      name: "Search your Library, projects, and quests",
    });
    await field.fill(key);
    await dialog.getByLabel("Type", { exact: true }).selectOption("link");
    await dialog.getByLabel("Tag", { exact: true }).fill(key);
    const archivedFilter = dialog.getByRole("checkbox", {
      name: "Include archived",
    });
    await archivedFilter.check();
    const group = dialog.getByRole("region", { name: "Library", exact: true });
    const all = dialog.getByRole("button", { name: "All Library matches" });
    await expect(all).toBeVisible();
    await expect(group.getByRole("link")).toHaveCount(10);
    const firstRow = group.getByRole("link").first();
    const wrong = (await firstRow.getAttribute("href"))!;
    await firstRow.click();
    await expect(page).toHaveURL(new RegExp(wrong + "$"));
    await page.goBack();
    await expect(field).toHaveValue(key);
    await expect(dialog.getByLabel("Type", { exact: true })).toHaveValue(
      "link",
    );
    await expect(dialog.getByLabel("Tag", { exact: true })).toHaveValue(key);
    await expect(archivedFilter).toBeChecked();
    await expect(
      dialog.locator("details.search-filters-disclosure"),
    ).toHaveAttribute("open", "");
    await expect(
      dialog.locator("details.search-filters-disclosure summary"),
    ).toContainText("3 active");
    await expect(group.locator(`a[href="${wrong}"]`)).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(group.getByRole("link").nth(1)).toBeFocused();
    await all.click();
    await expect(group.getByRole("link")).toHaveCount(25);
    const more = dialog.getByRole("button", {
      name: "Load more Library matches",
    });
    await page.route("**/api/library/cards?*", async (route) => {
      if (new URL(route.request().url()).searchParams.has("cursor"))
        await route.fulfill({
          status: 503,
          json: { error: "Fixture failure" },
        });
      else await route.continue();
    });
    await more.click();
    await expect(dialog.getByRole("alert")).toContainText(
      "could not be loaded",
    );
    await expect(group.getByRole("link")).toHaveCount(25);
    await page.unroute("**/api/library/cards?*");
    await dialog.getByRole("button", { name: "Retry Library matches" }).click();
    const target = group.locator(`a[href="/library/${old}"]`);
    await expect(group.getByRole("link")).toHaveCount(27);
    await target.click();
    await expect(page).toHaveURL(new RegExp(`/library/${old}$`));
    expect(page.url()).not.toContain(key);
    await page.goBack();
    await expect(target).toBeFocused();
    await expect(group.getByRole("link")).toHaveCount(27);
    if (testInfo.project.name === "phone") {
      expect(
        await dialog.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBeTruthy();
      await page.screenshot({
        path: testInfo.outputPath("library-search-return-320.png"),
      });
      await page.setViewportSize({ width: 393, height: 844 });
      await expect(target).toBeFocused();
      expect(
        await dialog.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBeTruthy();
    }
    await page.screenshot({
      path: testInfo.outputPath("library-search-return.png"),
    });
    await target.click();
    await page.getByRole("button", { name: "Make task" }).click();
    let conversion = page.getByRole("dialog", { name: "Make task" });
    await conversion.getByRole("button", { name: "Cancel" }).click();
    await expect(conversion).toBeHidden();
    await expect(page.getByRole("button", { name: "Make task" })).toBeFocused();
    await page.getByRole("button", { name: "Make task" }).click();
    conversion = page.getByRole("dialog", { name: "Make task" });
    await expect(
      conversion.getByRole("combobox", { name: "Project", exact: true }),
    ).toHaveValue("");
    await expect(conversion.locator(`a[href="/library/${old}"]`)).toBeVisible();
    await conversion
      .getByLabel("Title")
      .fill(`Compare mounting options ${key}`);
    await conversion.getByRole("button", { name: "Create task" }).click();
    await expect(page).toHaveURL(new RegExp(`/library/${old}$`));
    const taskPath = await page
      .getByRole("status")
      .filter({ hasText: "Task created" })
      .getByRole("link", { name: "Open task" })
      .getAttribute("href");
    if (!taskPath) throw new Error("Created task link was not rendered.");
    expect(taskPath).toMatch(/^\/tasks\/[a-f0-9-]+$/);
    await page.goto(`/library/${old}`);
    const link = page.getByRole("link", {
      name: `Compare mounting options ${key}`,
    });
    await page.reload();
    await expect(
      page.getByRole("link", { name: "Open original URL" }),
    ).toHaveAttribute("href", url);
    await expect(
      page.getByRole("heading", { name: `${key} lantern index`, level: 1 }),
    ).toBeVisible();
    await expect(link).toHaveAttribute("href", taskPath);
    const tasks = (await (await request.get("/api/quests")).json()).quests as {
      sourceItemId: string;
      status: string;
    }[];
    expect(tasks.filter((task) => task.sourceItemId === old)).toMatchObject([
      { status: "ready" },
    ]);
  } finally {
    await sql.end();
  }
});
