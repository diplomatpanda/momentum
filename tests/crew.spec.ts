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
  await expect(
    page.getByRole("heading", { name: "Runs", exact: true }),
  ).toBeVisible();
});

test("companion profile keeps its own run history without an all-runs link", async ({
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
    const history = page.getByRole("list", { name: "Run history" });
    await expect(
      history.getByRole("link", { name: new RegExp(scoutGoal) }),
    ).toHaveAttribute("href", `/runs/${scoutRunId}`);
    await expect(history.getByText(patchGoal)).toHaveCount(0);
    await expect(page.getByRole("link", { name: /View all/ })).toHaveCount(0);
  } finally {
    await sql`DELETE FROM agent_runs WHERE id IN (${scoutRunId},${patchRunId})`;
    await sql`DELETE FROM quests WHERE id IN (${scoutQuestId},${patchQuestId})`;
    await sql.end();
  }
});

test("edits a companion profile and reports a stale draft conflict", async ({
  page,
  request,
  baseURL,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop" ||
      !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Use a disposable local database.",
  );
  const { agents } = await (await request.get("/api/crew")).json();
  const scout = agents.find(
    (agent: { templateId: string }) => agent.templateId === "scout",
  );
  const endpoint = `/api/crew/${scout.id}`;
  const savedElsewhere = `Edited elsewhere ${crypto.randomUUID()}`;
  const draft = `Keep draft ${crypto.randomUUID()}`;
  try {
    await page.goto(`/crew/${scout.id}`);
    const editor = page.getByRole("textbox", {
      name: "Instructions",
    });
    await expect(editor).toHaveValue(scout.instructions);
    await editor.fill(draft);
    expect(
      (
        await request.patch(endpoint, {
          data: { version: scout.version, instructions: savedElsewhere },
        })
      ).ok(),
    ).toBe(true);
    const save = page.getByRole("button", { name: "Save profile" });
    await save.click();
    await expect(
      page.getByRole("status").filter({ hasText: "changed elsewhere" }),
    ).toBeVisible();
    await expect(editor).toHaveValue(draft);
    await page.reload();
    await expect(
      page.getByRole("textbox", { name: "Instructions" }),
    ).toHaveValue(savedElsewhere);
  } finally {
    const { agent } = await (await request.get(endpoint)).json();
    if (agent.instructions !== scout.instructions) {
      expect(
        (
          await request.patch(endpoint, {
            data: { version: agent.version, instructions: scout.instructions },
          })
        ).ok(),
      ).toBe(true);
    }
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

test("saves a companion's default harness and rejects stale or unknown settings", async ({
  page,
  request,
  baseURL,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop" ||
      !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Use a disposable local database.",
  );
  const { agents } = await (await request.get("/api/crew")).json();
  const muse = agents.find(
    (agent: { templateId: string }) => agent.templateId === "muse",
  );
  const endpoint = `/api/crew/${muse.id}`;
  try {
    await page.goto(`/crew/${muse.id}`);
    await page.getByText("Runner and permissions", { exact: true }).click();
    const harness = page.getByRole("combobox", { name: "Default harness" });
    await expect(harness).toHaveValue("opencode-go");
    await harness.selectOption("mock");
    await page.getByRole("button", { name: "Save harness" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Default harness saved." }),
    ).toBeVisible();
    await page.reload();
    await page.getByText("Runner and permissions", { exact: true }).click();
    await expect(harness).toHaveValue("mock");

    const { agent } = await (await request.get(endpoint)).json();
    expect(agent).toMatchObject({
      defaultHarnessId: "mock",
      version: muse.version + 1,
      enabled: muse.enabled,
    });
    const stale = await request.patch(endpoint, {
      data: { version: muse.version, defaultHarnessId: "opencode-go" },
    });
    expect(stale.status()).toBe(409);
    const unknown = await request.patch(endpoint, {
      data: { version: agent.version, defaultHarnessId: "unknown-runner" },
    });
    expect(unknown.status()).toBe(400);
  } finally {
    const { agent } = await (await request.get(endpoint)).json();
    if (agent.defaultHarnessId !== muse.defaultHarnessId) {
      const restored = await request.patch(endpoint, {
        data: {
          version: agent.version,
          defaultHarnessId: muse.defaultHarnessId,
        },
      });
      expect(restored.ok()).toBe(true);
    }
  }
});

test("creates a custom Crew profile with a pinned skill and inherited prompt", async ({
  page,
  request,
  baseURL,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop" ||
      !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL ||
      process.env.MOMENTUM_WORKER_TEST !== "1",
    "Use a disposable local database with the worker enabled.",
  );
  const suffix = crypto.randomUUID().slice(0, 8);
  const name = `Custom Scout ${suffix}`;
  const skillName = `Review skill ${suffix}`;
  const skillBody = "Use a short, evidence-backed checklist.";
  let agentId = "";
  try {
    await page.goto("/crew/new");
    const editor = page.locator("form.simulation-form").first();
    await editor.getByLabel("Name").fill(name);
    await editor.getByLabel("Role").fill("Release helper");
    await editor.getByLabel("Purpose").fill("Review release readiness.");
    await editor
      .getByLabel("Instructions")
      .fill("Keep the review concise and grounded in the supplied context.");
    await editor.getByLabel(/Specialties/).fill("release, review");
    await editor.getByRole("button", { name: "Save profile" }).click();
    await expect(page).toHaveURL(/\/crew\/[0-9a-f-]+$/);
    agentId = new URL(page.url()).pathname.split("/").pop()!;

    const initial = await (await request.get(`/api/crew/${agentId}`)).json();
    const harnessPatch = await request.patch(`/api/crew/${agentId}`, {
      data: {
        version: initial.agent.version,
        defaultHarnessId: "mock",
      },
    });
    expect(harnessPatch.ok()).toBeTruthy();
    await page.reload();
    await page.getByRole("button", { name: "Recruit profile" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Profile recruited." }),
    ).toBeVisible();
    await page.getByText("Runner and permissions", { exact: true }).click();
    await page.getByText("Permissions", { exact: true }).click();
    const draftGrant = page.getByRole("checkbox", {
      name: /write draft/,
    });
    await expect(draftGrant).toBeEnabled();
    await draftGrant.click();
    await expect(draftGrant).toBeChecked();
    await expect(
      page.getByText("Ready for tasks", { exact: true }),
    ).toBeVisible();

    const catalog = page
      .locator("details")
      .filter({ hasText: "Asset catalog" });
    await catalog.locator("summary").click();
    await catalog.getByLabel("New asset name").fill(skillName);
    await catalog.getByLabel("Body").fill(skillBody);
    await catalog.getByRole("button", { name: "Create asset" }).click();
    await expect(
      catalog.getByRole("status").filter({ hasText: "Asset created" }),
    ).toBeVisible();
    await page.reload();
    const profile = page.locator("form.simulation-form").first();
    const skill = profile.getByRole("checkbox", {
      name: new RegExp(skillName),
    });
    await skill.check();
    await profile.getByRole("button", { name: "Save asset pins" }).click();
    await expect(
      profile.getByRole("status").filter({ hasText: "Asset pins saved" }),
    ).toBeVisible();

    const refreshedCatalog = page
      .locator("details")
      .filter({ hasText: "Asset catalog" });
    await refreshedCatalog.locator("summary").click();
    const assetRow = refreshedCatalog.locator(".simulation-form").filter({
      hasText: skillName,
    });
    await assetRow.getByRole("button", { name: "Edit asset" }).click();
    await assetRow.getByLabel("Asset text").fill(`${skillBody} Publish v2.`);
    await assetRow.getByRole("button", { name: "Publish version" }).click();
    await expect(
      refreshedCatalog.getByRole("status").filter({ hasText: "Asset updated" }),
    ).toBeVisible();

    const updatePin = profile.getByRole("checkbox", {
      name: `Update ${skillName} to v2`,
    });
    await expect(updatePin).toBeVisible();
    const readAgent = async () =>
      (await (await request.get(`/api/crew/${agentId}`)).json()).agent;
    const pinned = await readAgent();
    const savedPins = await request.put(`/api/crew/${agentId}/assets`, {
      data: {
        version: pinned.version,
        assetIds: pinned.assetRefs.map(({ id }: { id: string }) => id),
      },
    });
    expect(savedPins.ok()).toBeTruthy();
    expect((await savedPins.json()).agent.assetRefs).toContainEqual(
      expect.objectContaining({ name: skillName, version: 1 }),
    );
    await page.reload();
    await updatePin.check();
    await profile.getByRole("button", { name: "Save asset pins" }).click();
    await expect
      .poll(async () => (await readAgent()).assetRefs)
      .toContainEqual(expect.objectContaining({ name: skillName, version: 2 }));

    const prompt = page.getByLabel("Prompt template");
    const originalPrompt = await prompt.inputValue();
    await prompt.fill(`${originalPrompt}\nPrefer the pinned review skill.`);
    await page.getByRole("button", { name: "Save prompt" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Prompt saved" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Use owner default" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "inherits the owner prompt" }),
    ).toBeVisible();
    await expect(page.getByText("Using the owner default.")).toBeVisible();

    await page.getByRole("button", { name: "Archive profile" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Profile archived" }),
    ).toBeVisible();
    const archived = await (await request.get(`/api/crew/${agentId}`)).json();
    expect(archived.agent.archived).toBe(true);
  } finally {
    if (agentId) {
      const currentResponse = await request.get(`/api/crew/${agentId}`);
      if (currentResponse.ok()) {
        const current = await currentResponse.json();
        if (!current.agent.archived) {
          await request.patch(`/api/crew/${agentId}`, {
            data: { version: current.agent.version, archived: true },
          });
        }
      }
    }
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
