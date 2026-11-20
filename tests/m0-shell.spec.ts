import { expect, test, type Page } from "@playwright/test";

const routes = [
  ["Quests", "/quests", "Quest board"],
  ["Crew", "/crew", "Crew camp"],
  ["Library", "/library", "Library"],
] as const;
const widths = [320, 393, 768, 1024, 1440];

async function expectFits(page: Page) {
  const bounds = await page.evaluate(() => {
    const dialog = document.querySelector<HTMLDialogElement>("dialog[open]");
    return {
      documentFits: document.documentElement.scrollWidth <= innerWidth,
      dialogFits:
        !dialog ||
        (dialog.scrollWidth <= dialog.clientWidth + 1 &&
          dialog.getBoundingClientRect().right <= innerWidth + 1),
    };
  });
  expect(bounds).toEqual({ documentFits: true, dialogFits: true });
}

test("camp navigation, history and sample records", async ({ page }) => {
  await page.goto("/");
  const hub = page.getByRole("region", { name: "Camp navigation" });
  await expect(hub.getByRole("button")).toHaveCount(4);
  for (const [name, path, title] of routes) {
    await hub.getByRole("button", { name: new RegExp("^" + name) }).click();
    await expect(page).toHaveURL(new RegExp(path + "$"));
    await expect(
      page.getByRole("heading", { name: title, level: 1 }),
    ).toBeVisible();
    await page.goBack();
  }
  await hub.getByRole("button", { name: /Workshop/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /Scout/ }).click();
  await expect(dialog.getByText(/Field Glass.*Web research/)).toBeVisible();
  await expect(
    dialog.getByText("Disconnected", { exact: true }).first(),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  for (const [button, heading] of [
    [/Resume/, "Design the Library review flow"],
    [/Scout is back/, "Video tool comparison"],
    [/Patch is building/, "Home prototype"],
  ] as const) {
    await page.getByRole("button", { name: button }).click();
    await expect(dialog.getByRole("heading", { name: heading })).toBeVisible();
    await page.keyboard.press("Escape");
  }
  await page.getByRole("button", { name: /From the library/ }).click();
  await page
    .getByRole("button", { name: /Capture patterns worth keeping/ })
    .click();
  await expect(
    dialog.getByRole("heading", { name: "Capture patterns worth keeping" }),
  ).toBeVisible();
});

test("capture, search, undo and reload preserve their stated boundaries", async ({
  page,
}) => {
  await page.goto("/crew");
  const raw = "  https://example.test/" + "long-segment".repeat(38) + "  ";
  const context = "Compare this with the existing demo";
  const dialog = page.getByRole("dialog");
  async function save(text: string) {
    await page
      .getByRole("button", { name: "Capture", exact: true })
      .first()
      .click();
    await dialog.getByLabel("What did you find?").fill(text);
    await dialog.getByRole("button", { name: /Add context/ }).click();
    await dialog.getByLabel("Why it matters").fill(context);
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("status")).toContainText(
      "Added to demo Library. Clears on reload.",
    );
  }
  await save(raw);
  await page
    .getByRole("link", { name: "Library", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("main").getByText(raw.trim(), { exact: true }),
  ).toBeVisible();
  await expectFits(page);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await dialog.getByRole("textbox").fill(context);
  await expectFits(page);
  await dialog.getByRole("button", { name: /long-segment/ }).click();
  expect(await dialog.locator(".capture-raw").textContent()).toBe(raw);
  await expect(dialog.getByText(context, { exact: true })).toBeVisible();
  await expectFits(page);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(
    page.getByRole("main").getByText(raw.trim(), { exact: true }),
  ).toHaveCount(0);
  await save("session reminder");
  await page.reload();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await dialog.getByRole("textbox").fill("session reminder");
  await expect(dialog.getByText("Nothing matched.")).toBeVisible();
});

test("board, list, project search and Library tabs", async ({ page }) => {
  await page.goto("/quests");
  await page.getByRole("button", { name: "List", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "List", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("combobox").selectOption("home-lab");
  await expect(page.locator(".quest-list-row")).toHaveCount(1);
  await page.getByRole("button", { name: "Board", exact: true }).click();
  await expect(page.locator(".quest-lane")).toHaveCount(4);
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("home lab");
  await dialog.getByRole("button", { name: /Home lab Project/ }).click();
  await expect(
    dialog.getByRole("heading", { name: "Home lab", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.goto("/library");
  const tabs = page.getByRole("tablist");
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
        const last = page.locator("main").getByRole("button").last();
        await page.evaluate(() =>
          window.scrollTo(0, document.documentElement.scrollHeight),
        );
        const buttonBounds = await last.boundingBox();
        const navBounds = await nav.boundingBox();
        expect(buttonBounds).toBeTruthy();
        expect(navBounds).toBeTruthy();
        expect(buttonBounds!.y + buttonBounds!.height).toBeLessThanOrEqual(
          navBounds!.y + 1,
        );
      }
      for (const control of [
        /^Capture$/,
        /^Search$/,
        ...(route === "/" ? [/^Workshop/, /Resume/] : []),
      ]) {
        await page.getByRole("button", { name: control }).first().click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await expectFits(page);
        await page.keyboard.press("Escape");
      }
    }
  });
}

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
