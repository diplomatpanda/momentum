import { expect, test } from "@playwright/test";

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
  test("does not request beyond the first server page until Load more", async ({
    page,
  }) => {
    const requests: URL[] = [];
    await page.route("**/api/library/cards**", async (route) => {
      const url = new URL(route.request().url());
      requests.push(url);
      const cursor = url.searchParams.get("cursor");
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          items: cursor
            ? [card("26")]
            : Array.from({ length: 25 }, (_, i) => card(String(i + 1))),
          nextCursor: cursor ? null : "page-2",
        }),
      });
    });

    await page.goto("/library");
    await expect(
      page.getByRole("heading", { name: "Saved 1", exact: true }),
    ).toBeVisible();
    expect(requests).toHaveLength(1);
    expect(requests[0].searchParams.get("status")).toBe("active");
    await expect(page.getByRole("button", { name: "Load more" })).toBeVisible();

    await page.getByRole("button", { name: "Load more" }).click();
    await expect(page.getByRole("heading", { name: "Saved 26" })).toBeVisible();
    expect(requests).toHaveLength(2);
    expect(requests[1].searchParams.get("cursor")).toBe("page-2");

    await page.evaluate(() =>
      sessionStorage.setItem(
        "momentum:library-position",
        JSON.stringify({ id: "26", y: 0, minimumItems: 26, path: "/library" }),
      ),
    );
    await page.goto("/library");
    await expect(page.getByRole("heading", { name: "Saved 26" })).toBeVisible();
    expect(requests).toHaveLength(4);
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
    await page.getByRole("tab", { name: "Notes" }).click();
    await expect(page).toHaveURL(/view=notes/);
    await expect
      .poll(() =>
        requests.some(
          (url) =>
            url.searchParams.get("kind") === "note" &&
            url.searchParams.get("status") === "active",
        ),
      )
      .toBe(true);
    await page.getByRole("tab", { name: "Review items" }).click();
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
});
