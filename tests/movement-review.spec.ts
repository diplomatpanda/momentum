import { expect, test } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";

const item = {
  id: "review-1",
  title: "Garden notes",
  body: "A small note to turn into a task.",
  kind: "note",
  state: "pending",
  contentItemId: "content-1",
  version: 1,
  sourcePath: "Projects/Garden.md",
  sourceFamily: "projects",
  originalUrl: "https://example.com/garden",
  embedAllowed: false,
};

test.describe("Movement review", () => {
  test.beforeEach(async ({ page }) => {
    await page.route("**/api/movement/review?**", (route) => {
      const state = new URL(route.request().url()).searchParams.get("state");
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ items: state === "kept" ? [] : [item] }),
      });
    });
    await page.route("**/api/movement/review/review-1/assistant", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ history: [] }),
      }),
    );
    await page.route("**/api/movement/review/review-1/reader", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          reader: {
            mode: "fallback",
            url: null,
            openUrl: "https://example.com/garden",
            fallbackUrl: "/library/content-1",
          },
          preview: null,
        }),
      }),
    );
    await page.route("**/api/movement/review/review-1/preview", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          preview: {
            title: "Task preview",
            description: "Create a task from this note.",
            token: "preview-1",
          },
        }),
      }),
    );
  });

  test("keeps one item review and conversion behind confirmation", async ({
    page,
  }) => {
    await page.goto("/movement/review?item=review-1");
    await expect(
      page.getByRole("heading", { name: "Review list" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Garden notes" }),
    ).toBeVisible();
    await expect(page.getByText("Open original in a new tab")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Refresh approved reader" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Make task" }).click();
    await expect(
      page.getByRole("heading", { name: "Demo task preview" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: /make task:/i }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Confirm task" }),
    ).toBeVisible();
  });

  test("supports keyboard-friendly assistant preflight and no overflow on mobile", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 393, height: 844 });
    await page.route(
      "**/api/movement/review/review-1/assistant/preflight",
      (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            preflight: {
              fingerprint: "a".repeat(64),
              destination: {
                available: true,
                name: "OpenCode Go",
                external: true,
              },
            },
            disclosure: {
              destination: {
                available: true,
                name: "OpenCode Go",
                external: true,
              },
            },
          }),
        }),
    );
    await page.goto("/movement/review");
    await page.getByLabel("Question").fill("What is the useful next step?");
    await page.getByRole("button", { name: "Check question" }).click();
    await expect(
      page.getByText("Ready to send the reviewed context."),
    ).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth + 1,
        ),
      )
      .toBe(true);
    const scan = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa"])
      .analyze();
    expect(scan.violations.map(({ id }) => id)).toEqual([]);
  });

  test("requires a fresh disclosure after adding a Reader excerpt", async ({
    page,
  }) => {
    const checksum = "b".repeat(64);
    await page.route("**/api/movement/review/review-1/reader", (route) =>
      route.fulfill({
        json: {
          reader: {
            mode: "fallback",
            url: null,
            openUrl: item.originalUrl,
            fallbackUrl: "/library/content-1",
          },
          preview: {
            status: "ready",
            excerpt: "A short fixture excerpt.",
            contentSha256: checksum,
          },
        },
      }),
    );
    await page.route(
      "**/api/movement/review/review-1/assistant/preflight",
      (route) =>
        route.fulfill({
          json: {
            preflight: {
              fingerprint: "a".repeat(64),
              destination: { name: "OpenCode Go", available: true },
            },
            disclosure: {
              destination: { name: "OpenCode Go", available: true },
            },
          },
        }),
    );
    await page.goto("/movement/review");
    await page.getByLabel("Question").fill("Summarize this item.");
    const checked = page.getByRole("button", { name: "Check question" });
    const ask = page.getByRole("button", { name: "Ask assistant" });
    await checked.click();
    await expect(ask).toBeEnabled();
    await page
      .getByRole("checkbox", { name: "Include the Reader excerpt" })
      .check();
    await expect(ask).toBeDisabled();
    const nextCheck = page.waitForRequest(
      "**/api/movement/review/review-1/assistant/preflight",
    );
    await checked.click();
    expect((await nextCheck).postDataJSON().reviewReaderPreview).toEqual({
      contentSha256: checksum,
    });
    await expect(
      page.getByText("The Reader excerpt shown above"),
    ).toBeVisible();
    await expect(ask).toBeEnabled();
  });

  test("archives with an undo path", async ({ page }) => {
    await page.route("**/api/movement/review/review-1/actions", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ state: "deleted", action: "delete" }),
      }),
    );
    await page.route("**/api/movement/review/review-1/restore", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ state: "pending", action: "restore" }),
      }),
    );
    await page.route("**/api/movement/review?**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ items: [item] }),
      }),
    );
    await page.route("**/api/movement/review/review-1", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ item: { ...item, version: 2 } }),
      }),
    );
    await page.goto("/movement/review");
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(
      page.getByText(
        "Restore is available before the 30-day retention window.",
      ),
    ).toBeVisible();
    await page.getByRole("button", { name: "Undo archive" }).click();
    await expect(page.getByText("Restored to the review list.")).toBeVisible();
  });

  test("offers Keep and Defer lanes", async ({ page }) => {
    await page.route("**/api/movement/review/review-1/actions", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ state: "kept", action: "keep" }),
      }),
    );
    await page.goto("/movement/review");
    await expect(page.getByRole("button", { name: "Keep" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Defer", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Keep" }).click();
    await page.getByRole("button", { name: "Kept" }).click();
    await expect(
      page.getByRole("heading", { name: "Kept is clear" }),
    ).toBeVisible();
  });

  test("consumes a deep link once before switching lanes", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto("/movement/review?item=content-1");
    await expect(
      page.getByRole("heading", { name: "Garden notes" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Kept", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Kept is clear" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Garden notes" }),
    ).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth + 1,
        ),
      )
      .toBe(true);
  });
});
