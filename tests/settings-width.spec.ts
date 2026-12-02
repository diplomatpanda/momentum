import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

for (const width of [393, 1920]) {
  test(`Settings cards fill the available workspace width at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/settings");

    const layout = await page.evaluate(() => {
      const main = document.querySelector<HTMLElement>("main.main-content")!;
      const page = main.firstElementChild as HTMLElement;
      const mainStyle = getComputedStyle(main);
      const pageRect = page.getBoundingClientRect();
      const mainRect = main.getBoundingClientRect();
      const sectionRects = ["Backups", "Sync", "Archive"].map((label) => {
        const section = document.querySelector<HTMLElement>(
          `section[aria-label="${label}"]`,
        )!;
        const rect = section.getBoundingClientRect();
        return { x: rect.x, width: rect.width };
      });
      return {
        pageX: pageRect.x,
        pageWidth: pageRect.width,
        availableWidth:
          mainRect.width -
          parseFloat(mainStyle.paddingLeft) -
          parseFloat(mainStyle.paddingRight),
        sectionRects,
      };
    });

    expect(layout.pageWidth).toBeCloseTo(layout.availableWidth, 0);
    for (const section of layout.sectionRects) {
      expect(section.width).toBeCloseTo(layout.pageWidth, 0);
      expect(section.x).toBeCloseTo(layout.pageX, 0);
    }
    await expect(
      page.getByRole("link", { name: "Open archive" }),
    ).toHaveAttribute("href", "/settings/archive");
    if (width > 1100)
      expect(layout.sectionRects[0].width).toBeGreaterThan(1120);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    ).toBe(true);

    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(violations.map(({ id }) => id)).toEqual([]);
  });
}
