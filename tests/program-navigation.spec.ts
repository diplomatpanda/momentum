import { test, expect } from "@playwright/test";
test("find a destination by alias and retain one pinned destination", async ({
  page,
}) => {
  await page.goto("/");
  const more = page
    .getByRole("button", { name: "More", exact: true })
    .filter({ visible: true });
  await more.click();
  const menu = page
    .getByRole("group", { name: "More destinations" })
    .filter({ visible: true });
  await menu.getByRole("searchbox").fill("agents");
  await expect(
    menu.getByRole("link", { name: "Crew", exact: true }),
  ).toBeVisible();
  await menu.getByRole("button", { name: "Pin Crew", exact: true }).click();
  await page.keyboard.press("Escape");
  await more.click();
  await expect(menu.getByRole("heading").first()).toHaveText("Pinned");
  await menu.getByRole("searchbox").fill("offline");
  await expect(
    menu.getByRole("link", { name: "Offline copies" }),
  ).toBeVisible();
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
