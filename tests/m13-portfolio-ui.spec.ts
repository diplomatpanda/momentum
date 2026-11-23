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

async function createProject(request: APIRequestContext) {
  const response = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `M13 UI ${crypto.randomUUID()}`,
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).project as { id: string };
}

async function createQuest(request: APIRequestContext, projectId: string) {
  const response = await request.post("/api/quests", {
    data: {
      requestId: crypto.randomUUID(),
      title: `M13 UI quest ${crypto.randomUUID()}`,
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
  await page.goto("/quests");
  await expect(
    page.getByRole("heading", { name: "Portfolio planning" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
}

test.describe("M13 portfolio UI", () => {
  test.beforeEach(async ({ baseURL }, testInfo) => {
    test.skip(
      !integrationReady(baseURL),
      `Use a local disposable database for ${testInfo.project.name} portfolio UI coverage.`,
    );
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
      await openPortfolio(page);
      const firstPriority = page.getByLabel(`${first.title} priority`);
      await firstPriority.focus();
      await expect(firstPriority).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(page.getByLabel(`${first.title} status`)).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(
        page.getByLabel(`${first.title} target start`),
      ).toBeFocused();

      await request.patch(`/api/quests/${second.id}`, {
        data: { version: second.version, priority: 1 },
      });
      await firstPriority.selectOption("4");
      await page.getByLabel(`${second.title} priority`).selectOption("3");
      await page.getByRole("button", { name: /Save selected \(2\)/ }).click();

      await expect(
        page.locator(".portfolio-review-bar [role=status]"),
      ).toContainText("1 change saved. Review 1 conflict.");
      await expect(firstPriority).toHaveValue("4");
      await expect(page.getByLabel(`${second.title} priority`)).toHaveValue(
        "3",
      );
      await expect(page.getByText("Needs review").first()).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Quest detail" }).first(),
      ).toBeVisible();
      await expect(page.getByText("· v2").last()).toBeVisible();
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
      await openPortfolio(page);
      await page.getByLabel(`${quest.title} priority`).selectOption("4");
      await page.route("**/api/portfolio/batch", async (route) => {
        await route.fetch();
        intercepted = true;
        await route.abort("connectionreset");
      });
      await page.getByRole("button", { name: /Save selected \(1\)/ }).click();
      await expect(page.getByRole("alert")).toContainText("Could not save");
      expect(intercepted).toBe(true);
      await page.unroute("**/api/portfolio/batch");

      await page.getByRole("button", { name: /Save selected \(1\)/ }).click();
      await expect(
        page.locator(".portfolio-review-bar [role=status]"),
      ).toContainText("1 change saved.");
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
