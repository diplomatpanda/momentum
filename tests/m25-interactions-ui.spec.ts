import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(async ({ baseURL }) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "M25 interaction UI checks require one local disposable database.",
  );
});

function id() {
  return crypto.randomUUID();
}

const cleanupByTest = new Map<
  string,
  { projectId?: string; sourceId?: string }
>();

test.afterEach(async ({ request }, testInfo) => {
  const fixture = cleanupByTest.get(testInfo.testId);
  cleanupByTest.delete(testInfo.testId);
  if (!fixture) return;
  if (fixture.projectId) {
    const current = await request.get(`/api/projects/${fixture.projectId}`);
    if (current.ok()) {
      const project = (await current.json()).project as {
        version: number;
        state: string;
      };
      if (project.state !== "archived")
        await request.patch(`/api/projects/${fixture.projectId}`, {
          data: { version: project.version, state: "archived" },
        });
    }
  }
  if (fixture.sourceId) {
    const current = await request.get(`/api/library/${fixture.sourceId}`);
    if (current.ok()) {
      const source = (await current.json()).item as {
        version: number;
        status: string;
      };
      if (source.status !== "archived")
        await request.patch(`/api/library/${fixture.sourceId}`, {
          data: { version: source.version, status: "archived" },
        });
    }
  }
});

test("discloses interactions, preserves stale drafts, and manages canonical links", async ({
  page,
  request,
}, testInfo) => {
  const suffix = id();
  const personResponse = await request.post("/api/people", {
    data: { requestId: id(), displayName: `M25 UI Person ${suffix}` },
  });
  expect(personResponse.status()).toBe(201);
  const person = (await personResponse.json()).person as { id: string };
  const sourceResponse = await request.post("/api/library", {
    data: { requestId: id(), text: `M25 UI source ${suffix}` },
  });
  expect(sourceResponse.status()).toBe(201);
  const source = (await sourceResponse.json()).item as {
    id: string;
    version: number;
  };
  const projectResponse = await request.post("/api/projects", {
    data: { requestId: id(), name: `M25 UI project ${suffix}` },
  });
  expect(projectResponse.status()).toBe(201);
  const project = (await projectResponse.json()).project as { id: string };
  cleanupByTest.set(testInfo.testId, {
    projectId: project.id,
    sourceId: source.id,
  });

  await page.goto("/library?view=people");
  const card = page
    .locator(".people-card")
    .filter({ hasText: `M25 UI Person ${suffix}` });
  await expect(card).toBeVisible();
  const disclosure = card.getByRole("button", {
    name: "Interactions and related work",
  });
  await disclosure.focus();
  await page.keyboard.press("Enter");
  await expect(
    card.getByRole("heading", { name: "Interactions" }),
  ).toBeVisible();

  await card.getByRole("button", { name: "Add interaction" }).click();
  await card.getByLabel("Occurred at").fill("2026-11-23T15:00");
  await card.getByLabel("Channel").fill("email");
  await card.getByLabel("Summary").fill("First synthetic interaction");
  await card.getByLabel("Follow-up date (optional)").fill("2026-12-01");
  await card.getByLabel("Source note (optional)").selectOption(source.id);
  let firstCreate = true;
  await page.route("**/api/people/*/interactions", async (route) => {
    if (route.request().method() !== "POST" || !firstCreate) {
      await route.continue();
      return;
    }
    firstCreate = false;
    // Let the server commit, then replace the response with a transport-like
    // failure. Retrying must replay the same request ID, not create a second row.
    await route.fetch();
    await route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: "Synthetic response loss." }),
    });
  });
  await card.getByRole("button", { name: "Save interaction" }).click();
  await expect(card.getByRole("alert")).toContainText(
    "The interaction could not be saved.",
  );
  await expect(
    card.getByRole("button", { name: "Save interaction" }),
  ).toBeEnabled();
  await card.getByRole("button", { name: "Save interaction" }).click();
  await page.unroute("**/api/people/*/interactions");
  await expect(
    card
      .getByRole("paragraph")
      .filter({ hasText: /^First synthetic interaction$/ }),
  ).toBeVisible();
  await expect(
    card.getByRole("link", { name: /Source note: M25 UI source/ }),
  ).toBeVisible();

  const interactionResponse = await request.get(
    `/api/people/${person.id}/interactions`,
  );
  const interactions = (await interactionResponse.json())
    .interactions as Array<{
    id: string;
    version: number;
    summary: string;
  }>;
  expect(
    interactions.filter(
      ({ summary }) => summary === "First synthetic interaction",
    ),
  ).toHaveLength(1);
  await card.getByRole("button", { name: "Add interaction" }).click();
  await card.getByLabel("Occurred at").fill("2026-11-24T15:00");
  await card.getByLabel("Channel").fill("email");
  await card.getByLabel("Summary").fill("First synthetic interaction");
  await card.getByLabel("Follow-up date (optional)").fill("2026-12-02");
  await expect(card.getByRole("alert")).toContainText(
    "same topic. Review it before creating another",
  );
  await card
    .getByRole("button", { name: "Create another follow-up anyway" })
    .click();
  await card.getByRole("button", { name: "Cancel", exact: true }).click();
  const interaction = interactions[0];
  await card.getByRole("button", { name: "Edit interaction" }).click();
  await card.getByLabel("Summary").fill("My preserved draft");
  const outside = await request.patch(
    `/api/people/${person.id}/interactions/${interaction.id}`,
    { data: { version: interaction.version, summary: "Outside correction" } },
  );
  expect(outside.ok()).toBeTruthy();
  await card.getByRole("button", { name: "Save changes" }).click();
  await expect(card.getByText("Your draft is preserved.")).toBeVisible();
  await expect(card.getByRole("alert")).toHaveCount(1);
  await expect(card.getByLabel("Summary")).toHaveValue("My preserved draft");
  await card.getByRole("button", { name: "Retry my draft" }).click();
  await card.getByRole("button", { name: "Save changes" }).click();
  await expect(
    card.getByRole("paragraph").filter({ hasText: /^My preserved draft$/ }),
  ).toBeVisible();
  await card.getByRole("button", { name: "Edit interaction" }).click();
  await page.keyboard.press("Escape");
  await expect(card.getByRole("button", { name: "Save changes" })).toHaveCount(
    0,
  );
  await expect(
    card.getByRole("button", { name: "Edit interaction" }),
  ).toBeFocused();

  const sourceCurrentResponse = await request.get(`/api/library/${source.id}`);
  const sourceCurrent = (await sourceCurrentResponse.json()).item as {
    version: number;
    title: string;
  };
  const sourceRevision = await request.patch(`/api/library/${source.id}`, {
    data: {
      version: sourceCurrent.version,
      title: sourceCurrent.title,
      context: null,
    },
  });
  expect(sourceRevision.ok()).toBeTruthy();
  await card.getByRole("button", { name: "Edit interaction" }).click();
  await card.getByLabel("Summary").fill("Draft with stale source");
  await card.getByRole("button", { name: "Save changes" }).click();
  await expect(card.getByRole("alert")).toContainText(
    "Your draft is preserved.",
  );
  await expect(card.getByRole("button", { name: "Load latest" })).toBeVisible();
  await card.getByRole("button", { name: "Load latest" }).click();
  await expect(card.getByLabel("Summary")).toHaveValue("My preserved draft");
  await page.keyboard.press("Escape");
  await expect(
    card.getByRole("button", { name: "Edit interaction" }),
  ).toBeFocused();

  await card.getByLabel("Link type").selectOption("project");
  await card
    .getByRole("searchbox", { name: "Search canonical targets" })
    .fill(`M25 UI project ${suffix}`);
  await card
    .getByRole("combobox", { name: "Canonical target", exact: true })
    .selectOption(project.id);
  let lostLinkResponse = true;
  const linkRequestIds: string[] = [];
  await page.route("**/api/people/*/relationships", async (route) => {
    if (route.request().method() !== "POST" || !lostLinkResponse) {
      if (route.request().method() === "POST")
        linkRequestIds.push(
          (route.request().postDataJSON() as { requestId: string }).requestId,
        );
      await route.continue();
      return;
    }
    lostLinkResponse = false;
    linkRequestIds.push(
      (route.request().postDataJSON() as { requestId: string }).requestId,
    );
    await route.fetch();
    await route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: "Synthetic link response loss." }),
    });
  });
  await card.getByRole("button", { name: "Add canonical link" }).click();
  await expect(card.getByRole("alert")).toContainText(
    "The canonical link could not be added.",
  );
  await card.getByRole("button", { name: "Add canonical link" }).click();
  await page.unroute("**/api/people/*/relationships");
  expect(linkRequestIds).toHaveLength(2);
  expect(linkRequestIds[1]).toBe(linkRequestIds[0]);
  await expect(
    card
      .locator(".relationship-group")
      .getByRole("link", { name: `M25 UI project ${suffix}`, exact: true }),
  ).toBeVisible();
  let lostRemoveResponse = true;
  const removeRequestIds: string[] = [];
  await page.route("**/api/people/*/relationships/*", async (route) => {
    if (route.request().method() !== "DELETE" || !lostRemoveResponse) {
      if (route.request().method() === "DELETE")
        removeRequestIds.push(
          (route.request().postDataJSON() as { requestId: string }).requestId,
        );
      await route.continue();
      return;
    }
    lostRemoveResponse = false;
    removeRequestIds.push(
      (route.request().postDataJSON() as { requestId: string }).requestId,
    );
    await route.fetch();
    await route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: "Synthetic removal response loss." }),
    });
  });
  await card.getByRole("button", { name: "Remove link" }).click();
  const confirmRemove = card.getByRole("button", { name: "Confirm remove" });
  await expect(confirmRemove).toBeFocused();
  await confirmRemove.click();
  await expect(card.getByRole("alert")).toContainText(
    "The canonical link could not be removed.",
  );
  await card.getByRole("button", { name: "Confirm remove" }).click();
  await page.unroute("**/api/people/*/relationships/*");
  expect(removeRequestIds).toHaveLength(2);
  expect(removeRequestIds[1]).toBe(removeRequestIds[0]);
  await expect(card.getByRole("status")).toContainText(
    "Canonical link removed.",
  );
  await expect(card.getByRole("status")).toBeFocused();
  await expect(
    card
      .locator(".relationship-group")
      .getByRole("link", { name: `M25 UI project ${suffix}`, exact: true }),
  ).toHaveCount(0);

  await expect(
    card.getByRole("button", { name: "Interactions and related work" }),
  ).toBeVisible();

  for (const width of [320, 393, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: width < 600 ? 852 : 900 });
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth,
      ),
    ).toBe(true);
  }
});

test("recovers a failed canonical target picker", async ({ page, request }) => {
  const suffix = id();
  const personResponse = await request.post("/api/people", {
    data: { requestId: id(), displayName: `M25 picker person ${suffix}` },
  });
  expect(personResponse.status()).toBe(201);

  await page.goto("/library?view=people");
  const card = page
    .locator(".people-card")
    .filter({ hasText: `M25 picker person ${suffix}` });
  await expect(card).toBeVisible();
  await page.route("**/api/people/targets?**", (route) =>
    route.abort("failed"),
  );
  await card
    .getByRole("button", { name: "Interactions and related work" })
    .click();
  await expect(
    card
      .getByRole("alert")
      .filter({ hasText: "Canonical targets could not be loaded." }),
  ).toBeVisible();
  await page.unroute("**/api/people/targets?**");
  await card.getByRole("button", { name: "Retry target list" }).click();
  await expect(
    card.getByRole("button", { name: "Retry target list" }),
  ).toHaveCount(0);
});
