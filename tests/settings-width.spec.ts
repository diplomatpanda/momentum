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
      const pageStyle = getComputedStyle(page);
      const sectionRects = ["Backups", "Sync"].map((label) => {
        const section = document.querySelector<HTMLElement>(
          `section[aria-label="${label}"]`,
        )!;
        const rect = section.getBoundingClientRect();
        return { x: rect.x, width: rect.width };
      });
      return {
        pageWidth: page.getBoundingClientRect().width,
        availableWidth:
          main.getBoundingClientRect().width -
          parseFloat(mainStyle.paddingLeft) -
          parseFloat(mainStyle.paddingRight),
        cardContentWidth:
          page.getBoundingClientRect().width -
          parseFloat(pageStyle.paddingLeft) -
          parseFloat(pageStyle.paddingRight),
        sectionRects,
      };
    });

    expect(layout.pageWidth).toBeCloseTo(layout.availableWidth, 0);
    for (const section of layout.sectionRects) {
      expect(section.width).toBeCloseTo(layout.cardContentWidth, 0);
      expect(section.x).toBe(layout.sectionRects[0].x);
    }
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
