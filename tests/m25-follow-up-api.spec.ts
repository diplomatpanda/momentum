import { expect, test, type APIRequestContext } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(async ({ baseURL }, testInfo) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL ||
      testInfo.project.name !== "desktop",
    "M25 follow-up API tests require one local disposable database run.",
  );
});

function id() {
  return crypto.randomUUID();
}

async function person(request: APIRequestContext) {
  const response = await request.post("/api/people", {
    data: { requestId: id(), displayName: `M25 follow-up ${id()}` },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).person as { id: string };
}

async function interaction(
  request: APIRequestContext,
  personId: string,
  date: string,
) {
  const response = await request.post(`/api/people/${personId}/interactions`, {
    data: {
      requestId: id(),
      occurredAt: "2026-11-23T15:00:00.000Z",
      summary: "Follow-up API fixture",
      channel: "email",
      followUpOn: date,
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).interaction as { id: string; version: number };
}

test("lists overdue follow-ups and completes with replay and stale conflict", async ({
  request,
}) => {
  const owner = await person(request);
  const legacy = await request.post(`/api/people/${owner.id}/interactions`, {
    data: {
      requestId: id(),
      occurredAt: "2026-11-23T15:00:00.000Z",
      summary: "Legacy interaction without follow-up",
      channel: "note",
    },
  });
  expect(legacy.status()).toBe(201);
  const item = await interaction(request, owner.id, "2026-11-01");
  const ready = await request.get("/api/people/follow-ups?view=overdue");
  expect(ready.status()).toBe(200);
  expect(ready.headers()["cache-control"]).toBe("no-store");
  expect((await ready.json()).followUps).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: item.id, personId: owner.id }),
    ]),
  );
  const payload = {
    requestId: id(),
    action: "complete",
    version: item.version,
    expectedFollowUpOn: "2026-11-01",
    expectedSnoozedUntil: null,
    resultingInteraction: {
      occurredAt: "2026-11-23T16:00:00.000Z",
      summary: "Sent the requested update",
      channel: "email",
    },
  };
  const completed = await request.patch(
    `/api/people/${owner.id}/interactions/${item.id}/follow-up`,
    { data: payload },
  );
  expect(completed.status()).toBe(200);
  const completedBody = await completed.json();
  expect(completedBody.followUp.interaction.followUpStatus).toBe("completed");
  expect(completedBody.followUp.resultingInteraction).toEqual(
    expect.objectContaining({
      summary: "Sent the requested update",
      channel: "email",
    }),
  );
  const history = await request.get("/api/people/follow-ups?view=completed");
  expect(history.status()).toBe(200);
  expect((await history.json()).followUps).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: item.id,
        followUpStatus: "completed",
        followUpCompletedAt: expect.any(String),
      }),
    ]),
  );
  const replay = await request.patch(
    `/api/people/${owner.id}/interactions/${item.id}/follow-up`,
    { data: payload },
  );
  expect(replay.status()).toBe(200);
  expect((await replay.json()).followUp.replayed).toBe(true);
  const stale = await request.patch(
    `/api/people/${owner.id}/interactions/${item.id}/follow-up`,
    { data: { ...payload, requestId: id() } },
  );
  expect(stale.status()).toBe(409);
  const overdue = await request.get("/api/people/follow-ups?view=overdue");
  expect(overdue.status()).toBe(200);
  expect((await overdue.json()).followUps).not.toEqual(
    expect.arrayContaining([expect.objectContaining({ id: item.id })]),
  );
});

test("rejects unsafe follow-up writes before accessing the database", async ({
  request,
}) => {
  const path = `/api/people/${id()}/interactions/${id()}/follow-up`;
  expect(
    (
      await request.patch(path, {
        headers: { origin: "https://unrelated.example" },
        data: {},
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await request.patch(path, {
        data: {
          requestId: id(),
          action: "reschedule",
          version: 1,
          expectedFollowUpOn: "2026-12-01",
          expectedSnoozedUntil: null,
          followUpOn: "2026-02-30",
        },
      })
    ).status(),
  ).toBe(400);
  expect(
    (
      await request.patch(path, { data: { payload: "a".repeat(70 * 1024) } })
    ).status(),
  ).toBe(413);
});

test("reports missing schema without exposing schema details", async ({
  request,
}) => {
  test.skip(
    process.env.MOMENTUM_M25_DEFAULT_SCHEMA_TEST !== "1",
    "Requires the default disposable schema.",
  );
  const unavailable = await request.get("/api/people/follow-ups");
  expect(unavailable.status()).toBe(503);
  expect(JSON.stringify(await unavailable.json())).not.toContain(
    "person_follow_up",
  );
});
