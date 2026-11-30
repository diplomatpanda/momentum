import { expect, test, type Page } from "@playwright/test";

test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

const routes = [
  ["Quests", "/quests", "Tasks"],
  ["Scratch", "/scratch", "Scratch"],
  ["Library", "/library", "Library"],
] as const;
const widths = [320, 393, 768, 1024, 1366, 1440];

const workspaceRoutes = [
  "/",
  "/quests",
  "/quests/recurrence",
  "/scratch",
  "/library",
  "/library?view=people",
  "/library/memories",
  "/library/vault",
  "/collections",
  "/movement",
  "/movement/review",
  "/crew",
  "/runs",
  "/offline",
  "/share",
];

async function expectFits(page: Page) {
  const bounds = await page.evaluate(() => {
    const dialog = document.querySelector<HTMLDialogElement>("dialog[open]");
    const { clientWidth, scrollWidth } = document.documentElement;
    return {
      documentFits: scrollWidth <= clientWidth + 1,
      dialogFits:
        !dialog ||
        (dialog.scrollWidth <= dialog.clientWidth + 1 &&
          dialog.getBoundingClientRect().right <= clientWidth + 1),
    };
  });
  expect(bounds).toEqual({ documentFits: true, dialogFits: true });
}

async function openMore(page: Page) {
  const more = page
    .locator("button[aria-expanded]:visible")
    .filter({ hasText: "More" });
  await expect(more).toHaveCount(1);
  await more.click();
  return page.locator(".more-panel:visible");
}

test("primary navigation, More destinations and disconnected Workshop", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "Camp navigation" }),
  ).toHaveCount(0);
  for (const [name, path, title] of routes) {
    await page.getByRole("link", { name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(path + "$"));
    await expect(
      page.getByRole("heading", { name: title, level: 1 }),
    ).toBeVisible();
    await page.goBack();
  }
  const panel = await openMore(page);
  await expect(
    panel.getByRole("link", { name: /Review queue/ }),
  ).toHaveAttribute("href", "/movement/review");
  if ((page.viewportSize()?.width ?? 0) < 1100) {
    await expect(panel.getByRole("button", { name: "Workshop" })).toHaveCount(
      0,
    );
    return;
  }
  await panel.getByRole("button", { name: "Workshop" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /Scout/ }).click();
  await expect(
    dialog.getByRole("checkbox", { name: "Request Field Glass" }),
  ).toBeVisible();
  await expect(dialog.getByText("Web research", { exact: true })).toBeVisible();
  await expect(
    dialog.getByText("Provider: Disconnected", { exact: true }).first(),
  ).toBeVisible();
  await page.keyboard.press("Escape");
});

test("sample board, project search and Library tabs", async ({ page }) => {
  await page.goto("/fixtures/full");
  await page
    .getByRole("group", { name: "Preview screen" })
    .getByRole("button", { name: "Quests" })
    .click();
  await page.getByRole("button", { name: "List", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "List", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page
    .getByRole("combobox", { name: "Project", exact: true })
    .selectOption("home-lab");
  await expect(page.locator(".quest-list-row")).toHaveCount(1);
  await page.getByRole("button", { name: "Board", exact: true }).click();
  await expect(page.locator(".quest-lane")).toHaveCount(4);
  await page.goto("/fixtures/full");
  await page
    .getByRole("button", { name: "Search", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("home lab");
  await dialog.getByRole("button", { name: /Home lab Project/ }).click();
  await expect(
    dialog.getByRole("heading", { name: "Home lab", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page
    .getByRole("group", { name: "Preview screen" })
    .getByRole("button", { name: "Library" })
    .click();
  const tabs = page.getByRole("tablist", { name: "Library views" });
  await expect(tabs.getByRole("tab")).toHaveText([
    "Discover",
    "Browse",
    "Notes",
    "Archived",
  ]);
  await tabs.getByRole("tab", { name: "Discover" }).focus();
  for (const tab of ["Browse", "Notes", "Archived"]) {
    await page.keyboard.press("ArrowRight");
    await expect(tabs.getByRole("tab", { name: tab })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByRole("tabpanel", { name: tab })).toBeVisible();
  }
});

for (const width of widths) {
  test(`routes and dialogs fit at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width < 700 ? 844 : 900 });
    for (const route of ["/quests", "/crew", "/library", "/"]) {
      await page.goto(route);
      await expectFits(page);
      if (width < 1100) {
        const nav = page.getByRole("navigation", { name: "Main navigation" });
        await expect(nav).toBeVisible();
        const last = page
          .locator("main")
          .locator("button:visible, a[href]:visible, h1:visible")
          .last();
        await expect
          .poll(async () => {
            await page.evaluate(() =>
              window.scrollTo(0, document.documentElement.scrollHeight),
            );
            const buttonBounds = await last.boundingBox();
            const navBounds = await nav.boundingBox();
            return (
              !!buttonBounds &&
              !!navBounds &&
              buttonBounds.y + buttonBounds.height <= navBounds.y + 1
            );
          })
          .toBe(true);
      }
      for (const control of [
        /^Capture$/,
        /^Search$/,
        ...(route === "/" && width >= 1100 ? [/^Workshop/] : []),
      ]) {
        if (control.test("Search") || control.test("Workshop")) {
          const panel = await openMore(page);
          await panel.getByRole("button", { name: control }).click();
        } else {
          await page
            .locator("button:visible")
            .filter({ hasText: /^(Capture|Quick capture)$/ })
            .first()
            .click();
        }
        await expect(page.getByRole("dialog")).toBeVisible();
        await expectFits(page);
        await page.keyboard.press("Escape");
      }
    }
  });
}

test.describe("classic scrollbar layout", () => {
  for (const width of widths) {
    test(`workspace fits into the client width at ${width}px`, async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, "The phone project exercises overlay scrollbars.");
      await page.setViewportSize({ width, height: 844 });
      for (const route of workspaceRoutes) {
        await test.step(route, async () => {
          await page.goto(route);
          await page.addStyleTag({
            content:
              "html { overflow-y: scroll; } ::-webkit-scrollbar { width: 15px; }",
          });
          await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
          expect(
            await page.evaluate(
              () => innerWidth - document.documentElement.clientWidth,
            ),
          ).toBe(15);
          await expectFits(page);
        });
      }
    });
  }
});

test("reduced motion and keyboard focus", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.keyboard.press("Tab");
  await expect(page.locator(":focus-visible")).toHaveCount(1);
  const duration = await page
    .locator("nav a")
    .first()
    .evaluate((el) => parseFloat(getComputedStyle(el).transitionDuration));
  expect(duration).toBeLessThan(0.001);
});
