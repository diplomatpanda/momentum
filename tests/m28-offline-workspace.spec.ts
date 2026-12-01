import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
} from "@playwright/test";
import { randomUUID } from "node:crypto";
import { isLocalTestTarget } from "./local-test-target";

async function allBootstrapRecords(request: APIRequestContext) {
  const records: unknown[] = [];
  let cursor: string | null = null;
  for (;;) {
    const suffix: string = cursor
      ? `&cursor=${encodeURIComponent(cursor)}`
      : "";
    const response: APIResponse = await request.get(
      `/api/sync/bootstrap?limit=250${suffix}`,
    );
    expect(response.status()).toBe(200);
    const body: {
      records?: unknown[];
      hasMore?: boolean;
      nextCursor?: string | null;
    } = await response.json();
    records.push(...(body.records ?? []));
    if (!body.hasMore || !body.nextCursor) return records;
    cursor = body.nextCursor;
  }
}

test.describe("M28 offline workspace against the real sync routes", () => {
  test.setTimeout(90_000);
  test("applies a dependency batch once and remains idempotent", async ({
    request,
    baseURL,
  }) => {
    test.skip(
      !isLocalTestTarget(baseURL) || !process.env.TEST_DATABASE_URL,
      "Requires the disposable PostgreSQL sync target.",
    );
    const projectId = randomUUID();
    const projectRequest = randomUUID();
    const questRequest = randomUUID();
    const questId = randomUUID();
    const bootstrapResponse = await request.get("/api/sync/bootstrap?limit=1");
    expect(bootstrapResponse.status()).toBe(200);
    const { epoch } = await bootstrapResponse.json();
    const operations = [
      {
        requestId: projectRequest,
        kind: "project",
        id: projectId,
        action: "create",
        baseVersion: 0,
        base: {},
        changes: { name: "M28 dependency project", description: "offline" },
      },
      {
        requestId: questRequest,
        kind: "quest",
        id: questId,
        action: "create",
        baseVersion: 0,
        base: {},
        changes: { title: "M28 dependency task", projectId },
        dependencies: [projectRequest],
      },
    ];
    const first = await request.post("/api/sync/mutations", {
      data: { epoch, operations },
    });
    expect(first.status()).toBe(200);
    expect((await first.json()).results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          requestId: projectRequest,
          status: "applied",
        }),
        expect.objectContaining({ requestId: questRequest, status: "applied" }),
      ]),
    );
    const replay = await request.post("/api/sync/mutations", {
      data: { epoch, operations },
    });
    expect(replay.status()).toBe(200);
    expect((await replay.json()).results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          requestId: projectRequest,
          status: "applied",
        }),
        expect.objectContaining({ requestId: questRequest, status: "applied" }),
      ]),
    );

    const records = await allBootstrapRecords(request);
    expect(records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: projectId, kind: "project" }),
        expect.objectContaining({ id: questId, kind: "quest" }),
      ]),
    );
  });

  test("queues offline creation, reconnects, and clears the local mutation once", async ({
    page,
    baseURL,
  }) => {
    test.skip(
      !isLocalTestTarget(baseURL) || !process.env.TEST_DATABASE_URL,
      "Requires the disposable PostgreSQL sync target.",
    );
    await page.goto("/offline?view=device");
    await expect(
      page.getByRole("heading", { name: "Device status" }),
    ).toBeVisible();

    await page.context().setOffline(true);
    await page.getByRole("button", { name: "Tasks" }).click();
    await page.getByRole("button", { name: "+ Area" }).click();
    await page.getByLabel("Title").fill("M28 offline area " + randomUUID());
    await page.getByRole("button", { name: "Queue create" }).click();
    await expect(
      page.getByText(/queued|waiting to sync/i).first(),
    ).toBeVisible();

    await page.context().setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.getByRole("button", { name: "Device status" }).click();
    await expect
      .poll(async () =>
        page.getByRole("button", { name: "Sync now" }).isEnabled(),
      )
      .toBe(true);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await page.getByRole("button", { name: "Sync now" }).click();
      if (
        await page
          .getByText("Nothing is queued on this device.")
          .isVisible()
          .catch(() => false)
      )
        break;
      await page.waitForTimeout(750);
    }
    await expect(
      page.getByText("Nothing is queued on this device."),
    ).toBeVisible({
      timeout: 20_000,
    });
  });

  test("rebases disjoint edits and preserves an overlapping conflict", async ({
    request,
    baseURL,
  }) => {
    test.skip(
      !isLocalTestTarget(baseURL) || !process.env.TEST_DATABASE_URL,
      "Requires the disposable PostgreSQL sync target.",
    );
    const bootstrap = await request.get("/api/sync/bootstrap?limit=1");
    expect(bootstrap.status()).toBe(200);
    const { epoch } = await bootstrap.json();
    const projectId = randomUUID();
    const createRequest = randomUUID();
    const created = await request.post("/api/sync/mutations", {
      data: {
        epoch,
        operations: [
          {
            requestId: createRequest,
            kind: "project",
            id: projectId,
            action: "create",
            baseVersion: 0,
            base: {},
            changes: { name: "M28 rebase", description: "original" },
          },
        ],
      },
    });
    expect((await created.json()).results[0].status).toBe("applied");
    const external = await request.patch(`/api/projects/${projectId}`, {
      data: { version: 1, name: "M28 external" },
    });
    expect(external.status()).toBe(200);
    const disjointRequest = randomUUID();
    const disjoint = await request.post("/api/sync/mutations", {
      data: {
        epoch,
        operations: [
          {
            requestId: disjointRequest,
            kind: "project",
            id: projectId,
            action: "update",
            baseVersion: 1,
            base: { name: "M28 rebase", description: "original" },
            changes: { description: "offline detail" },
          },
        ],
      },
    });
    expect((await disjoint.json()).results[0].status).toBe("applied");
    const conflictRequest = randomUUID();
    const conflict = await request.post("/api/sync/mutations", {
      data: {
        epoch,
        operations: [
          {
            requestId: conflictRequest,
            kind: "project",
            id: projectId,
            action: "update",
            baseVersion: 1,
            base: { name: "M28 rebase", description: "original" },
            changes: { name: "M28 overlapping" },
          },
        ],
      },
    });
    const result = (await conflict.json()).results[0];
    expect(result).toMatchObject({
      requestId: conflictRequest,
      status: "conflict",
    });
    expect(result.record).toBeTruthy();
  });

  test("rejects an expired feed epoch before applying a queued write", async ({
    request,
    baseURL,
  }) => {
    test.skip(
      !isLocalTestTarget(baseURL) || !process.env.TEST_DATABASE_URL,
      "Requires the disposable PostgreSQL sync target.",
    );
    const requestId = randomUUID();
    const id = randomUUID();
    const response = await request.post("/api/sync/mutations", {
      data: {
        epoch: randomUUID(),
        operations: [
          {
            requestId,
            kind: "project",
            id,
            action: "create",
            baseVersion: 0,
            base: {},
            changes: { name: "M28 stale epoch" },
          },
        ],
      },
    });
    expect([409, 410]).toContain(response.status());
    expect(await response.json()).toMatchObject({ bootstrapRequired: true });
    const bootstrap = await request.get("/api/sync/bootstrap?limit=250");
    expect(bootstrap.status()).toBe(200);
    expect((await bootstrap.json()).records).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id })]),
    );
  });

  test("preserves the offline destination and shell after a cold disconnected reopen", async ({
    page,
    baseURL,
  }) => {
    test.skip(
      !isLocalTestTarget(baseURL) || !process.env.TEST_DATABASE_URL,
      "Requires a production local target with the service worker enabled.",
    );
    await page.goto("/offline");
    await page.evaluate(async () => {
      if ("serviceWorker" in navigator) await navigator.serviceWorker.ready;
    });
    await page.goto("/tasks");
    await page.waitForLoadState("networkidle").catch(() => undefined);
    await page.context().setOffline(true);
    await page.reload();
    await expect(page).toHaveURL(/\/offline\?[^ ]*returnTo=/);
    await expect(
      page.getByText(/offline|device workspace/i).first(),
    ).toBeVisible({
      timeout: 15_000,
    });
  });

  test("resumes a bootstrap interrupted on its second page", async ({
    page,
    request,
    baseURL,
  }) => {
    test.skip(
      (page.viewportSize()?.width ?? 0) < 500 ||
        !isLocalTestTarget(baseURL) ||
        !process.env.TEST_DATABASE_URL,
      "Runs as a desktop interruption rehearsal against the disposable database.",
    );
    const epochResponse = await request.get("/api/sync/bootstrap?limit=1");
    expect(epochResponse.status()).toBe(200);
    const { epoch } = await epochResponse.json();
    const seed = Array.from({ length: 101 }, () => {
      const id = randomUUID();
      return {
        requestId: randomUUID(),
        kind: "project",
        id,
        action: "create",
        baseVersion: 0,
        base: {},
        changes: { name: `M28 resume ${id.slice(0, 8)}` },
      };
    });
    for (let offset = 0; offset < seed.length; offset += 64) {
      const response = await request.post("/api/sync/mutations", {
        data: { epoch, operations: seed.slice(offset, offset + 64) },
      });
      expect(response.status()).toBe(200);
    }
    let interrupted = false;
    await page.route("**/api/sync/bootstrap**", async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.has("cursor") && !interrupted) {
        interrupted = true;
        await route.abort("internetdisconnected");
        return;
      }
      await route.continue();
    });
    await page.goto("/offline?view=device");
    await expect(
      page.getByRole("heading", { name: "Device status" }),
    ).toBeVisible();
    await expect.poll(() => interrupted, { timeout: 20_000 }).toBe(true);
    await page.reload();
    await expect(page.getByText(/Ready offline/)).toBeVisible({
      timeout: 30_000,
    });
  });
});
