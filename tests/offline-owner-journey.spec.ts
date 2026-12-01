import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { randomUUID } from "node:crypto";
import { isLocalTestTarget } from "./local-test-target";

test.describe("offline owner journey", () => {
  test.describe.configure({ mode: "serial" });
  test.setTimeout(120_000);

  test.beforeEach(async ({ baseURL }) => {
    test.skip(
      !isLocalTestTarget(baseURL) || !process.env.TEST_DATABASE_URL,
      "Requires the disposable PostgreSQL target and production local app.",
    );
  });

  test("keeps relational work, Scratch, Library, and weekly actions usable offline", async ({
    page,
    request,
  }) => {
    const seeded = await seedJourney(request);
    try {
      await openFreshOfflineWorkspace(page, "tasks", seeded.task.id);
      await expect(
        page.getByText(seeded.project.name, { exact: true }).first(),
      ).toBeVisible({
        timeout: 20_000,
      });
      await expect(
        page.getByText(seeded.task.title, { exact: true }).first(),
      ).toBeVisible();
      await expect(page.getByText(/opened task\//i)).toBeVisible();

      await page.context().setOffline(true);
      await expect(
        page.getByText(/Offline · local changes queue/i),
      ).toBeVisible();

      // Create a child while disconnected and retain its project relationship.
      await page.getByRole("button", { name: "+ Task", exact: true }).click();
      await page.getByLabel("Title").fill(`${seeded.prefix} local task`);
      await page.getByLabel("Notes").fill("Created from the device workspace.");
      await page.getByLabel("Parent").selectOption(seeded.project.id);
      await page.getByRole("button", { name: "Queue create" }).click();
      const localTitle = `${seeded.prefix} local task`;
      await expect(
        page.getByText(localTitle, { exact: true }).first(),
      ).toBeVisible();

      // Edit, archive, restore, and add the same local record to This Week.
      const localRow = page
        .getByText(localTitle, { exact: true })
        .first()
        .locator('xpath=ancestor::*[contains(@class,"treeRow")][1]');
      page.once(
        "dialog",
        (dialog) => void dialog.accept(`${seeded.prefix} edited task`),
      );
      await localRow.getByRole("button", { name: "Edit" }).click();
      const editedTitle = `${seeded.prefix} edited task`;
      await expect(
        page.getByText(editedTitle, { exact: true }).first(),
      ).toBeVisible();
      const editedRow = page
        .getByText(editedTitle, { exact: true })
        .first()
        .locator('xpath=ancestor::*[contains(@class,"treeRow")][1]');
      await editedRow.getByRole("button", { name: "Archive" }).click();
      await expect(page.getByText(/Archived locally/)).toBeVisible();
      await page.getByText(/Archived locally/).click();
      await page.getByRole("button", { name: "Restore" }).click();
      await expect(
        page.getByText(editedTitle, { exact: true }).first(),
      ).toBeVisible();
      await page
        .getByText(editedTitle, { exact: true })
        .first()
        .locator('xpath=ancestor::*[contains(@class,"treeRow")][1]')
        .getByRole("button", { name: /Add to week/ })
        .click();
      await page
        .locator("button:visible")
        .filter({ hasText: /^Weekly/ })
        .click();
      await expect(
        page.getByRole("heading", { name: "This Week" }),
      ).toBeVisible();
      await expect(
        page.getByText(editedTitle, { exact: true }).first(),
      ).toBeVisible();

      // A saved Scratch item remains visible after its capture outbox clears.
      await page
        .locator("button:visible")
        .filter({ hasText: /^Scratch/ })
        .click();
      await expect(
        page.getByText(seeded.library.title, { exact: true }).first(),
      ).toBeVisible();
      const scratchRow = page
        .locator('[class*="scratchItem"]')
        .filter({ hasText: seeded.library.title })
        .first();
      await scratchRow
        .getByRole("button", { name: "Note", exact: true })
        .click();
      await expect(page.getByText(/Note conversion queued/i)).toBeVisible();

      // Library file input queues bytes locally while the network is unavailable.
      await page
        .locator("button:visible")
        .filter({ hasText: /^Library/ })
        .click();
      await expect(
        page.getByRole("heading", { name: /Saved Library items/ }),
      ).toBeVisible();
      await page
        .locator('input[type="file"]')
        .first()
        .setInputFiles({
          name: "offline-owner.txt",
          mimeType: "text/plain",
          buffer: Buffer.from("offline attachment fixture"),
        });
      await expect(
        page.getByText(/stored on this device and queued/i),
      ).toBeVisible();

      const searchNav = page
        .locator("button:visible")
        .filter({ hasText: /^Search/ });
      if (await searchNav.count()) await searchNav.last().click();
      else await page.goto("/offline?view=search");
      await page.getByLabel("Search this device").fill(seeded.library.title);
      await expect(
        page.getByText(seeded.library.title, { exact: true }).first(),
      ).toBeVisible();

      const bodyText = await page.locator("body").innerText();
      expect(bodyText).not.toMatch(
        /(?:bearer|authorization|api[_ -]?key|secret|password|token)/i,
      );
    } finally {
      await archiveSeed(request, seeded);
    }
  });

  test("keeps the offline shell accessible and within the phone viewport", async ({
    page,
    request,
  }) => {
    const seeded = await seedJourney(request);
    try {
      await openFreshOfflineWorkspace(page, "device", seeded.task.id);
      await page.context().setOffline(true);
      await page
        .getByRole("button", { name: "Device status", exact: true })
        .click();
      await expect(
        page.getByRole("heading", { name: "Device status" }),
      ).toBeVisible();
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth + 1,
      );
      expect(overflow).toBe(true);
      const results = await new AxeBuilder({ page }).analyze();
      expect(
        results.violations.filter(
          (violation) => violation.impact === "critical",
        ),
      ).toEqual([]);
    } finally {
      await archiveSeed(request, seeded);
    }
  });
});

type SeededJourney = {
  prefix: string;
  area: { id: string };
  project: { id: string; name: string };
  quest: { id: string };
  task: { id: string; title: string };
  library: { id: string; title: string; version: number };
};

async function seedJourney(request: APIRequestContext): Promise<SeededJourney> {
  const prefix = `Offline owner ${randomUUID().slice(0, 8)}`;
  const areaResponse = await request.post("/api/areas", {
    data: {
      requestId: randomUUID(),
      name: `${prefix} area`,
      description: "Disposable offline journey",
    },
  });
  expect(areaResponse.status()).toBe(201);
  const area = (await areaResponse.json()).area as { id: string };
  const projectResponse = await request.post("/api/projects", {
    data: {
      requestId: randomUUID(),
      name: `${prefix} project`,
      description: "Relational offline project",
      areaId: area.id,
    },
  });
  expect(projectResponse.status()).toBe(201);
  const project = (await projectResponse.json()).project as {
    id: string;
    name: string;
  };
  const questResponse = await request.post("/api/quest-groups", {
    data: {
      requestId: randomUUID(),
      title: `${prefix} quest`,
      notes: "Quest relationship",
      projectId: project.id,
    },
  });
  expect(questResponse.status()).toBe(201);
  const quest = (await questResponse.json()).quest as { id: string };
  const taskResponse = await request.post("/api/tasks", {
    data: {
      requestId: randomUUID(),
      title: `${prefix} task`,
      notes: "Seeded task",
      projectId: project.id,
      questGroupId: quest.id,
      addToThisWeek: true,
    },
  });
  expect(taskResponse.status()).toBe(201);
  const task = (await taskResponse.json()).task as {
    id: string;
    title: string;
  };
  const libraryResponse = await request.post("/api/library", {
    data: {
      requestId: randomUUID(),
      text: `${prefix} saved Scratch body`,
      context: "Owner journey fixture",
      kind: "Scratch",
    },
  });
  expect(libraryResponse.status()).toBe(201);
  const library = (await libraryResponse.json()).item as {
    id: string;
    title: string;
    version: number;
  };
  return { prefix, area, project, quest, task, library };
}

async function openFreshOfflineWorkspace(
  page: Page,
  view: string,
  deepId: string,
) {
  await page.goto(`/offline?view=${view}&deep=task/${deepId}`);
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.evaluate(async () => {
    if (!indexedDB.databases) return;
    const names = (await indexedDB.databases())
      .map(({ name }) => name)
      .filter(
        (name): name is string =>
          typeof name === "string" && /momentum/i.test(name),
      );
    await Promise.all(
      names.map(
        (name) =>
          new Promise<void>((resolve) => {
            const deletion = indexedDB.deleteDatabase(name);
            deletion.onsuccess =
              deletion.onerror =
              deletion.onblocked =
                () => resolve();
          }),
      ),
    );
  });
  await page.reload();
  await expect(
    page.getByRole("heading", {
      name:
        view === "device"
          ? "Device status"
          : view === "weekly"
            ? "This Week"
            : "Task hierarchy",
    }),
  ).toBeVisible();
}

async function archiveSeed(request: APIRequestContext, seeded: SeededJourney) {
  const library = await request
    .get(`/api/library/${seeded.library.id}`)
    .then((response) => (response.ok() ? response.json() : null));
  if (library?.item?.version)
    await request.patch(`/api/library/${seeded.library.id}`, {
      data: { version: library.item.version, status: "archived" },
    });
  const project = await request
    .get(`/api/projects/${seeded.project.id}`)
    .then((response) => (response.ok() ? response.json() : null));
  if (project?.project?.version)
    await request.patch(`/api/projects/${seeded.project.id}`, {
      data: { version: project.project.version, state: "archived" },
    });
  const area = await request
    .get(`/api/areas/${seeded.area.id}`)
    .then((response) => (response.ok() ? response.json() : null));
  if (area?.area?.version)
    await request.patch(`/api/areas/${seeded.area.id}`, {
      data: { version: area.area.version, archived: true },
    });
  const task = await request
    .get(`/api/tasks/${seeded.task.id}`)
    .then((response) => (response.ok() ? response.json() : null));
  if (task?.task?.version)
    await request.patch(`/api/tasks/${seeded.task.id}`, {
      data: { version: task.task.version, action: "archive" },
    });
}
