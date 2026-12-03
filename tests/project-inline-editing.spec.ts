import { expect, test, type APIRequestContext } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(({ baseURL }) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a disposable local workspace.");
});

async function createProject(request: APIRequestContext) {
  const response = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: "Project " + crypto.randomUUID(),
      description: "Original goal",
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).project as {
    id: string;
    name: string;
    version: number;
  };
}

async function archiveProject(request: APIRequestContext, id: string) {
  const endpoint = `/api/projects/${id}`;
  const { project } = await (await request.get(endpoint)).json();
  await request.patch(endpoint, {
    data: { version: project.version, state: "archived" },
  });
}

test("edits title and goal inline on the simplified project page", async ({
  page,
  request,
}, info) => {
  if (info.project.name === "phone")
    await page.setViewportSize({ width: 320, height: 844 });
  const project = await createProject(request);
  try {
    await page.goto(`/quests/projects/${project.id}`);
    const main = page.getByRole("main");
    await expect(
      main.getByRole("link", { name: "Tasks", exact: true }),
    ).toHaveCount(0);
    await expect(
      main.getByRole("navigation", { name: "Project sections" }),
    ).toHaveCount(0);
    for (const name of [
      "Resume",
      "Next actions",
      "Offline copy",
      "Milestones",
    ]) {
      await expect(
        main.getByRole("heading", { name, exact: true }),
      ).toHaveCount(0);
    }
    await expect(
      main.getByRole("heading", { name: "Tasks", exact: true }),
    ).toBeVisible();
    await expect(
      main.getByRole("heading", { name: "Quests", exact: true }),
    ).toBeVisible();
    await expect(
      main.getByRole("heading", { name: project.name, exact: true }),
    ).toBeVisible();
    await main
      .getByRole("button", { name: "Edit title", exact: true })
      .press("Enter");
    const title = main.getByRole("textbox", {
      name: "Project title",
      exact: true,
    });
    await expect(title).toBeFocused();
    await title.fill("Updated project title");
    await main.getByRole("button", { name: "Edit goal", exact: true }).click();
    const goal = main.getByRole("textbox", {
      name: "Project goal",
      exact: true,
    });
    await expect(goal).toBeFocused();
    await goal.fill("Updated project goal");
    await expect(main.getByRole("dialog")).toHaveCount(0);
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        response.url().endsWith(`/api/projects/${project.id}`),
    );
    await main.getByRole("button", { name: "Done", exact: true }).click();
    expect((await saved).ok()).toBeTruthy();
    await expect(
      main.getByRole("heading", { name: "Updated project title", exact: true }),
    ).toBeVisible();
    await page.reload();
    await expect(
      main.getByText("Updated project goal", { exact: true }),
    ).toBeVisible();
    await main
      .getByRole("button", { name: "Project details", exact: true })
      .click();
    await main
      .getByRole("combobox", { name: "Project state", exact: true })
      .selectOption("active");
    const savedDetails = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        response.url().endsWith(`/api/projects/${project.id}`),
    );
    await main
      .getByRole("button", { name: "Save details", exact: true })
      .click();
    expect((await savedDetails).ok()).toBeTruthy();
    await expect(main.getByText("Active", { exact: true })).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(page.viewportSize()!.width);
  } finally {
    await archiveProject(request, project.id);
  }
});

test("retains an inline draft when the project changes elsewhere", async ({
  page,
  request,
}) => {
  const project = await createProject(request);
  try {
    await page.goto(`/quests/projects/${project.id}`);
    await page.getByRole("button", { name: "Edit title", exact: true }).click();
    const title = page.getByRole("textbox", {
      name: "Project title",
      exact: true,
    });
    await title.fill("My draft title");
    const updated = await request.patch(`/api/projects/${project.id}`, {
      data: { version: project.version, description: "Goal saved elsewhere" },
    });
    expect(updated.ok()).toBeTruthy();
    const done = page.getByRole("button", { name: "Done", exact: true });
    await done.click();
    await expect(
      page.getByRole("button", { name: "Load latest", exact: true }),
    ).toBeVisible();
    await expect(title).toHaveValue("My draft title");
    await page
      .getByRole("button", { name: "Reapply my edits", exact: true })
      .click();
    await done.click();
    await expect(
      page.getByRole("heading", { name: "My draft title", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Goal saved elsewhere", { exact: true }),
    ).toBeVisible();
  } finally {
    await archiveProject(request, project.id);
  }
});
