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
  sourceId: "c".repeat(64),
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
        body: JSON.stringify({
          items: state === "kept" || state === "deferred" ? [] : [item],
        }),
      });
    });
    await page.route("**/api/movement/review/review-1/assistant", (route) => {
      if (route.request().method() === "GET")
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ turns: [] }),
        });
      return route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({
          request: {
            id: "assistant-request-1",
            question:
              "Summarize this Review item in three bullets and suggest one next step.",
          },
          run: { id: "summary-run-1", status: "queued" },
        }),
      });
    });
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
          preview: {
            status: "ready",
            excerpt: "A concise fixture preview.",
            contentSha256: "b".repeat(64),
          },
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
    const review = page.getByRole("region", { name: "Movement Review" });
    const heading = review.getByRole("heading", { level: 1 });
    await expect(heading).toHaveAccessibleName("Movement Review");
    await expect(heading).toHaveClass("sr-only");
    const filters = review.getByRole("navigation", {
      name: "Review list status",
    });
    await expect(filters).toBeVisible();
    await expect(filters.getByRole("button")).toHaveCount(3);
    await expect(filters.getByRole("button", { name: "Kept" })).toHaveCount(0);
    await expect(review.getByText("Copy an Obsidian list")).toHaveCount(0);
    await expect(
      review.getByTestId("movement-review").locator(":scope > :first-child"),
    ).toHaveAccessibleName("Review list status");
    await expect(
      filters.getByRole("button", { name: "Pending" }),
    ).toHaveAttribute("aria-current", "page");
    await expect(
      review.getByRole("link", { name: /back to (library|movement)/i }),
    ).toHaveCount(0);
    await expect(
      review.getByText(
        /a calm, one-at-a-time pass|one item at a time|decide what each imported record/i,
      ),
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Garden notes" }),
    ).toBeVisible();
    await expect(page.getByText("A concise fixture preview.")).toBeVisible();
    await expect(page.getByText("Open Obsidian source")).toHaveCount(0);
    await expect(page.getByText("Load embedded page")).toHaveCount(0);
    await expect(page.getByText("Reader", { exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Refresh approved reader" }),
    ).toHaveCount(0);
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

  test("loads a missing linked-page preview automatically", async ({
    page,
  }) => {
    const refreshRequests: Record<string, unknown>[] = [];
    await page.unroute("**/api/movement/review/review-1/reader");
    await page.route("**/api/movement/review/review-1/reader", (route) => {
      if (route.request().method() === "GET")
        return route.fulfill({
          json: {
            reader: {
              mode: "fallback",
              url: null,
              openUrl: "https://example.com/garden",
              fallbackUrl: "/library/content-1",
            },
            preview: { status: "missing", excerpt: null },
          },
        });
      refreshRequests.push(route.request().postDataJSON());
      return route.fulfill({
        json: {
          reader: {
            mode: "fallback",
            url: null,
            openUrl: "https://example.com/garden",
            fallbackUrl: "/library/content-1",
          },
          preview: {
            status: "ready",
            excerpt: "Text fetched from the linked page.",
            contentSha256: "d".repeat(64),
          },
        },
      });
    });
    await page.goto("/movement/review?item=review-1");
    await expect(
      page.getByText("Text fetched from the linked page."),
    ).toBeVisible();
    expect(refreshRequests[0]).toMatchObject({ action: "refresh" });
    expect(refreshRequests[0].requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i,
    );
  });

  test("generates a source-bound summary and shows the completed response", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 393, height: 844 });
    const checksum = "b".repeat(64);
    let historyCalls = 0;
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
    let submitted: Record<string, unknown> | null = null;
    await page.route("**/api/movement/review/review-1/assistant", (route) => {
      if (route.request().method() === "POST") {
        submitted = route.request().postDataJSON();
        return route.fulfill({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({
            request: {
              id: "assistant-request-1",
              question:
                "Summarize this Review item in three bullets and suggest one next step.",
            },
            run: { id: "summary-run-1", status: "queued" },
          }),
        });
      }
      historyCalls += 1;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          turns:
            historyCalls === 1
              ? []
              : [
                  {
                    run: { id: "summary-run-1", status: "completed" },
                    request: {
                      question:
                        "Summarize this Review item in three bullets and suggest one next step.",
                    },
                    artifact: {
                      body: "• The key point is clear. [source 1]\n• One detail needs review. [source 1]\n• Next, make a short task. [source 1] [Garden planting guide](https://example.com/garden-guide)",
                    },
                    createdAt: "2026-11-25T12:00:00.000Z",
                  },
                ],
        }),
      });
    });
    await page.goto("/movement/review");
    await expect(page.getByText("A concise fixture preview.")).toBeVisible();
    const button = page.getByRole("button", { name: "Generate summary" });
    await button.focus();
    await button.press("Enter");
    await expect
      .poll(() => submitted)
      .toMatchObject({
        question:
          "Summarize this Review item in three bullets and suggest one next step.",
        reviewReaderPreview: { contentSha256: checksum },
        preflightFingerprint: "a".repeat(64),
      });
    await expect(
      page.getByRole("region", { name: "Summary response" }),
    ).toContainText("The key point is clear.");
    await expect(
      page.getByRole("link", { name: "Garden planting guide" }),
    ).toHaveAttribute("target", "_blank");
    await expect(page.getByLabel("Question")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Ask assistant" }),
    ).toHaveCount(0);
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

  test("fails closed when the assistant preflight is unavailable", async ({
    page,
  }) => {
    await page.route(
      "**/api/movement/review/review-1/assistant/preflight",
      (route) =>
        route.fulfill({
          json: {
            preflight: {
              fingerprint: "a".repeat(64),
              destination: {
                available: false,
                name: "OpenCode Go",
                reason: "OpenCode Go is disconnected.",
              },
            },
          },
        }),
    );
    await page.goto("/movement/review");
    await page.getByRole("button", { name: "Generate summary" }).click();
    await expect(page.getByText("OpenCode Go is disconnected.")).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Summary response" }),
    ).toContainText("Your summary will appear here.");
    await expect(
      page.getByRole("button", { name: "Generate summary" }),
    ).toBeEnabled();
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

  test("keeps Keep and Defer actions without a Kept filter", async ({
    page,
  }) => {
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
    await expect(
      page
        .getByRole("navigation", { name: "Review list status" })
        .getByRole("button"),
    ).toHaveCount(3);
    await page.getByRole("button", { name: "Keep" }).click();
    await expect(
      page.getByRole("heading", { name: "Pending is clear" }),
    ).toBeVisible();
  });

  test("consumes a deep link once before switching lanes", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto("/movement/review?item=content-1");
    await expect(
      page.getByRole("heading", { name: "Garden notes" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Deferred", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Deferred is clear" }),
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

  test("keeps the next item visible and focused at narrow widths", async ({
    page,
    isMobile,
  }) => {
    const items = [
      item,
      {
        ...item,
        id: "review-2",
        title: "Second garden note",
        body: `https://example.invalid/${"garden".repeat(60)}`,
      },
      { ...item, id: "review-3", title: "Third garden note" },
    ];
    await page.route("**/api/movement/review?**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ items }),
      }),
    );

    for (const [width, reducedMotion] of [
      [320, "reduce"],
      [393, "no-preference"],
    ] as const) {
      await page.emulateMedia({ reducedMotion });
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/movement/review");
      const first = page.getByRole("heading", {
        name: "Garden notes",
        exact: true,
      });
      await expect(first).toBeVisible();
      await expect(first).not.toBeFocused();
      const next = page.getByRole("button", { name: "Next →", exact: true });
      const previous = page.getByRole("button", {
        name: "← Previous",
        exact: true,
      });
      await expect(previous).toBeDisabled();
      for (const button of [previous, next]) {
        const bounds = (await button.boundingBox())!;
        expect(bounds.width).toBeGreaterThanOrEqual(44);
        expect(bounds.height).toBeGreaterThanOrEqual(44);
      }

      if (isMobile) await next.tap();
      else await next.click();
      const second = page.getByRole("heading", { name: "Second garden note" });
      await expect(second).toBeFocused();
      await expect(second).toHaveAccessibleDescription("2 of 3");
      await expect(page.getByText("2 of 3", { exact: true })).toBeInViewport();
      const bounds = (await second.boundingBox())!;
      const top = (await page.getByRole("banner").boundingBox())!;
      const nav = (await page
        .getByRole("navigation", { name: "Main navigation" })
        .boundingBox())!;
      expect(bounds.y).toBeGreaterThanOrEqual(top.y + top.height);
      expect(bounds.y + bounds.height).toBeLessThan(nav.y);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);

      await next.press("Enter");
      const third = page.getByRole("heading", { name: "Third garden note" });
      await expect(third).toBeFocused();
      await expect(third).toHaveAccessibleDescription("3 of 3");
      await expect(next).toBeDisabled();
      await previous.press("Enter");
      await expect(second).toBeFocused();
    }
  });
});
