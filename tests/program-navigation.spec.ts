import { expect, test } from "@playwright/test";

test("header keeps Settings direct and primary navigation has no More/Crew destination", async ({
  page,
}) => {
  await page.goto("/");
  const primary = page
    .getByRole("complementary", { name: "Primary navigation" })
    .or(page.getByRole("navigation", { name: "Main navigation" }));
  await expect(
    page.locator("header.topbar").getByRole("link", {
      name: "Settings",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    primary.getByRole("link", { name: "Settings", exact: true }),
  ).toHaveCount(0);
  await expect(
    primary.getByRole("button", { name: "Capture", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("More", { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Crew", exact: true }),
  ).toHaveCount(0);
});

test("change the fixture surface state and reset its starting focus", async ({
  page,
}) => {
  await page.goto("/fixtures/full");
  await page.getByLabel("Surface state").selectOption("error");
  await expect(
    page.getByRole("alert").filter({ hasText: "could not load" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Retry example" }).click();
  await page.getByRole("button", { name: "Reset example" }).click();
  await expect(
    page.getByRole("combobox", { name: "Scenario", exact: true }),
  ).toBeFocused();
  await expect(page.getByLabel("Surface state")).toHaveValue("scenario");
});

test("fixture index identifies scenario-specific coverage", async ({
  page,
}) => {
  await page.goto("/fixtures");
  const card = (slug: string) =>
    page
      .getByRole("article")
      .filter({ has: page.locator('a[href="/fixtures/' + slug + '"]') });
  await expect(card("offline-capture")).toContainText("Offline recovery");
  await expect(card("loading")).toContainText("Keyboard interaction");
  await expect(card("loading")).not.toContainText("Offline recovery");
  await expect(card("empty")).toContainText("Mobile layout");
});
