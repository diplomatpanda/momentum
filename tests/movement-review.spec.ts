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
    expect(
      Number.parseFloat(
        await filters.evaluate(
          (element) => getComputedStyle(element).marginTop,
        ),
      ),
    ).toBeLessThan(0);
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
    const card = page.locator(".movement-review-card");
    await expect(card.locator(".status-pill")).toHaveText("Pending");
    await expect(card.locator(".item-kind")).toHaveCount(0);
    const titleFontSize = await page
      .getByRole("heading", { name: "Garden notes" })
      .evaluate((element) =>
        Number.parseFloat(getComputedStyle(element).fontSize),
      );
    expect(titleFontSize).toBeLessThan(26);
    const rails = page.locator(".movement-review-sticky-rails");
    expect(
      await rails.evaluate((element) => getComputedStyle(element).position),
    ).toBe("sticky");
    const bottomNav = await page.locator(".bottom-nav").boundingBox();
    if (bottomNav) {
      const railBounds = (await rails.boundingBox())!;
      expect(bottomNav.y - (railBounds.y + railBounds.height)).toBeLessThan(12);
    }
    const actionRail = rails.getByRole("group", { name: "Review actions" });
    await expect(actionRail.getByRole("button", { name: "Keep" })).toHaveCount(
      0,
    );
    await expect(
      actionRail.getByRole("button", { name: "Defer" }),
    ).toBeVisible();
    for (const name of ["Note", "Task", "Project"]) {
      await expect(
        actionRail.getByRole("button", { name, exact: true }),
      ).toBeVisible();
      await expect(
        actionRail.getByRole("button", { name: `Make ${name.toLowerCase()}` }),
      ).toHaveCount(0);
    }
    await expect(review.getByText(/\d+ waiting/)).toHaveCount(0);
    await expect(review.locator("#review-item-position")).toHaveText("1 of 1");
    for (const width of [320, 393]) {
      await page.setViewportSize({ width, height: 844 });
      const layout = await actionRail.evaluate((rail) => {
        const buttons = Array.from(rail.querySelectorAll("button"));
        return {
          tops: buttons.map((button) =>
            Math.round(button.getBoundingClientRect().top),
          ),
          fits: rail.scrollWidth <= rail.clientWidth,
          documentFits:
            document.documentElement.scrollWidth <= window.innerWidth + 1,
          allVisible: buttons.every(
            (button) => button.getBoundingClientRect().width >= 44,
          ),
        };
      });
      expect(new Set(layout.tops).size).toBe(1);
      expect(layout.fits).toBe(true);
      expect(layout.documentFits).toBe(true);
      expect(layout.allVisible).toBe(true);
    }
    await expect(
      rails.getByRole("navigation", { name: "Review item pagination" }),
    ).toBeVisible();
    await expect(page.getByText("A concise fixture preview.")).toBeVisible();
    await expect(page.getByText("Open Obsidian source")).toHaveCount(0);
    await expect(page.getByText("Load embedded page")).toHaveCount(0);
    await expect(page.getByText("Reader", { exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Refresh approved reader" }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Task", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Demo task preview" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: /make task:/i }),
    ).toBeVisible();
    await expect(page.getByText("Title", { exact: true }).last()).toBeVisible();
    await expect(
      page.getByRole("definition").filter({ hasText: "Garden notes" }),
    ).toBeVisible();
    await expect(page.getByText("A concise fixture preview.")).toBeVisible();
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

  test("keeps the review page focused on the item without assistant controls", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 393, height: 844 });
    const assistantRequests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/movement/review/review-1/assistant"))
        assistantRequests.push(request.url());
    });

    await page.goto("/movement/review?item=review-1");
    await expect(
      page.getByRole("heading", { name: "Garden notes" }),
    ).toBeVisible();
    await expect(page.getByText("A concise fixture preview.")).toBeVisible();
    await expect(page.getByText("Movement assistant")).toHaveCount(0);
    await expect(
      page
        .getByRole("article", { name: "Garden notes" })
        .getByRole("button", { name: /summary|assistant/i }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("region", { name: "Summary response" }),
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
    expect(assistantRequests).toEqual([]);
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
    const nextItem = { ...item, id: "review-2", title: "Next garden note" };
    await page.route("**/api/movement/review/review-2/reader", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          reader: {
            mode: "fallback",
            url: null,
            openUrl: null,
            fallbackUrl: "/library/content-1",
          },
          preview: { status: "missing", excerpt: null },
        }),
      }),
    );
    await page.route("**/api/movement/review?**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ items: [item, nextItem] }),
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
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(page.getByText("Next garden note")).toBeVisible();
    const toast = page.locator(".success-toast");
    const completion = page.locator('span.sr-only[role="status"]');
    await expect(toast).toBeVisible();
    await expect(completion).toHaveText("Archived.");
    await expect(completion).toHaveClass("sr-only");
    const actionRail = page.getByRole("group", { name: "Review actions" });
    await expect(
      actionRail.getByRole("button", { name: "Undo archive" }),
    ).toBeVisible();
    await expect(actionRail.getByRole("button")).toHaveCount(6);
    for (const width of [320, 393]) {
      await page.setViewportSize({ width, height: 844 });
      const actionRows = await actionRail
        .locator(":scope > button")
        .evaluateAll((buttons) =>
          buttons.map((button) =>
            Math.round(button.getBoundingClientRect().top),
          ),
        );
      expect(new Set(actionRows).size).toBe(1);
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth + 1,
          ),
        )
        .toBe(true);
    }
    await expect(toast).toHaveCount(0);
    await expect(
      actionRail.getByRole("button", { name: "Undo archive" }),
    ).toBeVisible();
    await actionRail.getByRole("button", { name: "Undo archive" }).click();
    await expect(page.getByText("Garden notes")).toBeVisible();
    await expect(toast).toBeVisible();
    await expect(completion).toHaveText("Restored.");
  });

  test("omits Keep while retaining Defer and three status filters", async ({
    page,
  }) => {
    await page.route("**/api/movement/review/review-1/actions", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ state: "deferred", action: "defer" }),
      }),
    );
    await page.goto("/movement/review");
    await expect(page.getByRole("button", { name: "Keep" })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Defer", exact: true }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("navigation", { name: "Review list status" })
        .getByRole("button"),
    ).toHaveCount(3);
    await page.getByRole("button", { name: "Defer", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Pending is clear" }),
    ).toBeVisible();
  });

  test("keeps Undo available for the final active item after the toast", async ({
    page,
  }) => {
    await page.route("**/api/movement/review/review-1/actions", (route) =>
      route.fulfill({ json: { state: "deleted", action: "delete" } }),
    );
    await page.route("**/api/movement/review/review-1", (route) =>
      route.fulfill({ json: { item: { ...item, version: 2 } } }),
    );
    await page.route("**/api/movement/review/review-1/restore", (route) =>
      route.fulfill({ json: { state: "pending", action: "restore" } }),
    );
    await page.goto("/movement/review");
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Pending is clear" }),
    ).toBeVisible();
    await expect(page.getByText("Archived.", { exact: true })).toHaveAttribute(
      "role",
      "status",
    );
    await expect(page.locator(".success-toast")).toHaveCount(0);
    await page.getByRole("button", { name: "Undo archive" }).click();
    await expect(page.getByRole("heading", { name: item.title })).toBeVisible();
  });

  test("keeps the selected second item after deferred and archived lane hydration", async ({
    page,
  }) => {
    const lanes = {
      deferred: {
        first: {
          ...item,
          id: "deferred-first",
          contentItemId: "deferred-content-first",
          title: "Deferred first note",
          state: "deferred" as const,
          originalUrl: "https://example.com/deferred-first",
        },
        second: {
          ...item,
          id: "deferred-second",
          contentItemId: "deferred-content-second",
          title: "Deferred second note",
          state: "deferred" as const,
          originalUrl: "https://example.com/deferred-second",
        },
      },
      deleted: {
        first: {
          ...item,
          id: "archived-first",
          contentItemId: "archived-content-first",
          title: "Archived first note",
          state: "deleted" as const,
          originalUrl: "https://example.com/archived-first",
        },
        second: {
          ...item,
          id: "archived-second",
          contentItemId: "archived-content-second",
          title: "Archived second note",
          state: "deleted" as const,
          originalUrl: "https://example.com/archived-second",
        },
      },
    };

    for (const [lane, records] of Object.entries(lanes) as Array<
      [keyof typeof lanes, (typeof lanes)[keyof typeof lanes]]
    >) {
      const requests: Array<{
        id: string;
        action: string;
        method: string;
        url: string;
      }> = [];
      const list = [records.first, records.second];
      await page.route("**/api/movement/review?**", (route) => {
        const params = new URL(route.request().url()).searchParams;
        const requestedState = params.get("state");
        return route.fulfill({
          json: {
            // The item-scoped request and the follow-up lane request both
            // return the same ordered pair, as the real API does.
            items: requestedState && requestedState !== lane ? [] : list,
          },
        });
      });
      await page.route("**/api/movement/review/**/reader", (route) =>
        route.fulfill({
          json: {
            reader: {
              mode: "fallback",
              url: null,
              openUrl: null,
              fallbackUrl: "/library/unused",
            },
            preview: { status: "missing", excerpt: null },
          },
        }),
      );
      await page.route("**/api/movement/review/**/actions", async (route) => {
        const id =
          route.request().url().split("/movement/review/")[1]?.split("/")[0] ??
          "";
        const body = route.request().postDataJSON() as { action?: string };
        requests.push({
          id,
          action: body.action ?? "",
          method: route.request().method(),
          url: route.request().url(),
        });
        return route.fulfill({ json: { state: "deleted", action: "delete" } });
      });
      await page.route("**/api/movement/review/**", async (route) => {
        const suffix =
          route.request().url().split("/movement/review/")[1] ?? "";
        const id = suffix.split("/")[0] ?? "";
        if (suffix.endsWith("/reader") || suffix.endsWith("/actions"))
          return route.fallback();
        if (suffix === records.second.id && route.request().method() === "GET")
          return route.fulfill({ json: { item: records.second } });
        if (!suffix.endsWith("/restore")) return route.fallback();
        requests.push({
          id,
          action: "restore",
          method: route.request().method(),
          url: route.request().url(),
        });
        return route.fulfill({ json: { state: "pending", action: "restore" } });
      });

      const firstUrl = `/movement/review?item=${records.first.id}`;
      const secondUrl = `/movement/review?item=${records.second.id}`;
      await page.goto(firstUrl);
      await expect(
        page.getByRole("heading", { name: records.first.title }),
      ).toBeVisible();
      await page.goto(secondUrl);
      await expect(page).toHaveURL(
        new RegExp(`${secondUrl.replace("?", "\\?")}$`),
      );
      await expect(
        page.getByRole("heading", { name: records.second.title }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: records.first.title }),
      ).toHaveCount(0);
      await expect(page.locator("#review-item-position")).toHaveText("2 of 2");
      await expect(
        page.getByRole("heading", { name: records.second.title }),
      ).toHaveAccessibleDescription("2 of 2");

      await page.goBack();
      await expect(page).toHaveURL(
        new RegExp(`${firstUrl.replace("?", "\\?")}$`),
      );
      await expect(
        page.getByRole("heading", { name: records.first.title }),
      ).toBeVisible();
      await page.goForward();
      await expect(page).toHaveURL(
        new RegExp(`${secondUrl.replace("?", "\\?")}$`),
      );
      await expect(
        page.getByRole("heading", { name: records.second.title }),
      ).toBeVisible();
      await expect(page.locator("#review-item-position")).toHaveText("2 of 2");

      await page.reload();
      await expect(page).toHaveURL(
        new RegExp(`${secondUrl.replace("?", "\\?")}$`),
      );
      await expect(
        page.getByRole("heading", { name: records.second.title }),
      ).toBeVisible();
      await expect(page.locator("#review-item-position")).toHaveText("2 of 2");

      const actionName = lane === "deleted" ? "Restore" : "Archive";
      await page.getByRole("button", { name: actionName, exact: true }).click();
      await expect.poll(() => requests.length).toBeGreaterThan(0);
      expect(requests.at(-1)).toMatchObject({
        id: records.second.id,
        action: lane === "deleted" ? "restore" : "delete",
        method: "POST",
      });
      expect(requests.some(({ id }) => id === records.first.id)).toBe(false);
    }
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

  test("locks the selected card while a decision is saving", async ({
    page,
  }) => {
    const second = { ...item, id: "review-2", title: "Second garden note" };
    await page.route("**/api/movement/review?**", (route) =>
      route.fulfill({ json: { items: [item, second] } }),
    );
    let finish!: () => void;
    const response = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let writes = 0;
    await page.route(
      "**/api/movement/review/review-1/actions",
      async (route) => {
        writes++;
        await response;
        await route.fulfill({ json: { state: "deferred" } });
      },
    );
    await page.goto("/movement/review");
    const defer = page.getByRole("button", { name: "Defer", exact: true });
    try {
      await defer.click();
      await expect(defer).toBeDisabled();
      await expect(page.getByRole("button", { name: "Next →" })).toBeDisabled();
      await expect(
        page.getByRole("button", { name: "Deferred" }),
      ).toBeDisabled();
      expect(writes).toBe(1);
    } finally {
      finish();
    }
    await expect(
      page.getByRole("heading", { name: second.title }),
    ).toBeVisible();
    await expect(defer).toBeEnabled();
  });

  test("keeps the next item visible and focused at narrow widths", async ({
    page,
    isMobile,
  }) => {
    await page.addInitScript(() => {
      sessionStorage.removeItem("momentum:movement-review-current");
    });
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
      [768, "no-preference"],
      [1024, "no-preference"],
      [1440, "no-preference"],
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
      const rails = page.locator(".movement-review-sticky-rails");
      expect(
        await rails.evaluate((element) => getComputedStyle(element).position),
      ).toBe("sticky");
      const bounds = (await second.boundingBox())!;
      const top = (await page.getByRole("banner").boundingBox())!;
      const nav = await page.locator(".bottom-nav").boundingBox();
      const railBounds = (await rails.boundingBox())!;
      expect(bounds.y).toBeGreaterThanOrEqual(top.y + top.height);
      if (width <= 1099) {
        expect(nav).not.toBeNull();
        expect(railBounds.y + railBounds.height).toBeLessThanOrEqual(
          nav!.y + 1,
        );
        expect(bounds.y + bounds.height).toBeLessThan(nav!.y);
      } else {
        expect(nav).toBeNull();
        expect(railBounds.y + railBounds.height).toBeLessThanOrEqual(844);
        expect(bounds.y + bounds.height).toBeLessThanOrEqual(844);
      }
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
