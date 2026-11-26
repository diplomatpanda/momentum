import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";

test("captures gallery release screenshots", async ({ page }, info) => {
  test.skip(
    process.env.MOMENTUM_SCREENSHOTS !== "1",
    "Enable screenshots for release review.",
  );
  const directory = "output/playwright";
  mkdirSync(directory, { recursive: true });
  if (info.project.name === "phone") {
    await page.goto("/fixtures/offline-capture");
    await page
      .getByRole("button", { name: "Capture", exact: true })
      .first()
      .click();
    const dialog = page.getByRole("dialog");
    await dialog
      .getByLabel("What did you find?")
      .fill("Check the field notes on the train home.");
    await dialog.getByRole("button", { name: "Details", exact: true }).click();
    await dialog
      .getByLabel("Why it matters")
      .fill("Keep the original comparison handy.");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await page.screenshot({ path: directory + "/gallery-mobile-offline.png" });
  } else {
    await page.goto("/fixtures");
    await expect(
      page.getByRole("heading", { name: "Fixture gallery" }),
    ).toBeVisible();
    await page.screenshot({
      path: directory + "/gallery-desktop-index.png",
      fullPage: true,
    });
    await page.goto("/fixtures/approval");
    await page.getByRole("button", { name: "Review request" }).click();
    await expect(page.getByText("Required approval")).toBeVisible();
    await page.screenshot({
      path: directory + "/gallery-desktop-approval.png",
    });
  }
});
