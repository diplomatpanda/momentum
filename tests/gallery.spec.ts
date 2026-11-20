import { expect, test, type Page } from "@playwright/test";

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

async function fitViewport(page: Page) {
  const result = await page.evaluate(() => {
    const dialog = document.querySelector<HTMLDialogElement>("dialog[open]");
    return {
      documentFits: document.documentElement.scrollWidth <= window.innerWidth,
      dialogFits:
        !dialog ||
        (dialog.scrollWidth <= dialog.clientWidth + 1 &&
          dialog.getBoundingClientRect().right <= window.innerWidth + 1),
    };
  });
  expect(result).toEqual({ documentFits: true, dialogFits: true });
}

async function openGallery(
  page: Page,
  slug: (typeof scenarios)[number] = "full",
) {
  await page.goto(`/fixtures/${slug}`);
  const titles: Record<(typeof scenarios)[number], string> = {
    full: "Populated camp",
    empty: "Empty camp",
    loading: "Loading Library",
    error: "Library load error",
    "missing-preview": "Missing link preview",
    "offline-capture": "Offline capture",
    approval: "Approval request",
    review: "Output awaiting review",
    blocked: "Blocked quest",
    failed: "Failed attempt",
    attention: "Busy camp",
  };
  await expect(
    page.getByRole("heading", { name: titles[slug], level: 1 }),
  ).toBeVisible();
  await expect(page.getByRole("combobox", { name: /scenario/i })).toHaveValue(
    slug,
  );
}

test.describe("M0-03 fixture gallery", () => {
  test("supports direct scenarios, browser history, reset, and return", async ({
    page,
  }) => {
    await page.goto("/");
    await page.locator('a[href="/fixtures"]').click();
    await page.locator('a[href="/fixtures/empty"]').click();
    await expect(
      page.getByRole("heading", { name: "Empty camp", level: 1 }),
    ).toBeVisible();
    await expect(page.getByText(/No previous session yet/i)).toBeVisible();
    await page
      .getByRole("combobox", { name: /scenario/i })
      .selectOption("full");
    await expect(page).toHaveURL(/\/fixtures\/full$/);
    await expect(
      page.getByRole("heading", { name: "Design the Library review flow" }),
    ).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/fixtures\/empty$/);
    await page.getByRole("button", { name: /reset example/i }).click();
    await expect(page).toHaveURL(/\/fixtures\/empty$/);
    await page.getByRole("link", { name: /back to hideout/i }).click();
    await expect(page).toHaveURL(/\/$/);
  });

  test("keeps gallery scenarios isolated from the normal workspace", async ({
    page,
  }) => {
    await page.goto("/");
    await page
      .getByRole("button", { name: "Capture", exact: true })
      .first()
      .click();
    const dialog = page.getByRole("dialog", { name: /quick capture/i });
    await dialog
      .getByLabel("What did you find?")
      .fill("workspace-only capture");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await page.locator('a[href="/fixtures"]').click();
    await page.locator('a[href="/fixtures/empty"]').click();
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page
      .getByRole("dialog")
      .getByRole("textbox")
      .fill("workspace-only capture");
    await expect(page.getByText("Nothing matched.")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);
    await page.getByRole("button", { name: "Create example project" }).click();
    await expect(page.getByRole("dialog")).toContainText(
      "No previous session yet",
    );
    await page.keyboard.press("Escape");
    await page
      .getByRole("button", { name: "Capture", exact: true })
      .first()
      .click();
    await dialog.getByLabel("What did you find?").fill("gallery-only capture");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      page.getByText("workspace-only capture", { exact: true }),
    ).toHaveCount(0);
    await page.getByRole("link", { name: /back to hideout/i }).click();
    await page
      .getByRole("link", { name: "Library", exact: true })
      .first()
      .click();
    await expect(
      page.getByText("workspace-only capture", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("gallery-only capture", { exact: true }),
    ).toHaveCount(0);
  });

  test("walks through offline capture recovery", async ({ page }) => {
    await openGallery(page, "offline-capture");
    await page
      .getByRole("button", { name: "Capture", exact: true })
      .first()
      .click();
    const dialog = page.getByRole("dialog", { name: /quick capture/i });
    const raw = "  offline note from camp\nexact draft  ";
    const context = "  Keep this exact context after reconnecting.  ";
    await dialog.getByLabel("What did you find?").fill(raw);
    await dialog.getByRole("button", { name: /add context/i }).click();
    await dialog.getByLabel("Why it matters").fill(context);
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText(/offline/i);
    await expect(dialog.getByLabel("What did you find?")).toHaveValue(raw);
    await expect(dialog.getByLabel("Why it matters")).toHaveValue(context);
    await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);
    await page.getByRole("button", { name: /simulate reconnection/i }).click();
    await page.getByRole("button", { name: /retry save/i }).click();
    await expect(
      page.getByText(/Added to demo Library\. Clears on reload\./i),
    ).toBeVisible();
    await page
      .getByRole("group", { name: "Preview screen" })
      .getByRole("button", { name: "Library", exact: true })
      .first()
      .click();
    await expect(
      page.getByRole("heading", { name: /offline note from camp/ }),
    ).toBeVisible();
    await expect(
      page.getByText("Keep this exact context after reconnecting.", {
        exact: true,
      }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Search", exact: true })
      .first()
      .click();
    const search = page.getByRole("dialog", { name: /search/i });
    await search.getByRole("textbox").fill("offline note from camp");
    await search
      .getByRole("button", { name: /offline note from camp/i })
      .click();
    const record = page.getByRole("dialog");
    expect(await record.locator(".capture-raw").textContent()).toBe(raw);
    await expect(record).toContainText(context.trim());
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(
      page.getByRole("heading", { name: /offline note from camp/ }),
    ).toHaveCount(0);
    await page
      .getByRole("button", { name: "Capture", exact: true })
      .first()
      .click();
    await expect(
      dialog.getByRole("button", { name: "Save", exact: true }),
    ).toBeVisible();
  });

  test("makes loading, error, and missing-preview states recoverable and truthful", async ({
    page,
  }) => {
    await openGallery(page, "loading");
    await expect(
      page.getByText("Loading saved items…", { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: /show demo library/i }).click();
    await expect(
      page.getByRole("heading", { name: "Library", level: 1, exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(/Capture patterns worth keeping/i),
    ).toBeVisible();

    await openGallery(page, "error");
    await expect(
      page.getByRole("region", { name: "Library status" }).getByRole("alert"),
    ).toContainText(/could not load/i);
    await page.getByRole("button", { name: /retry demo load/i }).click();
    await expect(page.getByText(/demo Library could not load/)).toHaveCount(0);
    await expect(
      page.getByText(/Capture patterns worth keeping/i),
    ).toBeVisible();

    await openGallery(page, "missing-preview");
    await expect(page.getByText(/preview unavailable/i)).toBeVisible();
    await expect(
      page.getByText(/original source is still saved/i),
    ).toBeVisible();
  });

  test("keeps approval separate from accepting a completed result", async ({
    page,
  }) => {
    await openGallery(page, "approval");
    await expect(
      page.getByRole("heading", {
        name: "Publish a comparison note",
        level: 2,
      }),
    ).toBeVisible();
    await page.getByRole("button", { name: /review request/i }).click();
    await expect(page.getByText(/required approval/i)).toBeVisible();
    await page.getByRole("button", { name: /approve example/i }).click();
    await expect(
      page.getByText("Approval status · Approved", { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Reset example" }).click();
    await page.getByRole("button", { name: "Review request" }).click();
    await page.getByRole("button", { name: "Deny example" }).click();
    await expect(
      page.getByRole("region", { name: "Permission request" }),
    ).toContainText("Denied");
    await page.goto("/fixtures/review");
    await expect(
      page.getByRole("heading", { name: "Video tool comparison", level: 2 }),
    ).toBeVisible();
    await expect(
      page.getByText(/Quest status · .*Awaiting review/i),
    ).toBeVisible();
    await page.getByRole("button", { name: /inspect output/i }).click();
    await expect(
      page.getByRole("heading", { name: "Comparison draft" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /accept example output/i }),
    ).toBeVisible();
    await page.getByRole("button", { name: /accept example output/i }).click();
    await expect(
      page.getByText(/Quest status · .*Output accepted/i),
    ).toBeVisible();
    const doneLane = page.locator(".quest-lane").filter({
      has: page.getByRole("heading", { name: "Done", exact: true }),
    });
    await doneLane
      .getByRole("button", { name: /Video tool comparison/ })
      .click();
    await expect(page.getByRole("dialog")).toContainText("Done");
    await page.reload();
    await expect(
      page.getByText(/Quest status .*Awaiting review/),
    ).toBeVisible();
  });

  test("explains blocked and failed examples and preserves retry history", async ({
    page,
  }) => {
    await openGallery(page, "blocked");
    await expect(
      page.getByRole("heading", { name: "Web research is blocked", level: 2 }),
    ).toBeVisible();
    await expect(
      page.getByText(/missing|field glass|web research/i).first(),
    ).toBeVisible();
    await page
      .getByRole("button", { name: /inspect missing capability/i })
      .click();
    await expect(
      page
        .getByRole("dialog")
        .getByRole("alert")
        .getByText(/Field Glass.*unavailable/),
    ).toBeVisible();
    await openGallery(page, "failed");
    await expect(
      page.getByRole("heading", { name: "Attempt history", level: 2 }),
    ).toBeVisible();
    await expect(
      page.getByText(/reason|timed out|unavailable/i).first(),
    ).toBeVisible();
    await page.getByRole("button", { name: /retry example attempt/i }).click();
    await expect(
      page.getByText("Attempt 2 \u00b7 Queued", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Attempt 1 \u00b7 Failed", { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Reset example" }).click();
    await expect(
      page.getByText("Attempt 2 \u00b7 Queued", { exact: true }),
    ).toHaveCount(0);
  });

  test("shows attention in priority order and caps the initial list", async ({
    page,
  }) => {
    await openGallery(page, "attention");
    const region = page.getByRole("region", { name: "At camp" });
    const cards = region.locator(".activity-card");
    await expect(cards).toHaveCount(3);
    await expect(cards.nth(0)).toContainText("Review an external action");
    await expect(cards.nth(1)).toContainText("Unblock the research quest");
    await expect(cards.nth(2)).toContainText("Design the Library review flow");
    await region.getByRole("button", { name: /show all attention/i }).click();
    await expect(cards).toHaveCount(4);
    await expect(cards.last()).toContainText("Review an archived source");
  });

  test("previews each workspace screen with the scenario dataset", async ({
    page,
  }) => {
    await openGallery(page, "full");
    const preview = page.getByRole("group", { name: "Preview screen" });
    for (const [screen, heading] of [
      ["Hideout", "Hideout"],
      ["Quests", "Quest board"],
      ["Crew", "Crew camp"],
      ["Library", "Library"],
    ] as const) {
      await preview.getByRole("button", { name: screen, exact: true }).click();
      await expect(
        page.getByRole("heading", { name: heading, level: 1 }),
      ).toBeVisible();
      await expect(
        preview.getByRole("button", { name: screen, exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
    }
  });

  for (const width of [320, 393, 768, 1024, 1440]) {
    test(`fits all scenarios and dialogs at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: width < 700 ? 844 : 900 });
      for (const slug of scenarios) {
        await page.goto(`/fixtures/${slug}`);
        await expect(
          page.getByRole("heading", { level: 1 }).first(),
        ).toBeVisible();
        await fitViewport(page);
        await expect(
          page.getByRole("button", { name: "Search", exact: true }).first(),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Capture", exact: true }).first(),
        ).toBeVisible();
      }
      for (const name of ["Search", "Capture"]) {
        await page.getByRole("button", { name, exact: true }).first().click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await fitViewport(page);
        await page.keyboard.press("Escape");
      }
    });
  }
});
