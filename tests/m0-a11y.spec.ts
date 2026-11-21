import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

async function checkAccessibility(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(
    violations.map(({ id, nodes }) => ({
      id,
      targets: nodes.map((node) => node.target),
    })),
  ).toEqual([]);
}

test("pages and open dialogs pass automated accessibility checks", async ({
  page,
}) => {
  for (const route of ["/quests", "/crew", "/library", "/"]) {
    await page.goto(route);
    await checkAccessibility(page);
  }
  for (const control of [/^Workshop/, /^Capture$/, /^Search$/, /Resume/]) {
    await page.getByRole("button", { name: control }).first().click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await checkAccessibility(page);
    await page.keyboard.press("Escape");
  }
});

test("keyboard users can operate and leave dialogs", async ({ page }) => {
  await page.goto("/");
  const opener = page
    .getByRole("button", { name: "Capture", exact: true })
    .first();
  await opener.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("What did you find?")).toBeFocused();
  const close = dialog.getByRole("button", { name: "Close dialog" });
  await close.focus();
  await page.keyboard.press("Shift+Tab");
  await expect(
    dialog.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  for (const shortcut of ["Control+k", "Meta+k"]) {
    await page.keyboard.press(shortcut);
    await expect(dialog.locator("#search-input")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(opener).toBeFocused();
  }
});
