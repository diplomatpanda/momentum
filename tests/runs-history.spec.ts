import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import postgres from "postgres";

test.describe("Runs history", () => {
  test("switches review and history lanes and exposes filters", async ({
    page,
  }) => {
    await page.goto("/runs");
    await expect(
      page.getByRole("heading", { name: "Runs", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("banner").getByText("Runs", { exact: true }),
    ).toBeVisible();
    const views = page.getByRole("navigation", { name: "Run views" });
    await expect(
      views.getByRole("link", { name: "Needs review" }),
    ).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("combobox", { name: "Status" })).toHaveCount(0);
    await page.goto("/runs?lane=review&status=completed");
    await expect(page).toHaveURL(/\/runs\?lane=review&status=completed$/);
    await expect(page.getByRole("combobox", { name: "Status" })).toHaveCount(0);
    await expect(
      page
        .getByRole("navigation", { name: "Run views" })
        .getByRole("link", { name: "History" }),
    ).toHaveAttribute("href", "/runs?lane=history&status=completed");
    await views.getByRole("link", { name: "History" }).click();
    await expect(page).toHaveURL(/\/runs\?lane=history&status=completed$/);
    await expect(views.getByRole("link", { name: "History" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await page.locator(".runs-filter-panel > summary").click();
    await expect(
      page.getByRole("combobox", { name: "Companion" }),
    ).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Harness" })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Status" })).toBeVisible();
  });

  for (const width of [320, 393, 768, 1024, 1440]) {
    test(`fits at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: width < 700 ? 844 : 900 });
      await page.goto("/runs?lane=history");
      await expect(
        page.getByRole("heading", { name: "Runs", exact: true }),
      ).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      ).toBe(true);
      if (width === 393 || width === 1440) {
        const scan = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
          .analyze();
        expect(scan.violations.map(({ id }) => id)).toEqual([]);
      }
    });
  }
});

test("opens canonical Library review and the preserved earlier attempt", async ({
  page,
  request,
  baseURL,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop" ||
      !baseURL ||
      new URL(baseURL).hostname !== "127.0.0.1" ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Use a disposable local database.",
  );
  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
  const previous = crypto.randomUUID();
  const latest = crypto.randomUUID();
  const itemId = crypto.randomUUID();
  const title = "Enrichment history " + itemId.slice(0, 6);
  try {
    const [agent] = await sql`SELECT id FROM agents WHERE template_id='scout'`;
    await sql`INSERT INTO content_items(id,request_id,kind,title,body,captured_at,created_at,updated_at)
      VALUES(${itemId},${crypto.randomUUID()},'Note',${title},'Synthetic note',now(),now(),now())`;
    for (const [id, previousId, review, body] of [
      [previous, null, "discarded", "Earlier synthetic draft"],
      [latest, previous, "pending", "Latest synthetic draft"],
    ] as const) {
      await sql`INSERT INTO agent_runs(id,agent_id,request_id,previous_run_id,scenario,status,scope,adapter_id,
        model,run_kind,content_item_id,review_state,finished_at)
        VALUES(${id},${agent.id},${crypto.randomUUID()},${previousId},'draft','completed','{}','opencode-go',
        'opencode-go/deepseek-v4.1-flash','library_enrichment',${itemId},${review},now())`;
      await sql`INSERT INTO run_artifacts(id,run_id,body,checksum) VALUES(${crypto.randomUUID()},${id},${body},${crypto.randomUUID()})`;
    }
    await sql`INSERT INTO library_suggestions(id,content_item_id,run_id,item_version)
      VALUES(${crypto.randomUUID()},${itemId},${latest},1)`;
    const listPath = "/runs?lane=review&harnessId=opencode-go";
    await page.goto(listPath);
    await expect(
      page.getByRole("region", { name: "Runs", exact: true }),
    ).toBeVisible();
    const row = page.getByRole("listitem").filter({ hasText: title });
    await expect(row).toHaveCount(1);
    await row.getByRole("link", { name: "Review result" }).click();
    await expect(page).toHaveURL(new RegExp(latest + "\\?list="));
    await expect(page.getByText("Latest synthetic draft")).toBeVisible();
    await expect(page.locator(".crumb strong")).toHaveText("Runs / Run detail");
    await expect(
      page.getByRole("link", { name: "Tasks", exact: true }).first(),
    ).not.toHaveAttribute("aria-current", "page");
    const returnToRuns = page
      .getByRole("navigation", { name: "Run navigation" })
      .getByRole("link", { name: "All runs" });
    await expect(returnToRuns).toHaveAttribute("href", listPath + "&page=1");
    await page.goBack();
    await expect(page).toHaveURL(
      new RegExp("/runs\\?lane=review&harnessId=opencode-go$"),
    );
    await page.goto(listPath + "&q=" + encodeURIComponent(title) + "&next=1");
    await expect(page).toHaveURL(new RegExp(latest + "\\?list="));
    await expect(returnToRuns).toHaveAttribute("href", /q=Enrichment/);
    await page.goto(`/runs/${latest}`);
    await expect(
      page.getByRole("link", { name: "Review suggestion" }),
    ).toHaveAttribute("href", `/library/${itemId}#suggestions`);
    await page.getByRole("link", { name: "Previous attempt" }).click();
    await expect(page.getByText("Earlier synthetic draft")).toBeVisible();
    await returnToRuns.click();
    await expect(page).toHaveURL(/\/runs$/);
    expect((await request.get("/api/runs/" + previous)).ok()).toBeTruthy();
  } finally {
    await sql`DELETE FROM content_items WHERE id=${itemId}`;
    await sql.end();
  }
});

test("keeps review results and pagination stable across the legacy status query", async ({
  page,
  baseURL,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop" ||
      !baseURL ||
      new URL(baseURL).hostname !== "127.0.0.1" ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Use a disposable local database.",
  );
  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
  const agentId = crypto.randomUUID();
  const templateId = `review-pagination-${agentId}`;
  const itemIds: string[] = [];
  const runIds: string[] = [];
  try {
    await sql`INSERT INTO agents(id,template_id,name,role,purpose,enabled)
      VALUES(${agentId},${templateId},${`Review pagination ${agentId.slice(0, 6)}`},'Test companion','Synthetic pagination fixture',false)`;
    for (let index = 0; index < 26; index += 1) {
      const itemId = crypto.randomUUID();
      const runId = crypto.randomUUID();
      itemIds.push(itemId);
      runIds.push(runId);
      await sql`INSERT INTO content_items(id,request_id,kind,title,body,captured_at,created_at,updated_at)
        VALUES(${itemId},${crypto.randomUUID()},'Note',${`Review page ${index + 1}`},'Synthetic review item',now(),now(),now())`;
      await sql`INSERT INTO agent_runs(id,agent_id,request_id,scenario,status,scope,adapter_id,
        model,run_kind,content_item_id,review_state,finished_at)
        VALUES(${runId},${agentId},${crypto.randomUUID()},'draft','completed','{}','opencode-go',
        'opencode-go/deepseek-v4.1-flash','library_enrichment',${itemId},'pending',now())`;
    }
    const history = "/runs?lane=history&agentId=" + agentId;
    await sql`UPDATE agent_runs SET previous_run_id=${runIds[0]} WHERE id=${runIds[25]}`;
    await page.goto(history);
    await expect(
      page.getByText("Earlier attempts (1)", { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Older runs" })).toHaveCount(0);
    const agentFilter = `agentId=${agentId}`;
    const cleanPath = `/runs?lane=review&${agentFilter}&harnessId=opencode-go`;
    const legacyPath = `/runs?lane=review&status=completed&${agentFilter}&harnessId=opencode-go`;
    await page.goto(cleanPath);
    await expect(page.locator(".runs-count")).toHaveText("26 runs");
    const firstPage = await page.getByRole("listitem").allTextContents();
    await expect(
      page.getByRole("link", { name: "Older runs" }),
    ).toHaveAttribute(
      "href",
      `/runs?lane=review&${agentFilter}&harnessId=opencode-go&page=2`,
    );
    await page.getByRole("link", { name: "Older runs" }).click();
    await expect(page).toHaveURL(
      new RegExp(
        `/runs\\?lane=review&${agentFilter}&harnessId=opencode-go&page=2$`,
      ),
    );
    await expect(page.locator(".runs-count")).toHaveText("26 runs · Page 2");
    const cleanSecondPage = await page.getByRole("listitem").allTextContents();
    await page.goto(legacyPath);
    await expect(page.locator(".runs-count")).toHaveText("26 runs");
    expect(await page.getByRole("listitem").allTextContents()).toEqual(
      firstPage,
    );
    await expect(
      page.getByRole("link", { name: "Older runs" }),
    ).toHaveAttribute(
      "href",
      `/runs?lane=review&${agentFilter}&harnessId=opencode-go&page=2`,
    );
    await page.getByRole("link", { name: "Older runs" }).click();
    await expect(page).toHaveURL(
      new RegExp(
        `/runs\\?lane=review&${agentFilter}&harnessId=opencode-go&page=2$`,
      ),
    );
    await expect(page.locator(".runs-count")).toHaveText("26 runs · Page 2");
    expect(await page.getByRole("listitem").allTextContents()).toEqual(
      cleanSecondPage,
    );
    await expect(page.getByRole("combobox", { name: "Status" })).toHaveCount(0);
  } finally {
    await sql`DELETE FROM agent_runs WHERE id IN ${sql(runIds)}`;
    await sql`DELETE FROM content_items WHERE id IN ${sql(itemIds)}`;
    await sql`DELETE FROM agents WHERE id=${agentId}`;
    await sql.end();
  }
});
