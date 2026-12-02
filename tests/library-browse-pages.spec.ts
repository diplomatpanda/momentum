import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

type Card = {
  id: string;
  title: string;
  kind: "Note" | "Link" | "Review";
  status: "active" | "archived";
  updatedAt: string;
  excerpt: string;
  tags: string[];
};

function card(id: string, kind: Card["kind"] = "Note"): Card {
  return {
    id,
    title: `Saved ${id}`,
    kind,
    status: "active",
    updatedAt: new Date(0).toISOString(),
    excerpt: "A bounded saved excerpt.",
    tags: [],
  };
}

test.describe("bounded saved Library browse", () => {
  test("loads more on demand and returns to a card beyond the first page", async ({
    page,
    request,
    baseURL,
  }) => {
    test.skip(!isLocalTestTarget(baseURL), "Use a disposable local database.");
    const response = await request.post("/api/library", {
      data: { text: "Saved 26", requestId: crypto.randomUUID() },
    });
    expect(response.status()).toBe(201);
    const { item } = await response.json();
    const requests: URL[] = [];
    const unbounded: URL[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname === "/api/library" && request.method() === "GET")
        unbounded.push(url);
    });
    let failNextPage = true;
    await page.route("**/api/library/cards**", async (route) => {
      const url = new URL(route.request().url());
      requests.push(url);
      const cursor = url.searchParams.get("cursor");
      if (cursor && failNextPage) {
        failNextPage = false;
        return route.fulfill({
          status: 503,
          json: { error: "Synthetic failure" },
        });
      }
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          items: cursor
            ? [{ ...card("26"), id: item.id }]
            : Array.from({ length: 25 }, (_, i) => card(String(i + 1))),
          nextCursor: cursor ? null : "page-2",
        }),
      });
    });

    try {
      await page.goto("/library");
      await expect(
        page.getByRole("heading", { name: "Saved 1", exact: true }),
      ).toBeVisible();
      expect(requests).toHaveLength(1);
      expect(requests[0].searchParams.get("status")).toBe("active");
      await expect(
        page.getByRole("button", { name: "Load more" }),
      ).toBeVisible();

      await page.getByRole("button", { name: "Load more" }).click();
      await expect(
        page.getByRole("button", { name: "Retry loading more" }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Saved 1", exact: true }),
      ).toBeVisible();
      await page.getByRole("button", { name: "Retry loading more" }).click();
      await expect(
        page.getByRole("heading", { name: "Saved 26" }),
      ).toBeVisible();
      expect(requests.map((url) => url.searchParams.get("cursor"))).toEqual([
        null,
        "page-2",
        "page-2",
      ]);

      const detailPath = `/library/${item.id}`;
      const cardLink = page.locator(`a[href="${detailPath}"]`);
      await cardLink.click();
      await expect(page).toHaveURL(new RegExp(detailPath + "$"));
      await expect(
        page.getByRole("heading", { name: "Saved 26", level: 1 }),
      ).toBeVisible();
      await page.goBack();
      await expect(cardLink).toBeFocused();
      expect(unbounded).toHaveLength(0);
    } finally {
      await request.delete(`/api/library/${item.id}`);
    }
  });

  test("uses server filters for Library tabs", async ({ page }) => {
    const requests: URL[] = [];
    await page.route("**/api/library/cards**", async (route) => {
      const url = new URL(route.request().url());
      requests.push(url);
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ items: [], nextCursor: null }),
      });
    });

    await page.goto("/library");
    await expect(page.getByRole("tab", { name: "Notes" })).toHaveCount(0);
    await page.goto("/library?view=notes");
    await expect(page).toHaveURL(/view=notes/);
    await expect(
      page.getByRole("navigation", { name: "Library views" }),
    ).toBeVisible();
    await expect
      .poll(() =>
        requests.some(
          (url) =>
            url.searchParams.get("kind") === "note" &&
            url.searchParams.get("status") === "active",
        ),
      )
      .toBe(true);
    await page.goto("/library?view=review");
    await expect(page.getByRole("tab", { name: "Review items" })).toBeVisible();
    await expect(page).toHaveURL(/view=review/);
    await expect
      .poll(() =>
        requests.some(
          (url) =>
            url.searchParams.get("kind") === "review" &&
            url.searchParams.get("status") === "active",
        ),
      )
      .toBe(true);
    await page.getByRole("tab", { name: "Archived" }).click();
    await expect(page).toHaveURL(/status=archived/);
    await expect
      .poll(() =>
        requests.some(
          (url) =>
            url.searchParams.get("kind") === null &&
            url.searchParams.get("status") === "archived",
        ),
      )
      .toBe(true);
  });

  test("keeps preview cards compact with the reduced grid gap", async ({
    page,
  }) => {
    await page.route("**/api/library/cards**", async (route) => {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          items: [card("spacing-1"), card("spacing-2")],
          nextCursor: null,
          total: 2,
        }),
      });
    });

    await page.goto("/library");
    const grid = page.locator(".library-grid-preview");
    await expect(grid).toBeVisible();
    await expect(grid).toHaveCSS("gap", "8px");
    const firstRow = grid.locator(".library-card-row").first();
    await expect(firstRow).toBeVisible();
    const [row, preview] = await Promise.all([
      firstRow.boundingBox(),
      firstRow.locator(".library-card").boundingBox(),
    ]);
    expect(row!.height).toBeCloseTo(preview!.height, 0);
  });
});
