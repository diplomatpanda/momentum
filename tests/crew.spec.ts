import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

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

test("companion profile opens its resolved history without another companion", async ({
  baseURL,
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop" ||
      !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Use a disposable local database from the desktop test project.",
  );
  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
  const scoutQuestId = crypto.randomUUID();
  const patchQuestId = crypto.randomUUID();
  const scoutRunId = crypto.randomUUID();
  const patchRunId = crypto.randomUUID();
  const scoutGoal = `Resolved Scout history ${scoutRunId}`;
  const patchGoal = `Resolved Patch history ${patchRunId}`;
  try {
    const agents = await sql`
      SELECT id,template_id FROM agents
      WHERE template_id IN ('scout','patch')
      ORDER BY template_id
    `;
    const scout = agents.find((agent) => agent.template_id === "scout");
    const patch = agents.find((agent) => agent.template_id === "patch");
    expect(scout).toBeTruthy();
    expect(patch).toBeTruthy();
    await sql`
      INSERT INTO quests(id,request_id,title,status,created_at,updated_at)
      VALUES
        (${scoutQuestId},${crypto.randomUUID()},${scoutGoal},'done',now(),now()),
        (${patchQuestId},${crypto.randomUUID()},${patchGoal},'done',now(),now())
    `;
    await sql`
      INSERT INTO agent_runs(
        id,quest_id,agent_id,request_id,scenario,status,review_state,scope,
        adapter_id,model,finished_at
      ) VALUES
        (${scoutRunId},${scoutQuestId},${scout!.id},${crypto.randomUUID()},'draft',
          'completed','accepted',${sql.json({ goal: scoutGoal })},'mock','fixture/model',now()),
        (${patchRunId},${patchQuestId},${patch!.id},${crypto.randomUUID()},'draft',
          'completed','discarded',${sql.json({ goal: patchGoal })},'mock','fixture/model',now())
    `;

    await page.goto(`/crew/${scout!.id}`);
    const viewAll = page.getByRole("link", { name: /View all/ });
    await expect(viewAll).toHaveAttribute(
      "href",
      `/runs?lane=history&agentId=${scout!.id}`,
    );
    await viewAll.click();
    await expect(page).toHaveURL(
      new RegExp(`/runs\\?lane=history&agentId=${scout!.id}$`),
    );
    await expect(
      page.getByRole("listitem").filter({ hasText: scoutGoal }),
    ).toHaveCount(1);
    await expect(
      page.getByRole("listitem").filter({ hasText: patchGoal }),
    ).toHaveCount(0);

    await page.goto("/runs");
    await expect(
      page.getByRole("link", { name: "Needs review" }),
    ).toHaveAttribute("aria-current", "page");
    await expect(page.getByText(scoutGoal, { exact: true })).toHaveCount(0);
    await expect(page.getByText(patchGoal, { exact: true })).toHaveCount(0);
  } finally {
    await sql`DELETE FROM agent_runs WHERE id IN (${scoutRunId},${patchRunId})`;
    await sql`DELETE FROM quests WHERE id IN (${scoutQuestId},${patchQuestId})`;
    await sql.end();
  }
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

for (const width of widths) {
  test(`companion profile fits at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width < 700 ? 844 : 900 });
    await page.goto("/crew");
    const profile = page.getByRole("link", { name: "View profile" }).first();
    await profile.click();
    await expect(
      page.getByText("Companion profile", { exact: true }),
    ).toBeVisible();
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
