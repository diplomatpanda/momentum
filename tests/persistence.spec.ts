import { isLocalTestTarget } from "./local-test-target";
import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { randomUUID } from "node:crypto";

const saveScratchButtonName = /^Save to Scratch(?: \(Ctrl\/Cmd\+Enter\))?$/;

test.beforeEach(async ({ baseURL }) => {
  test.skip(
    !isLocalTestTarget(baseURL),
    "Run write and failure tests on a disposable local database.",
  );
});

test("a capture keeps its exact source across browsers, reload and Undo", async ({
  page,
  browser,
  baseURL,
  request,
}) => {
  const source =
    "https://EXAMPLE.test/reading/" +
    randomUUID() +
    "field-notes".repeat(35) +
    "/%2f?source=Field%20Notes";
  const text = "  " + source + "  ";
  const context = "  Reference for the next Library review  ";
  await page.goto("/crew");
  await page
    .getByRole("button", { name: "Capture", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("#capture-input").fill(text);
  await dialog.locator("#capture-context").fill(context);
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/library",
  );
  await dialog.getByRole("button", { name: saveScratchButtonName }).click();
  const { item } = await (await saved).json();
  await expect(
    page.getByRole("button", { name: "Undo", exact: true }),
  ).toBeVisible();
  expect(item.body).toBe(text);
  expect(item.originalUrl).toBe(source);
  expect(item.userComment).toBe(context);

  const other = await browser.newContext({
    baseURL,
    viewport: { width: 1366, height: 900 },
  });
  try {
    const desktop = await other.newPage();
    await desktop.goto("/library");
    const detailPath = "/library/" + item.id;
    await desktop.locator('main a[href="' + detailPath + '"]').click();
    await expect(desktop).toHaveURL(new RegExp(detailPath + "$"));
    await desktop.reload();
    await expect(
      desktop.getByRole("heading", { name: item.title, exact: true, level: 1 }),
    ).toBeVisible();
    await expect(desktop.locator(".crumb")).toContainText(
      "Library / Saved item",
    );
    await expect(desktop.locator(".demo-note")).toHaveCount(0);
    const renderedBody = await desktop.locator(".capture-raw").textContent();
    expect(renderedBody?.replace(/\r?\n$/, "")).toBe(text);
    for (const width of [320, 393, 768, 1024, 1440]) {
      await desktop.setViewportSize({ width, height: 900 });
      expect(
        await desktop.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    }
    await expect(
      desktop.getByText(context.trim(), { exact: true }),
    ).toBeVisible();
    const results = await new AxeBuilder({ page: desktop })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(results.violations.map((v) => v.id)).toEqual([]);
    await desktop.setViewportSize({ width: 320, height: 844 });
    await desktop.keyboard.press("Control+k");
    const search = desktop.getByRole("dialog");
    await search.locator("#search-input").fill(source);
    await expect(search.locator('a[href="' + detailPath + '"]')).toBeVisible();
    expect(
      await search
        .locator(".search-results")
        .evaluate((results) => results.scrollWidth <= results.clientWidth + 1),
    ).toBe(true);
    await search
      .locator("#search-input")
      .fill("Field Notes query with no match " + item.id);
    await expect(search.getByText("Nothing matched.")).toBeVisible();
    await search.locator("#search-input").fill(source);
    await search.locator('a[href="' + detailPath + '"]').click();
    await expect(desktop.getByRole("dialog")).toHaveCount(0);
    await expect(desktop).toHaveURL(new RegExp(detailPath + "$"));
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect
      .poll(
        async () =>
          (
            await (
              await request.get("/api/library", { params: { q: source } })
            ).json()
          ).items.length,
      )
      .toBe(0);
    await desktop.goto("/library?status=archived");
    await expect(
      desktop.locator('main a[href="' + detailPath + '"]'),
    ).toBeVisible();
  } finally {
    await other.close();
  }
});

test("replay after a lost Quick Capture response saves one item", async ({
  page,
  request,
}) => {
  const text = "Lost response walkthrough " + randomUUID();
  const requests: string[] = [];
  await page.route("**/api/library", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    requests.push(route.request().postDataJSON().requestId);
    if (requests.length === 1) {
      const committed = await route.fetch();
      expect(committed.ok()).toBeTruthy();
      return route.abort("failed");
    }
    return route.continue();
  });
  await page.goto("/");
  await page
    .getByRole("button", { name: "Capture", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("#capture-input").fill(text);
  await dialog.getByRole("button", { name: saveScratchButtonName }).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByRole("status").filter({ hasText: "Queued on this device" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Undo", exact: true }),
  ).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(
    page.getByRole("button", { name: "Undo", exact: true }),
  ).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(requests[0]).toBeTruthy();
  expect(requests[1]).toBe(requests[0]);
  const result = await (
    await request.get("/api/library", { params: { q: text } })
  ).json();
  expect(result.items).toHaveLength(1);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
});
