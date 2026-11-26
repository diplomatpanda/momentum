import { expect, test } from "@playwright/test";

test("Capture is one history entry across reload, Back, Forward and dismissal", async ({
  page,
}) => {
  await page.goto("/");
  const opener = page
    .getByRole("button", { name: "Capture", exact: true })
    .first();
  const sheet = page.getByRole("dialog", { name: "Quick capture" });
  await page
    .getByRole("button", { name: "Library Notes & saved links" })
    .click();
  await expect(page).toHaveURL(/\/library$/);

  await opener.click();
  await expect(sheet).toBeVisible();
  await page.goBack();
  await expect(sheet).toHaveCount(0);
  await expect(page).toHaveURL(/\/library$/);
  await expect(opener).toBeFocused();

  await page.goForward();
  await expect(sheet).toBeVisible();
  await page.reload();
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
});
