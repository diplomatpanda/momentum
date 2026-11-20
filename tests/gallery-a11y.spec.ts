import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const scenarios = [
  "full",
  "empty",
  "loading",
  "error",
  "missing-preview",
  "offline-capture",
  "approval",
  "review",
  "blocked",
  "failed",
  "attention",
] as const;

test("gallery scenarios have no WCAG A/AA accessibility violations", async ({
  page,
}) => {
  for (const slug of scenarios) {
    await page.goto(`/fixtures/${slug}`);
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(
      violations.map(({ id, nodes }) => ({
        id,
        targets: nodes.map((node) => node.target),
      })),
      `axe violations for ${slug}`,
    ).toEqual([]);
  }
});

test("gallery keyboard flow restores focus, supports Escape, and honors reduced motion", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/fixtures/full");
  const scenario = page.getByRole("combobox", { name: /scenario/i });
  await scenario.focus();
  await expect(scenario).toBeFocused();

  const capture = page
    .getByRole("button", { name: "Capture", exact: true })
    .first();
  await capture.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: /quick capture/i });
  await expect(dialog.getByLabel("What did you find?")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(capture).toBeFocused();

  await page.keyboard.press("Control+k");
  const search = page.getByRole("dialog", { name: /search/i });
  await expect(search.getByRole("textbox")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(capture).toBeFocused();

  await page.goto("/fixtures/offline-capture");
  await page
    .getByRole("button", { name: "Capture", exact: true })
    .first()
    .click();
  await dialog.getByLabel("What did you find?").fill("A preserved draft");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  const scan = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(scan.violations.map((v) => v.id)).toEqual([]);
  const transitionDuration = await page
    .locator("body")
    .evaluate((element) => getComputedStyle(element).transitionDuration);
  expect(transitionDuration).toMatch(/^(0|0\.0|1e-05)s$/);
});
