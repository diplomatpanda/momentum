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

async function openMore(page: Page) {
  const more = page
    .locator("button[aria-expanded]:visible")
    .filter({ hasText: "More" });
  await expect(more).toHaveCount(1);
  await more.click();
  return page.locator(".more-panel:visible");
}

test("pages and open dialogs pass automated accessibility checks", async ({
  page,
}) => {
  for (const route of ["/quests", "/crew", "/library", "/"]) {
    await page.goto(route);
    await checkAccessibility(page);
  }
  const controls = [/^Capture$/, /^Search$/];
  if ((page.viewportSize()?.width ?? 0) >= 1100) controls.push(/^Workshop/);
  for (const control of controls) {
    if (control.test("Search") || control.test("Workshop")) {
      const panel = await openMore(page);
      await panel.getByRole("button", { name: control }).click();
    } else {
      await page.getByRole("button", { name: control }).first().click();
    }
    await expect(page.getByRole("dialog")).toBeVisible();
    await checkAccessibility(page);
    await page.keyboard.press("Escape");
  }
});

test("keyboard users can operate and leave dialogs", async ({ page }) => {
  await page.goto("/");
  const opener = page
    .locator("button:visible")
    .filter({ hasText: /^(Capture|Quick capture)$/ })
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
