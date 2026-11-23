import { expect, test, type APIRequestContext } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

type Project = { id: string; version: number };
type Milestone = { id: string; version: number };
type Quest = { id: string; version: number };

test.beforeEach(async ({ baseURL }) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Completion trail browser checks require a disposable database.",
  );
});

async function createProject(request: APIRequestContext) {
  const response = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `Trail ${crypto.randomUUID()}`,
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).project as Project;
}

test("shows available trail links, then truthful unavailable history on phone and desktop", async ({
  request,
  page,
}) => {
  const project = await createProject(request);
  const milestoneResponse = await request.post(
    `/api/projects/${project.id}/milestones`,
    { data: { requestId: crypto.randomUUID(), title: "Ship" } },
  );
  expect(milestoneResponse.status()).toBe(201);
  let milestone = (await milestoneResponse.json()).milestone as Milestone;
  const questResponse = await request.post("/api/quests", {
    data: {
      requestId: crypto.randomUUID(),
      projectId: project.id,
      milestoneId: milestone.id,
      title: "Verify trail",
    },
  });
  expect(questResponse.status()).toBe(201);
  const quest = (await questResponse.json()).quest as Quest;
  const done = await request.patch(`/api/quests/${quest.id}`, {
    data: { version: quest.version, status: "done" },
  });
  expect(done.status()).toBe(200);
  const doneQuest = (await done.json()).quest as Quest;
  try {
    const completion = await request.patch(
      `/api/projects/${project.id}/milestones/${milestone.id}`,
      { data: { version: milestone.version, completed: true } },
    );
    expect(completion.status()).toBe(200);
    milestone = (await completion.json()).milestone as Milestone;

    await page.goto(`/quests/projects/${project.id}`);
    const trail = page.getByRole("region", { name: "Completion trail" });
    await expect(trail).toBeVisible();
    await expect(
      trail.getByRole("link", { name: quest.id.slice(0, 8) }),
    ).toHaveAttribute("href", `/quests/${quest.id}`);
    await expect(page.locator("body")).toHaveJSProperty(
      "scrollWidth",
      await page.evaluate(() => window.innerWidth),
    );

    const regroup = await request.patch(`/api/quests/${quest.id}`, {
      data: { version: doneQuest.version, milestoneId: null },
    });
    expect(regroup.status()).toBe(200);
    const reopen = await request.patch(
      `/api/projects/${project.id}/milestones/${milestone.id}`,
      { data: { version: milestone.version, completed: false } },
    );
    expect(reopen.status()).toBe(200);
    await page.reload();
    const unavailableTrail = page.getByRole("region", {
      name: "Completion trail",
    });
    await expect(unavailableTrail).toContainText(
      "historical quest unavailable",
    );
    await expect(
      unavailableTrail.getByRole("link", { name: quest.id.slice(0, 8) }),
    ).toHaveCount(0);

    const archive = await request.patch(`/api/projects/${project.id}`, {
      data: { version: project.version, state: "archived" },
    });
    expect(archive.status()).toBe(200);
    await page.reload();
    await expect(
      page.getByRole("region", { name: "Completion trail" }),
    ).toContainText("historical quest unavailable");
  } finally {
    const current = await (
      await request.get(`/api/projects/${project.id}`)
    ).json();
    if (current.project.state !== "archived") {
      await request.patch(`/api/projects/${project.id}`, {
        data: { version: current.project.version, state: "archived" },
      });
    }
  }
});
