import { expect, test } from "@playwright/test";

test("legacy capture links land on Hideout and typed links open one dialog entry", async ({
  page,
}) => {
  await page.goto("/capture");
  await expect(page).toHaveURL(/\/$/);
  await expect(
    page.getByRole("heading", { name: "Hideout", exact: true }),
  ).toBeVisible();
  const dialog = page.getByRole("dialog", { name: "Quick capture" });
  await expect(dialog).toHaveCount(0);

  for (const type of ["task", "review"]) {
    await page.goto(`/capture?type=${type}`);
    await expect(
      dialog.getByRole("radio", {
        name: type === "task" ? "Task" : "Review",
        exact: true,
      }),
    ).toBeChecked();
    await expect(
      dialog.getByLabel(type === "task" ? "Title" : "Text or URL"),
    ).toBeFocused();
    await expect(page).toHaveURL(/\/$/);
    await page.goBack();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/\/$/);
    await page.goForward();
    await expect(dialog).toBeVisible();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/\/$/);
  }
});

test("Capture is one history entry across reload, Back, Forward and dismissal", async ({
  page,
}) => {
  await page.goto("/");
  const opener = page
    .getByRole("button", { name: "Capture", exact: true })
    .first();
  const sheet = page.getByRole("dialog", { name: "Quick capture" });
  await page.getByRole("link", { name: "Library", exact: true }).click();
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
