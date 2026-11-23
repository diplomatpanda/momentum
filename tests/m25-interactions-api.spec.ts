import { expect, test, type APIRequestContext } from "@playwright/test";
import postgres from "postgres";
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

test("rejects malformed, unknown, oversized, cross-origin, and wrong-content writes", async ({
  request,
}) => {
  const personId = id();
  const interactionPath = `/api/people/${personId}/interactions`;
  const interactionDetailPath = `${interactionPath}/${id()}`;
  const relationshipsPath = `/api/people/${personId}/relationships`;
  const relationshipDetailPath = `${relationshipsPath}/${id()}`;
  const validInteraction = {
    requestId: id(),
    occurredAt: "2026-11-23T15:00:00.000Z",
    summary: "Bounded test",
    channel: "note",
  };

  const malformed = await request.post(interactionPath, {
    headers: { "content-type": "application/json" },
    data: "{",
  });
  expect(malformed.status()).toBe(400);

  const unknown = await request.post(interactionPath, {
    data: { ...validInteraction, unexpected: true },
  });
  expect(unknown.status()).toBe(400);
  const unknownProvenance = await request.post(interactionPath, {
    data: {
      ...validInteraction,
      provenance: [
        {
          fieldName: "summary",
          sourceItemId: id(),
          sourceItemVersion: 1,
          unexpected: true,
        },
      ],
    },
  });
  expect(unknownProvenance.status()).toBe(400);
  const longBatchKey = await request.post(interactionPath, {
    data: {
      ...validInteraction,
      provenance: [
        {
          fieldName: "summary",
          sourceItemId: id(),
          sourceItemVersion: 1,
          importBatchKey: "x".repeat(201),
        },
      ],
    },
  });
  expect(longBatchKey.status()).toBe(400);
  const tooManyProvenance = await request.post(interactionPath, {
    data: {
      ...validInteraction,
      provenance: Array.from({ length: 101 }, () => ({
        fieldName: "summary",
        sourceItemId: id(),
        sourceItemVersion: 1,
      })),
    },
  });
  expect(tooManyProvenance.status()).toBe(400);
  const unknownPatch = await request.patch(interactionDetailPath, {
    data: { version: 1, unexpected: true },
  });
  expect(unknownPatch.status()).toBe(400);
  const unknownRelationship = await request.post(relationshipsPath, {
    data: {
      requestId: id(),
      targetKind: "project",
      targetId: id(),
      unexpected: true,
    },
  });
  expect(unknownRelationship.status()).toBe(400);
  const unknownRemoval = await request.delete(relationshipDetailPath, {
    data: { requestId: id(), version: 1, unexpected: true },
  });
  expect(unknownRemoval.status()).toBe(400);

  const oversized = "x".repeat(70_000);
  for (const response of [
    await request.post(interactionPath, {
      data: { ...validInteraction, summary: oversized },
    }),
    await request.patch(interactionDetailPath, {
      data: { version: 1, summary: oversized },
    }),
    await request.post(relationshipsPath, {
      data: {
        requestId: id(),
        targetKind: "project",
        targetId: id(),
        padding: oversized,
      },
    }),
    await request.delete(relationshipDetailPath, {
      data: { requestId: id(), version: 1, padding: oversized },
    }),
  ])
    expect(response.status()).toBe(413);

  const crossOriginRequests = [
    request.post(interactionPath, {
      headers: { origin: "https://unrelated.example" },
      data: validInteraction,
    }),
    request.patch(interactionDetailPath, {
      headers: { origin: "https://unrelated.example" },
      data: { version: 1, summary: "blocked" },
    }),
    request.post(relationshipsPath, {
      headers: { origin: "https://unrelated.example" },
      data: { requestId: id(), targetKind: "project", targetId: id() },
    }),
    request.delete(relationshipDetailPath, {
      headers: { origin: "https://unrelated.example" },
      data: { requestId: id(), version: 1 },
    }),
  ];
  for (const response of await Promise.all(crossOriginRequests))
    expect(response.status()).toBe(403);

  const wrongContentRequests = [
    request.post(interactionPath, {
      headers: { "content-type": "text/plain" },
      data: JSON.stringify(validInteraction),
    }),
    request.patch(interactionDetailPath, {
      headers: { "content-type": "text/plain" },
      data: JSON.stringify({ version: 1 }),
    }),
    request.post(relationshipsPath, {
      headers: { "content-type": "text/plain" },
      data: JSON.stringify({
        requestId: id(),
        targetKind: "project",
        targetId: id(),
      }),
    }),
    request.delete(relationshipDetailPath, {
      headers: { "content-type": "text/plain" },
      data: JSON.stringify({ requestId: id(), version: 1 }),
    }),
  ];
  for (const response of await Promise.all(wrongContentRequests))
    expect(response.status()).toBe(415);
});

test("rejects foreign-project quests and serializes same-target relationship creates", async ({
  request,
}) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
  try {
    const person = await createPerson(request);
    const foreignProjectId = id();
    const foreignQuestId = id();
    await sql`
      INSERT INTO projects
        (id, owner_key, request_id, name, state, created_at, updated_at)
      VALUES
        (${foreignProjectId}, 'synthetic-other', ${id()}, 'Foreign project',
         'active', now(), now())
    `;
    await sql`
      INSERT INTO quests
        (id, owner_key, request_id, project_id, title, created_at, updated_at)
      VALUES
        (${foreignQuestId}, 'local', ${id()}, ${foreignProjectId},
         'Foreign-parent quest', now(), now())
    `;
    const foreign = await request.post(
      `/api/people/${person.id}/relationships`,
      {
        data: {
          requestId: id(),
          targetKind: "quest",
          targetId: foreignQuestId,
        },
      },
    );
    expect(foreign.status()).toBe(400);

    const projectResponse = await request.post("/api/projects", {
      data: { requestId: id(), name: `M25 race project ${id()}` },
    });
    expect(projectResponse.status()).toBe(201);
    const project = (await projectResponse.json()).project as { id: string };
    const concurrent = await Promise.all(
      [id(), id()].map((requestId) =>
        request.post(`/api/people/${person.id}/relationships`, {
          data: { requestId, targetKind: "project", targetId: project.id },
        }),
      ),
    );
    expect(concurrent.map((response) => response.status()).sort()).toEqual([
      200, 201,
    ]);
    const grouped = await request.get(`/api/people/${person.id}/relationships`);
    const matches = (await grouped.json()).relationships.projects.filter(
      (item: { targetId: string }) => item.targetId === project.id,
    );
    expect(matches).toHaveLength(1);
  } finally {
    await sql.end({ timeout: 5 });
  }
});

test("rechecks an archived quest parent after an observable project-lock race", async ({
  request,
}) => {
  const sql = postgres(process.env.DATABASE_URL!, { max: 2 });
  try {
    const person = await createPerson(request);
    const projectResponse = await request.post("/api/projects", {
      data: { requestId: id(), name: `M25 archive race ${id()}` },
    });
    expect(projectResponse.status()).toBe(201);
    const project = (await projectResponse.json()).project as { id: string };
    const questResponse = await request.post("/api/quests", {
      data: {
        requestId: id(),
        projectId: project.id,
        title: `M25 race quest ${id()}`,
      },
    });
    expect(questResponse.status()).toBe(201);
    const quest = (await questResponse.json()).quest as { id: string };

    const existing = await request.post(
      `/api/people/${person.id}/relationships`,
      { data: { requestId: id(), targetKind: "quest", targetId: quest.id } },
    );
    expect(existing.status()).toBe(201);
    const existingRelationship = (await existing.json()).relationship as {
      id: string;
    };

    let blockedResponse: Promise<Awaited<ReturnType<typeof request.post>>>;
    await sql.begin(async (tx) => {
      await tx`SELECT id FROM projects WHERE id=${project.id} FOR UPDATE`;
      await tx`UPDATE projects SET state='archived' WHERE id=${project.id}`;
      blockedResponse = request.post(`/api/people/${person.id}/relationships`, {
        data: { requestId: id(), targetKind: "quest", targetId: quest.id },
      });
      let observed = false;
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const [waiting] = await sql`
          SELECT count(*) AS count
          FROM pg_stat_activity
          WHERE wait_event_type='Lock'
            AND query ILIKE '%FROM projects%'
            AND query ILIKE '%FOR UPDATE%'
        `;
        if (Number(waiting.count) > 0) {
          observed = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(observed).toBe(true);
    });

    const raced = await blockedResponse!;
    expect(raced.status()).toBe(409);
    const racedBody = (await raced.json()) as { error: string };
    expect(racedBody.error).toMatch(/restore the relationship target/i);
    const grouped = await request.get(`/api/people/${person.id}/relationships`);
    const matches = (await grouped.json()).relationships.quests.filter(
      (item: { id: string; targetId: string }) =>
        item.id === existingRelationship.id && item.targetId === quest.id,
    );
    expect(matches).toHaveLength(1);
  } finally {
    await sql.end({ timeout: 5 });
  }
});
