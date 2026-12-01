import { expect, test, type APIRequestContext } from "@playwright/test";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(async ({ baseURL }) => {
  test.skip(
    !isLocalTestTarget(baseURL),
    "Template tests require a disposable local database.",
  );
});

async function createProject(request: APIRequestContext, name: string) {
  const response = await request.post("/api/projects", {
    data: { requestId: crypto.randomUUID(), name },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).project as {
    id: string;
    version: number;
    state: string;
  };
}

async function archiveProject(
  request: APIRequestContext,
  project: { id: string; version: number; state: string },
) {
  if (project.state === "archived") return;
  await request.patch(`/api/projects/${project.id}`, {
    data: { version: project.version, state: "archived" },
  });
}

test("project template preview is read-only and apply is ordered, attributable and replay-safe", async ({
  request,
}) => {
  const templateResponse = await request.post("/api/templates/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `M13 template ${crypto.randomUUID()}`,
      description: "Fixture project template",
      quests: [
        { title: "First template quest", notes: "First notes", position: 0 },
        { title: "Second template quest", notes: "Second notes", position: 1 },
      ],
    },
  });
  expect(templateResponse.status()).toBe(201);
  const template = (await templateResponse.json()).template as {
    id: string;
    version: number;
    quests: Array<{ id: string; position: number }>;
    name: string;
  };
  const unexpectedTarget = await request.post(
    `/api/templates/${template.id}/preview`,
    {
      data: {
        mode: "project",
        templateVersion: template.version,
        targetProjectId: crypto.randomUUID(),
      },
    },
  );
  expect(unexpectedTarget.status()).toBe(400);
  const versionWithoutTarget = await request.post(
    `/api/templates/${template.id}/preview`,
    {
      data: {
        mode: "project",
        templateVersion: template.version,
        targetProjectVersion: 1,
      },
    },
  );
  expect(versionWithoutTarget.status()).toBe(400);
  const applyUnexpectedTarget = await request.post(
    `/api/templates/${template.id}/apply`,
    {
      data: {
        requestId: crypto.randomUUID(),
        mode: "project",
        templateVersion: template.version,
        targetProjectId: crypto.randomUUID(),
        projectRequestId: crypto.randomUUID(),
        questRequestIds: template.quests.map(() => crypto.randomUUID()),
      },
    },
  );
  expect(applyUnexpectedTarget.status()).toBe(400);
  const applyVersionWithoutTarget = await request.post(
    `/api/templates/${template.id}/apply`,
    {
      data: {
        requestId: crypto.randomUUID(),
        mode: "project",
        templateVersion: template.version,
        targetProjectVersion: 1,
        projectRequestId: crypto.randomUUID(),
        questRequestIds: template.quests.map(() => crypto.randomUUID()),
      },
    },
  );
  expect(applyVersionWithoutTarget.status()).toBe(400);
  const before = await (await request.get("/api/projects")).json();
  const preview = await request.post(`/api/templates/${template.id}/preview`, {
    data: { mode: "project", templateVersion: template.version },
  });
  expect(preview.ok()).toBeTruthy();
  expect(
    (await preview.json()).creates.quests.map(
      (quest: { position: number }) => quest.position,
    ),
  ).toEqual([0, 1]);
  const afterPreview = await (await request.get("/api/projects")).json();
  expect(afterPreview.projects).toHaveLength(before.projects.length);

  const projectRequestId = crypto.randomUUID();
  const questRequestIds = [crypto.randomUUID(), crypto.randomUUID()];
  const applyPayload = {
    requestId: crypto.randomUUID(),
    mode: "project",
    templateVersion: template.version,
    projectRequestId,
    questRequestIds,
  };
  const applied = await request.post(`/api/templates/${template.id}/apply`, {
    data: applyPayload,
  });
  expect(applied.status()).toBe(200);
  const result = await applied.json();
  expect(result.replayed).toBe(false);
  expect(result.questIds).toHaveLength(2);
  const project = (
    await (await request.get(`/api/projects/${result.projectId}`)).json()
  ).project;
  expect(project.sourceTemplate).toEqual({
    id: template.id,
    kind: "project",
    version: template.version,
  });
  const replay = await request.post(`/api/templates/${template.id}/apply`, {
    data: applyPayload,
  });
  expect(replay.status()).toBe(200);
  expect(await replay.json()).toMatchObject({
    replayed: true,
    projectId: result.projectId,
    questIds: result.questIds,
  });
  const changedReplay = await request.post(
    `/api/templates/${template.id}/apply`,
    {
      data: {
        ...applyPayload,
        questRequestIds: [crypto.randomUUID(), crypto.randomUUID()],
      },
    },
  );
  expect(changedReplay.status()).toBe(409);

  await archiveProject(request, project);
});

test("template apply rolls back all rows on request reuse and protects closed targets", async ({
  request,
}) => {
  const project = await createProject(
    request,
    `M13 target ${crypto.randomUUID()}`,
  );
  const projectTemplateResponse = await request.post(
    "/api/templates/projects",
    {
      data: {
        requestId: crypto.randomUUID(),
        name: `M13 rollback ${crypto.randomUUID()}`,
        quests: [
          { title: "First rollback quest" },
          { title: "Second rollback quest" },
        ],
      },
    },
  );
  expect(projectTemplateResponse.status()).toBe(201);
  const projectTemplate = (await projectTemplateResponse.json()).template as {
    id: string;
    version: number;
    name: string;
  };
  const reusedQuestRequestId = crypto.randomUUID();
  const existing = await request.post("/api/quests", {
    data: { requestId: reusedQuestRequestId, title: "Existing quest" },
  });
  expect(existing.status()).toBe(201);
  const failed = await request.post(
    `/api/templates/${projectTemplate.id}/apply`,
    {
      data: {
        requestId: crypto.randomUUID(),
        mode: "project",
        templateVersion: projectTemplate.version,
        projectRequestId: crypto.randomUUID(),
        questRequestIds: [crypto.randomUUID(), reusedQuestRequestId],
      },
    },
  );
  expect(failed.status()).toBe(409);
  const projects = await (await request.get("/api/projects")).json();
  expect(
    projects.projects.some(
      (item: { name: string }) => item.name === projectTemplate.name,
    ),
  ).toBeFalsy();
  const templateResponse = await request.post("/api/templates/quests", {
    data: { requestId: crypto.randomUUID(), title: "Target quest template" },
  });
  expect(templateResponse.status()).toBe(201);
  const template = (await templateResponse.json()).template as {
    id: string;
    version: number;
  };
  const currentPreview = await request.post(
    `/api/templates/${template.id}/preview`,
    {
      data: {
        mode: "quest",
        templateVersion: template.version,
        targetProjectId: project.id,
      },
    },
  );
  expect(currentPreview.ok()).toBeTruthy();
  const currentProject = await (
    await request.get(`/api/projects/${project.id}`)
  ).json();
  const stalePreview = await request.post(
    `/api/templates/${template.id}/preview`,
    {
      data: {
        mode: "quest",
        templateVersion: template.version,
        targetProjectId: project.id,
        targetProjectVersion: project.version + 1,
      },
    },
  );
  expect(stalePreview.status()).toBe(409);
  expect(
    await (await request.get(`/api/projects/${project.id}`)).json(),
  ).toEqual(currentProject);
  const omittedApplyVersion = await request.post(
    `/api/templates/${template.id}/apply`,
    {
      data: {
        requestId: crypto.randomUUID(),
        mode: "quest",
        templateVersion: template.version,
        targetProjectId: project.id,
        questRequestIds: [crypto.randomUUID()],
      },
    },
  );
  expect(omittedApplyVersion.status()).toBe(400);
  const archived = await request.patch(`/api/projects/${project.id}`, {
    data: { version: project.version, state: "archived" },
  });
  expect(archived.ok()).toBeTruthy();
  const closedTarget = await request.post(
    `/api/templates/${template.id}/apply`,
    {
      data: {
        requestId: crypto.randomUUID(),
        mode: "quest",
        templateVersion: template.version,
        targetProjectId: project.id,
        targetProjectVersion: project.version + 1,
        questRequestIds: [crypto.randomUUID()],
      },
    },
  );
  expect(closedTarget.status()).toBe(409);
});

test("template preview journey stays keyboard-safe across desktop and phone", async ({
  baseURL,
  page,
  request,
}, testInfo) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a local database.");
  test.skip(
    testInfo.project.name !== "desktop",
    "This journey sets both widths in one workspace.",
  );
  const projectResponse = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `M13 picked project ${crypto.randomUUID()}`,
    },
  });
  expect(projectResponse.status()).toBe(201);
  const project = (await projectResponse.json()).project as {
    id: string;
    version: number;
  };
  const reverseResponse = await request.post("/api/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: `M13 reverse version ${crypto.randomUUID()}`,
    },
  });
  expect(reverseResponse.status()).toBe(201);
  const reverseProject = (await reverseResponse.json()).project as {
    id: string;
    version: number;
  };
  const reverseUpdated = await request.patch(
    `/api/projects/${reverseProject.id}`,
    {
      data: {
        version: reverseProject.version,
        description: "Reverse version fixture",
      },
    },
  );
  expect(reverseUpdated.ok()).toBeTruthy();
  const reverseCurrent = (await reverseUpdated.json()).project as {
    version: number;
  };
  const templateTitle = `M13 UI template ${crypto.randomUUID()}`;
  const applyRequests: Record<string, unknown>[] = [];
  page.on("request", (outgoing) => {
    if (
      outgoing.method() === "POST" &&
      /\/api\/templates\/[^/]+\/apply$/.test(outgoing.url())
    ) {
      applyRequests.push(outgoing.postDataJSON() as Record<string, unknown>);
    }
  });
  try {
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.goto("/quests");
    await page.getByText("Planning tools", { exact: true }).click();
    await page
      .getByRole("button", { name: "New quest template", exact: true })
      .click();
    const createDialog = page.getByRole("dialog", {
      name: "New quest template",
    });
    await createDialog
      .getByLabel("Quest title", { exact: true })
      .fill(templateTitle);
    await createDialog
      .getByLabel("Notes", { exact: true })
      .fill("Review this starting point before applying it.");
    await createDialog
      .getByRole("button", { name: "Save template", exact: true })
      .click();
    const card = page.getByRole("article").filter({ hasText: templateTitle });
    await expect(card).toBeVisible();
    const questTemplate = (
      await (await request.get("/api/templates/quests")).json()
    ).templates.find(
      (item: { title: string }) => item.title === templateTitle,
    ) as {
      id: string;
      version: number;
    };
    const reverseMismatch = await request.post(
      `/api/templates/${questTemplate.id}/apply`,
      {
        data: {
          requestId: crypto.randomUUID(),
          mode: "quest",
          templateVersion: questTemplate.version,
          targetProjectId: project.id,
          targetProjectVersion: reverseCurrent.version,
          questRequestIds: [crypto.randomUUID()],
        },
      },
    );
    expect(reverseMismatch.status()).toBe(409);
    const previewButton = card.getByRole("button", {
      name: `Preview and apply ${templateTitle}`,
    });
    await previewButton.click();
    const preview = page.getByRole("dialog", {
      name: "Review template preview",
    });
    await expect(
      preview.getByText(templateTitle, { exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(previewButton).toBeFocused();

    await page.setViewportSize({ width: 393, height: 844 });
    await previewButton.click();
    const phonePreview = page.getByRole("dialog", {
      name: "Review template preview",
    });
    await phonePreview
      .getByRole("combobox", {
        name: "Add to project (optional)",
        exact: true,
      })
      .selectOption(project.id);
    await expect(phonePreview.getByText("idea project")).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(394);

    const changed = await request.patch(`/api/projects/${project.id}`, {
      data: {
        version: project.version,
        description: "Changed while reviewing",
      },
    });
    expect(changed.ok()).toBeTruthy();
    await phonePreview
      .getByRole("button", { name: "Apply reviewed template", exact: true })
      .click();
    await expect(phonePreview.getByText("preview is stale")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(phonePreview).toHaveCount(0);
    const reopen = page.getByRole("button", {
      name: "Reopen exact apply",
      exact: true,
    });
    await reopen.click();
    const reopened = page.getByRole("dialog", {
      name: "Review template preview",
    });
    await expect(reopened.getByText("preview is stale")).toBeVisible();
    await reopened
      .getByRole("button", { name: "Retry exact saved apply", exact: true })
      .click();
    await reopened
      .getByRole("button", { name: "Refresh preview", exact: true })
      .click();
    await expect(
      reopened.getByRole("button", {
        name: "Apply reviewed template",
        exact: true,
      }),
    ).toBeEnabled();
    await reopened
      .getByRole("button", { name: "Apply reviewed template", exact: true })
      .click();
    await expect(page).toHaveURL(/\/tasks\/[0-9a-f-]+$/i);
    expect(applyRequests).toHaveLength(3);
    expect(applyRequests[1]).toEqual(applyRequests[0]);
    expect(applyRequests[2].requestId).not.toBe(applyRequests[0].requestId);
    expect(applyRequests[2].questRequestIds).not.toEqual(
      applyRequests[0].questRequestIds,
    );
    const questId = new URL(page.url()).pathname.split("/").pop();
    const quest = (await (await request.get(`/api/quests/${questId}`)).json())
      .quest;
    expect(quest).toMatchObject({
      projectId: project.id,
      sourceTemplate: { kind: "quest" },
    });
    const overview = (
      await (await request.get(`/api/projects/${project.id}`)).json()
    ).quests as Array<{ title: string }>;
    expect(
      overview.filter((item) => item.title === templateTitle),
    ).toHaveLength(1);
  } finally {
    const current = (
      await (await request.get(`/api/projects/${project.id}`)).json()
    ).project;
    await request.patch(`/api/projects/${project.id}`, {
      data: { state: "archived", version: current.version },
    });
    const reverseLatest = (
      await (await request.get(`/api/projects/${reverseProject.id}`)).json()
    ).project;
    await request.patch(`/api/projects/${reverseProject.id}`, {
      data: { state: "archived", version: reverseLatest.version },
    });
  }
});

test("stale template preview offers refresh before any saved apply", async ({
  baseURL,
  page,
  request,
}, testInfo) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Use the disposable test database.",
  );
  test.skip(
    testInfo.project.name !== "desktop",
    "This journey uses one shared browser context.",
  );
  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
  const title = `M13 stale preview ${crypto.randomUUID()}`;
  const created = await request.post("/api/templates/quests", {
    data: { requestId: crypto.randomUUID(), title },
  });
  expect(created.status()).toBe(201);
  const template = (await created.json()).template as {
    id: string;
    version: number;
  };
  try {
    await page.goto("/quests");
    await page.getByText("Planning tools", { exact: true }).click();
    const card = page.getByRole("article").filter({ hasText: title });
    await card
      .getByRole("button", { name: `Preview and apply ${title}` })
      .click();
    const preview = page.getByRole("dialog", {
      name: "Review template preview",
    });
    await expect(preview.getByText(title, { exact: true })).toBeVisible();
    const beforeApply = await (await request.get("/api/quests")).json();
    const refreshedTitle = `${title} refreshed`;
    const mutation = await sql`
      UPDATE quest_templates
      SET title=${refreshedTitle}, version=${template.version + 1}, updated_at=NOW()
      WHERE owner_key='local' AND id=${template.id} AND version=${template.version}
      RETURNING id, version
    `;
    expect(mutation).toHaveLength(1);
    expect(mutation[0].version).toBe(template.version + 1);

    const staleApply = page.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/templates/${template.id}/apply`) &&
        response.request().method() === "POST",
    );
    await preview
      .getByRole("button", { name: "Apply reviewed template", exact: true })
      .click();
    expect((await staleApply).status()).toBe(409);
    await expect(
      preview.getByText("The preview is stale. Refresh it before applying.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      preview.getByRole("button", {
        name: "Refresh preview",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      preview.getByRole("button", {
        name: "Apply reviewed template",
        exact: true,
      }),
    ).toBeDisabled();
    const afterStaleApply = await (await request.get("/api/quests")).json();
    expect(afterStaleApply.quests).toHaveLength(beforeApply.quests.length);
    expect(
      afterStaleApply.quests.some(
        (quest: { title: string }) => quest.title === refreshedTitle,
      ),
    ).toBeFalsy();
    await preview
      .getByRole("button", { name: "Refresh preview", exact: true })
      .click();
    await expect(
      preview.getByText(refreshedTitle, { exact: true }),
    ).toBeVisible();
    await expect(
      preview.getByRole("button", {
        name: "Apply reviewed template",
        exact: true,
      }),
    ).toBeEnabled();
    const refreshedApply = page.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/templates/${template.id}/apply`) &&
        response.request().method() === "POST",
    );
    await preview
      .getByRole("button", { name: "Apply reviewed template", exact: true })
      .click();
    expect((await refreshedApply).status()).toBe(200);
    await expect(page).toHaveURL(/\/tasks\/[0-9a-f-]+$/i);
    const afterApply = await (await request.get("/api/quests")).json();
    expect(
      afterApply.quests.filter(
        (quest: { title: string }) => quest.title === refreshedTitle,
      ),
    ).toHaveLength(1);
  } finally {
    await sql.end();
  }
});

test("template apply replays every request identity after a lost response", async ({
  baseURL,
  page,
  request,
}, testInfo) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a local database.");
  test.skip(
    testInfo.project.name !== "desktop",
    "This journey sets one shared browser context.",
  );
  const title = `M13 lost response ${crypto.randomUUID()}`;
  const created = await request.post("/api/templates/projects", {
    data: {
      requestId: crypto.randomUUID(),
      name: title,
      quests: [
        { title: "Recovered first quest" },
        { title: "Recovered second quest" },
      ],
    },
  });
  expect(created.status()).toBe(201);
  await created.json();
  const applyRequests: Record<string, unknown>[] = [];
  let lostResponse = true;
  let previewUnavailable = false;
  await page.route("**/api/templates/*/preview", async (route) => {
    if (!previewUnavailable) {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        error: "This template changed. Review the latest version.",
      }),
    });
  });
  await page.route("**/api/templates/*/apply", async (route) => {
    const payload = route.request().postDataJSON() as Record<string, unknown>;
    applyRequests.push(payload);
    if (!lostResponse) {
      await route.continue();
      return;
    }
    lostResponse = false;
    const committed = await request.post(route.request().url(), {
      data: payload,
    });
    expect(committed.ok()).toBeTruthy();
    await route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: "Simulated lost response." }),
    });
  });
  try {
    await page.goto("/quests");
    await page.getByText("Planning tools", { exact: true }).click();
    const card = page.getByRole("article").filter({ hasText: title });
    await card
      .getByRole("button", { name: `Preview and apply ${title}` })
      .click();
    const preview = page.getByRole("dialog", {
      name: "Review template preview",
    });
    await preview
      .getByRole("button", { name: "Apply reviewed template", exact: true })
      .click();
    await expect(preview.getByText("Simulated lost response.")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(preview).toHaveCount(0);
    previewUnavailable = true;
    await page.goto("/quests");
    await page.getByText("Planning tools", { exact: true }).click();
    const reopen = page.getByRole("button", {
      name: "Reopen exact apply",
      exact: true,
    });
    await expect(reopen).toBeVisible();
    await reopen.click();
    const reopened = page.getByRole("dialog", {
      name: "Review template preview",
    });
    await expect(
      reopened.getByText("saved preview is stale", { exact: false }),
    ).toBeVisible();
    await expect(
      reopened.getByRole("button", { name: "Refresh preview", exact: true }),
    ).toHaveCount(0);
    await reopened
      .getByRole("button", {
        name: "Retry exact saved apply",
        exact: true,
      })
      .click();
    await expect(
      reopened.getByRole("link", { name: "Open first created task" }),
    ).toBeVisible();
    await reopened
      .getByRole("link", { name: "Open resulting project" })
      .click();
    await expect(page).toHaveURL(/\/quests\/projects\/[0-9a-f-]+$/i);
    expect(applyRequests).toHaveLength(2);
    for (const key of ["requestId", "projectRequestId", "questRequestIds"]) {
      expect(applyRequests[1][key]).toEqual(applyRequests[0][key]);
    }
    const projectId = new URL(page.url()).pathname.split("/").pop();
    const projects = (await (await request.get("/api/projects")).json())
      .projects as Array<{ id: string; name: string }>;
    expect(projects.filter((project) => project.name === title)).toHaveLength(
      1,
    );
    const createdProject = projects.find((project) => project.id === projectId);
    expect(createdProject?.name).toBe(title);
    const overview = (
      await (await request.get(`/api/projects/${projectId}`)).json()
    ).quests as Array<{ title: string }>;
    expect(
      overview.filter((quest) => quest.title === "Recovered first quest"),
    ).toHaveLength(1);
    expect(
      overview.filter((quest) => quest.title === "Recovered second quest"),
    ).toHaveLength(1);
  } finally {
    await page.unroute("**/api/templates/*/preview");
    await page.unroute("**/api/templates/*/apply");
    if (/\/quests\/projects\/[0-9a-f-]+$/i.test(page.url())) {
      const projectId = new URL(page.url()).pathname.split("/").pop();
      const current = (
        await (await request.get(`/api/projects/${projectId}`)).json()
      ).project;
      await request.patch(`/api/projects/${projectId}`, {
        data: { state: "archived", version: current.version },
      });
    }
  }
});

test("malformed persisted template intent is cleared without resubmission", async ({
  baseURL,
  page,
}, testInfo) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a local database.");
  test.skip(
    testInfo.project.name !== "desktop",
    "This storage recovery check uses one workspace.",
  );
  await page.addInitScript(() => {
    sessionStorage.setItem(
      "momentum:template-apply-intent:v1",
      JSON.stringify({
        mode: "quest",
        templateId: "00000000-0000-4000-8000-000000000001",
        templateVersion: 1,
        targetProjectId: null,
        targetProjectVersion: 1,
        requestId: "00000000-0000-4000-8000-000000000002",
        questRequestIds: ["00000000-0000-4000-8000-000000000003"],
        childTemplateIds: ["00000000-0000-4000-8000-000000000004"],
      }),
    );
  });
  await page.goto("/quests");
  await page.getByText("Planning tools", { exact: true }).click();
  await expect(
    page.getByText(
      "A saved template apply intent was invalid and has been cleared.",
      { exact: false },
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Reopen exact apply", exact: true }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      sessionStorage.getItem("momentum:template-apply-intent:v1"),
    ),
  ).toBeNull();
});
