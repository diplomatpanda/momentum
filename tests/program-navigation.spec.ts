import { test, expect } from "@playwright/test";
test("More has no destination pins or section headings", async ({ page }) => {
  await page.goto("/");
  const more = page
    .getByRole("button", { name: "More", exact: true })
    .filter({ visible: true });
  await more.click();
  const menu = page
    .getByRole("group", { name: "More destinations" })
    .filter({ visible: true });
  await expect(
    menu.getByRole("link", { name: "Crew", exact: true }),
  ).toBeVisible();
  await expect(menu.locator("h3")).toHaveCount(0);
  await expect(menu.getByRole("button")).toHaveCount(0);
  await expect(menu.getByRole("link")).toHaveCount(3);
  await expect(menu.getByRole("link", { name: "Settings" })).toBeVisible();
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
