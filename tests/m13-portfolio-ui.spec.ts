import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

function integrationReady(baseURL: string | undefined) {
  return Boolean(
    baseURL &&
    isLocalTestTarget(baseURL) &&
    process.env.TEST_DATABASE_URL &&
    process.env.TEST_DATABASE_URL === process.env.DATABASE_URL,
  );
}

async function createProject(
  request: APIRequestContext,
  name = `M13 UI ${crypto.randomUUID()}`,
) {
  const response = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name,
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).project as { id: string };
}

async function createQuest(
  request: APIRequestContext,
  projectId: string,
  title = `M13 UI quest ${crypto.randomUUID()}`,
) {
  const response = await request.post("/api/quests", {
    data: {
      requestId: crypto.randomUUID(),
      title,
      projectId,
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).quest as {
    id: string;
    version: number;
    title: string;
  };
}

async function removeFixtures(
  sql: ReturnType<typeof postgres>,
  projectId: string,
  questIds: string[],
) {
  await sql`DELETE FROM quests WHERE id = ANY(${questIds})`;
  await sql`DELETE FROM projects WHERE id=${projectId}`;
}

async function openPortfolio(page: Page) {
  const portfolio = page.getByRole("region", { name: "Portfolio planning" });
  await page.goto("/quests?view=portfolio");
  await expect(
    portfolio.getByRole("heading", { name: "Portfolio planning" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth + 1,
    ),
  ).toBe(true);
  return portfolio;
}

test.describe("M13 portfolio UI", () => {
  test.beforeEach(async ({ baseURL }, testInfo) => {
    test.skip(
      !integrationReady(baseURL),
      `Use a local disposable database for ${testInfo.project.name} portfolio UI coverage.`,
    );
  });

  test("keeps populated planning controls in view on narrow screens", async ({
    page,
    request,
  }) => {
    const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 2 });
    const projectTitle = `Garden${"Checkpoint".repeat(14)}`;
    const questTitle = `Review${"Notebook".repeat(14)}`;
    const project = await createProject(request, projectTitle);
    const quest = await createQuest(request, project.id, questTitle);
    try {
      const portfolio = await openPortfolio(page);
      const group = portfolio.locator(".portfolio-group").filter({
        has: page.getByRole("link", { name: projectTitle, exact: true }),
      });
      const end = group.getByLabel(`${questTitle} target end`);
      const nav = page.getByRole("navigation", { name: "Main navigation" });
      await expect(
        page
          .getByRole("navigation", { name: "Quests views" })
          .getByRole("link", { name: "Quests", exact: true }),
      ).toBeVisible();
      for (const width of [320, 393, 768, 1024, 1366]) {
        await test.step(`${width}px`, async () => {
          await page.setViewportSize({ width, height: 844 });
          expect(
            await portfolio.evaluate((element) => {
              const { clientWidth, scrollWidth } = document.documentElement;
              const controls = element.querySelectorAll(
                "button, select, input",
              );
              return (
                scrollWidth <= clientWidth + 1 &&
                Array.from(controls).every((control) => {
                  const rect = control.getBoundingClientRect();
                  return rect.left >= 0 && rect.right <= clientWidth + 1;
                })
              );
            }),
          ).toBe(true);
          await group.getByLabel(`${questTitle} target start`).focus();
          // Chromium can tab through individual segments of a native date field.
          for (let segment = 0; segment < 6; segment += 1) {
            if (
              await end.evaluate(
                (element) => element === document.activeElement,
              )
            )
              break;
            await page.keyboard.press("Tab");
          }
          await expect(end).toBeFocused();
          if (width < 1100) {
            await end.evaluate((element) =>
              element.scrollIntoView({ block: "end" }),
            );
            const inputBounds = (await end.boundingBox())!;
            const navBounds = (await nav.boundingBox())!;
            expect(inputBounds.y + inputBounds.height).toBeLessThanOrEqual(
              navBounds.y,
            );
          }
        });
      }
    } finally {
      await removeFixtures(sql, project.id, [quest.id]);
      await sql.end();
    }
  });

  test("supports keyboard editing and preserves only the stale draft in a mixed batch", async ({
    page,
    request,
  }) => {
    const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 2 });
    const project = await createProject(request);
    const first = await createQuest(request, project.id);
    const second = await createQuest(request, project.id);
    try {
      const portfolio = await openPortfolio(page);
      const firstPriority = portfolio.getByLabel(`${first.title} priority`);
      await firstPriority.focus();
      await expect(firstPriority).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(portfolio.getByLabel(`${first.title} status`)).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(
        portfolio.getByLabel(`${first.title} target start`),
      ).toBeFocused();

      await request.patch(`/api/quests/${second.id}`, {
        data: { version: second.version, priority: 1 },
      });
      await firstPriority.selectOption("4");
      await portfolio.getByLabel(`${second.title} priority`).selectOption("3");
      await portfolio
        .getByRole("button", { name: /Save selected \(2\)/ })
        .click();

      await expect(
        portfolio.locator(".portfolio-review-bar [role=status]"),
      ).toContainText("1 change saved. Review 1 conflict.");
      await expect(firstPriority).toHaveValue("4");
      await expect(
        portfolio.getByLabel(`${second.title} priority`),
      ).toHaveValue("3");
      await expect(portfolio.getByText("Needs review").first()).toBeVisible();
      await expect(
        portfolio
          .getByRole("link", { name: second.title, exact: true })
          .first(),
      ).toBeVisible();
      await expect(
        portfolio
          .getByLabel("Saved in this batch")
          .getByRole("link", { name: first.title }),
      ).toBeVisible();
      await expect(portfolio.getByText("· v2").last()).toBeVisible();
    } finally {
      await removeFixtures(sql, project.id, [first.id, second.id]);
      await sql.end();
    }
  });

  test("retries a committed batch with the same request and avoids duplicate history", async ({
    page,
    request,
  }) => {
    const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 2 });
    const project = await createProject(request);
    const quest = await createQuest(request, project.id);
    let intercepted = false;
    try {
      const portfolio = await openPortfolio(page);
      await portfolio.getByLabel(`${quest.title} priority`).selectOption("4");
      await page.route("**/api/portfolio/batch", async (route) => {
        await route.fetch();
        intercepted = true;
        await route.abort("blockedbyclient");
      });
      await portfolio
        .getByRole("button", { name: /Save selected \(1\)/ })
        .click();
      await expect(portfolio.getByRole("alert")).toContainText(
        "Your draft is still here. Retry Save selected; the same request will be replayed safely.",
      );
      expect(intercepted).toBe(true);
      await page.unroute("**/api/portfolio/batch");

      await portfolio
        .getByRole("button", { name: /Save selected \(1\)/ })
        .click();
      await expect(
        portfolio.getByText("1 change saved.", { exact: true }),
      ).toHaveAttribute("role", "status");
      const [eventCount] = await sql`
        SELECT count(*)::int AS count
        FROM project_events
        WHERE project_id=${project.id} AND event_type='portfolio_batch_applied'
      `;
      expect(eventCount.count).toBe(1);
    } finally {
      await page.unroute("**/api/portfolio/batch").catch(() => undefined);
      await removeFixtures(sql, project.id, [quest.id]);
      await sql.end();
    }
  });
});
