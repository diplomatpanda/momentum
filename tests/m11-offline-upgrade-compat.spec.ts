import { expect, test, type Page } from "@playwright/test";

const LEGACY_DATABASE = "momentum-offline-snapshots";

function legacySnapshot(id: string) {
  return {
    key: `project:${id}`,
    schemaVersion: 1,
    kind: "project",
    id,
    validatedAt: new Date().toISOString(),
    capturedAt: Date.now(),
    localRevision: 1,
    project: {
      id,
      name: "Legacy pinned project",
      description: "Retained during the workspace upgrade",
      state: "active",
      checkpoint: null,
      updatedAt: new Date().toISOString(),
      version: 3,
    },
    milestones: [],
    questSummaries: [],
    selectedQuest: null,
  };
}

async function seedLegacySnapshot(page: Page, id: string) {
  await page.evaluate(
    ({ database, value }) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open(database, 1);
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains("snapshots"))
            request.result.createObjectStore("snapshots", { keyPath: "key" });
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction("snapshots", "readwrite");
          tx.objectStore("snapshots").put(value);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    { database: LEGACY_DATABASE, value: legacySnapshot(id) },
  );
}

test("keeps legacy pinned bytes readable beside the full workspace projection", async ({
  page,
}) => {
  const id = crypto.randomUUID();
  await page.goto("/offline");
  await seedLegacySnapshot(page, id);
  await page.reload();

  await page.getByRole("button", { name: /^Library/ }).click();
  await expect(
    page.getByRole("heading", { name: "Pinned work copies" }),
  ).toBeVisible();
  await expect(
    page.getByText("Legacy pinned project", { exact: true }),
  ).toBeVisible();
});

test("keeps the legacy pinned reader available at its compatibility route", async ({
  page,
}) => {
  const id = crypto.randomUUID();
  await page.goto("/offline");
  await seedLegacySnapshot(page, id);
  await page.goto("/offline-copies");

  await expect(
    page.getByRole("heading", { name: "Offline copies", level: 1 }),
  ).toBeVisible();
  await expect(
    page.locator("button.offline-copy-link", {
      hasText: "Legacy pinned project",
    }),
  ).toBeVisible();
});
