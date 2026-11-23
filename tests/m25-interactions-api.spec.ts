import { expect, test, type APIRequestContext } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(async ({ baseURL }, testInfo) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL ||
      testInfo.project.name !== "desktop",
    "M25 interaction API tests require one local disposable database run.",
  );
});

function id() {
  return crypto.randomUUID();
}

async function createPerson(request: APIRequestContext) {
  const response = await request.post("/api/people", {
    data: { requestId: id(), displayName: `M25 API Person ${id()}` },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).person as { id: string; version: number };
}

test("serves owner-scoped interactions with source, replay, and stale guards", async ({
  request,
}) => {
  const person = await createPerson(request);
  const sourceResponse = await request.post("/api/library", {
    data: { requestId: id(), text: `M25 API source ${id()}` },
  });
  expect(sourceResponse.status()).toBe(201);
  const source = (await sourceResponse.json()).item as {
    id: string;
    version: number;
  };
  const requestId = id();
  const createPayload = {
    requestId,
    occurredAt: "2026-11-23T15:00:00.000Z",
    summary: "API interaction summary",
    channel: "email",
    followUpOn: "2026-11-30",
    sourceItemId: source.id,
    sourceItemVersion: source.version,
    provenance: [
      {
        fieldName: "summary",
        sourceItemId: source.id,
        sourceItemVersion: source.version,
        sourceLocator: "body[0:24]",
        importBatchKey: "m25-api-fixture",
      },
    ],
  };
  const createdResponse = await request.post(
    `/api/people/${person.id}/interactions`,
    { data: createPayload },
  );
  expect(createdResponse.status()).toBe(201);
  const created = (await createdResponse.json()).interaction as {
    id: string;
    version: number;
  };

  const listed = await request.get(`/api/people/${person.id}/interactions`);
  expect(listed.status()).toBe(200);
  const listedInteraction = (await listed.json()).interactions.find(
    (item: { id: string }) => item.id === created.id,
  );
  expect(listedInteraction).toEqual(
    expect.objectContaining({
      sourceItemId: source.id,
      sourceItemVersion: source.version,
      provenanceCount: 1,
    }),
  );

  const detail = await request.get(
    `/api/people/${person.id}/interactions/${created.id}`,
  );
  expect((await detail.json()).interaction.provenance).toHaveLength(1);

  const updated = await request.patch(
    `/api/people/${person.id}/interactions/${created.id}`,
    { data: { version: 1, summary: "Corrected API summary." } },
  );
  expect(updated.status()).toBe(200);
  expect((await updated.json()).interaction.version).toBe(2);

  const stale = await request.patch(
    `/api/people/${person.id}/interactions/${created.id}`,
    { data: { version: 1, summary: "Stale API summary." } },
  );
  expect(stale.status()).toBe(409);
  expect((await stale.json()).interaction.summary).toBe(
    "Corrected API summary.",
  );

  const replay = await request.post(`/api/people/${person.id}/interactions`, {
    data: createPayload,
  });
  expect(replay.status()).toBe(200);
  expect((await replay.json()).interaction.version).toBe(2);

  const halfSource = await request.post(
    `/api/people/${person.id}/interactions`,
    {
      data: {
        requestId: id(),
        occurredAt: "2026-11-23T15:00:00.000Z",
        summary: "Invalid source pair",
        channel: "email",
        sourceItemId: source.id,
      },
    },
  );
  expect(halfSource.status()).toBe(400);

  const denied = await request.post(`/api/people/${person.id}/interactions`, {
    headers: { origin: "https://unrelated.example" },
    data: createPayload,
  });
  expect(denied.status()).toBe(403);
});

test("groups relationships and removes a link through versioned HTTP replay", async ({
  request,
}) => {
  const person = await createPerson(request);
  const projectResponse = await request.post("/api/projects", {
    data: { requestId: id(), name: `M25 API project ${id()}` },
  });
  expect(projectResponse.status()).toBe(201);
  const project = (await projectResponse.json()).project as { id: string };
  const requestId = id();
  const createdResponse = await request.post(
    `/api/people/${person.id}/relationships`,
    {
      data: { requestId, targetKind: "project", targetId: project.id },
    },
  );
  expect(createdResponse.status()).toBe(201);
  const relationship = (await createdResponse.json()).relationship as {
    id: string;
    version: number;
  };

  const replay = await request.post(`/api/people/${person.id}/relationships`, {
    data: { requestId, targetKind: "project", targetId: project.id },
  });
  expect(replay.status()).toBe(200);

  const alteredReplay = await request.post(
    `/api/people/${person.id}/relationships`,
    { data: { requestId, targetKind: "project", targetId: id() } },
  );
  expect(alteredReplay.status()).toBe(409);

  const grouped = await request.get(`/api/people/${person.id}/relationships`);
  expect((await grouped.json()).relationships.projects).toEqual([
    expect.objectContaining({
      id: relationship.id,
      targetId: project.id,
      title: expect.stringContaining("M25 API project"),
    }),
  ]);

  const removalRequest = id();
  const removed = await request.delete(
    `/api/people/${person.id}/relationships/${relationship.id}`,
    { data: { requestId: removalRequest, version: 1 } },
  );
  expect(removed.status()).toBe(200);
  expect((await removed.json()).relationship.version).toBe(2);

  const removalReplay = await request.delete(
    `/api/people/${person.id}/relationships/${relationship.id}`,
    { data: { requestId: removalRequest, version: 1 } },
  );
  expect(removalReplay.status()).toBe(200);

  const staleRemoval = await request.delete(
    `/api/people/${person.id}/relationships/${relationship.id}`,
    { data: { requestId: id(), version: 1 } },
  );
  expect(staleRemoval.status()).toBe(409);
  const after = await request.get(`/api/people/${person.id}/relationships`);
  expect((await after.json()).relationships.projects).toEqual([]);
});
