import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const widths = [320, 393, 768, 1024, 1440];

test("live Crew shows truthful profiles and direct details", async ({
  page,
}) => {
  await page.goto("/crew");
  await expect(page.getByRole("heading", { name: "Crew camp" })).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(5);
  await expect(
    page.getByText("Disconnected", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText(/Simulation (unavailable|available)/).first(),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^Start/ })).toHaveCount(0);
  await page.getByRole("link", { name: "View profile" }).first().click();
  await expect(page).toHaveURL(/\/crew\/[0-9a-f-]+$/);
  await expect(page.getByRole("heading", { name: "Scout" })).toBeVisible();
  await expect(page.getByText("No runs yet.", { exact: true })).toBeVisible();
});

test("recruit action is keyboard reachable and survives reload", async ({
  page,
  request,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Run the mutation once.");
  await page.goto("/crew");
  const recruit = page.getByRole("button", { name: "Recruit Pip" });
  await recruit.focus();
  await expect(recruit).toBeFocused();
  try {
    await recruit.press("Enter");
    await expect(
      page.getByRole("button", { name: "Disable Pip" }),
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByRole("button", { name: "Disable Pip" }),
    ).toBeVisible();
  } finally {
    const list = await (await request.get("/api/crew")).json();
    const pip = list.agents.find(
      (agent: { templateId: string }) => agent.templateId === "pip",
    );
    if (pip?.enabled)
      await request.patch(`/api/crew/${pip.id}`, {
        data: { version: pip.version, enabled: false },
      });
  }
});

for (const width of widths) {
  test(`Crew fits at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width < 700 ? 844 : 900 });
    await page.goto("/crew");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    if (width === 393 || width === 1440) {
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze();
      expect(results.violations.map((violation) => violation.id)).toEqual([]);
    }
  });
}
