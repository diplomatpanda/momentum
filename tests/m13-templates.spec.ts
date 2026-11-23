import { expect, test, type APIRequestContext } from "@playwright/test";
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
