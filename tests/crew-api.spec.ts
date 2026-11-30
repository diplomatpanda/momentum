import { isLocalTestTarget } from "./local-test-target";
import { expect, test } from "@playwright/test";

test.beforeEach(async ({ baseURL }) => {
  test.skip(
    !isLocalTestTarget(baseURL),
    "Crew mutations require the local database.",
  );
});

test("crew migration is ready and lists stable profile templates", async ({
  request,
}) => {
  const ready = await request.get("/ready");
  expect(ready.ok()).toBeTruthy();
  const response = await request.get("/api/crew");
  expect(response.ok()).toBeTruthy();
  const { agents } = await response.json();
  expect(
    agents.every(
      (a: { availabilityCheckedAt?: string | null }) =>
        a.availabilityCheckedAt === null ||
        Number.isFinite(Date.parse(a.availabilityCheckedAt ?? "")),
    ),
  ).toBeTruthy();
  expect(
    agents.map((agent: { templateId: string }) => agent.templateId),
  ).toEqual(["scout", "patch", "muse", "sage", "pip"]);
  expect(
    agents.every(
      (agent: { connectionStatus: string; simulationAvailable: boolean }) =>
        agent.connectionStatus === "disconnected" &&
        typeof agent.simulationAvailable === "boolean",
    ),
  ).toBe(true);
  expect(agents).toContainEqual(
    expect.objectContaining({
      templateId: "pip",
      defaultHarnessId: "opencode-go",
    }),
  );
});

test("recruitment uses optimistic versions and persists on reload", async ({
  request,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Run the mutation once.");
  const list = await (await request.get("/api/crew")).json();
  const sage = list.agents.find(
    (agent: { templateId: string }) => agent.templateId === "sage",
  );
  expect(sage).toBeTruthy();
  const updated = await request.patch(`/api/crew/${sage.id}`, {
    data: { version: sage.version, enabled: true },
  });
  expect(updated.ok()).toBeTruthy();
  const recruited = (await updated.json()).agent;
  expect(recruited).toMatchObject({ enabled: true, version: sage.version + 1 });
  try {
    const persisted = await (await request.get(`/api/crew/${sage.id}`)).json();
    expect(persisted.agent.enabled).toBe(true);
    const stale = await request.patch(`/api/crew/${sage.id}`, {
      data: { version: sage.version, enabled: false },
    });
    expect(stale.status()).toBe(409);
  } finally {
    await request.patch(`/api/crew/${sage.id}`, {
      data: { version: recruited.version, enabled: false },
    });
  }
});

test("rejects cross-origin crew writes", async ({ request }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Run the mutation once.");
  const list = await (await request.get("/api/crew")).json();
  const sage = list.agents.find(
    (agent: { templateId: string }) => agent.templateId === "sage",
  );
  const response = await request.patch(`/api/crew/${sage.id}`, {
    headers: { origin: "http://evil.example", "sec-fetch-site": "cross-site" },
    data: { version: sage.version, enabled: true },
  });
  expect(response.status()).toBe(403);
});
