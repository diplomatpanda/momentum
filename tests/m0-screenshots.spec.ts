import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";

test("review screenshots from the running build", async ({ page }, info) => {
  test.skip(
    process.env.MOMENTUM_SCREENSHOTS !== "1",
    "Enable screenshots for release review.",
  );
  mkdirSync("output/playwright", { recursive: true });
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Hideout", level: 1 }),
  ).toBeVisible();
  const phone = info.project.name === "phone";
  const prefix = `output/playwright/live-${phone ? "mobile" : "desktop"}`;
  await page.screenshot({ path: `${prefix}-hideout.png`, fullPage: true });
  const overlay = phone ? "Capture" : "Search";
  await page
    .getByRole("button", { name: overlay, exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("textbox").first()).toBeFocused();
  await page.screenshot({ path: `${prefix}-${overlay.toLowerCase()}.png` });
});
