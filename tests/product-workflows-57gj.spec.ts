import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(async ({ baseURL }) => {
  test.skip(
    !isLocalTestTarget(baseURL) || !process.env.TEST_DATABASE_URL,
    "Presentation browser coverage requires the disposable local database.",
  );
});

test("presentation is a real, masked workspace preview with an explicit exit", async ({
  page,
}) => {
  await page.route("**/api/product-workflows/presentation", async (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        workflows: [],
        navigation: [
          { href: "#this-week", label: "Hideout" },
          { href: "#tasks", label: "Tasks" },
          { href: "#library", label: "Library" },
          { href: "#review", label: "Review" },
        ],
        sections: [
          {
            key: "this-week",
            label: "This Week",
            statuses: [{ status: "ready", count: 1 }],
          },
        ],
      }),
    }),
  );

  await page.goto("/presentation");
  await expect(page.getByRole("main")).toHaveCount(1);
  await expect(
    page.getByRole("heading", { name: "Private presentation mode" }),
  ).toBeVisible();
  await expect(
    page
      .locator('nav[aria-label*="Presentation workspace"]')
      .getByRole("link", { name: "Hideout" }),
  ).toBeVisible();
  await expect(
    page.locator('nav[aria-label*="Presentation workspace"]'),
  ).toBeVisible();
  await expect(
    page.getByRole("checkbox", { name: "Keep privacy masking enabled" }),
  ).toBeChecked();
  await expect(
    page.getByRole("link", { name: "Exit presentation" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Hideout", exact: true }).click();
  await expect(page).toHaveURL(/\/presentation#this-week$/);
  await expect(page.locator("body")).not.toContainText("Alex's workspace");
  await expect(
    page.getByRole("link", { name: "Exit presentation" }),
  ).toHaveAttribute("href", "/");
});

test("recovery reads the device outbox without rendering capture text", async ({
  page,
}) => {
  const requestId = "11111111-1111-4111-8111-111111111111";
  await page.route("**/api/product-workflows/recovery", async (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        backups: [
          {
            id: "22222222-2222-4222-8222-222222222222",
            backupLabel: "Verified local receipt",
            checksum: "a".repeat(64),
            capturedAt: "2026-11-30T12:00:00.000Z",
            verifier: "disposable-check",
          },
        ],
      }),
    }),
  );
  await page.goto("/recovery");
  await expect(page.getByRole("main")).toHaveCount(1);
  await expect(page.getByText("Verified local receipt")).toBeVisible();
  await page.context().setOffline(true);
  await page.evaluate(async (id) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open("momentum-capture-outbox", 2);
      open.onupgradeneeded = () => {
        const database = open.result;
        if (!database.objectStoreNames.contains("captures")) {
          const store = database.createObjectStore("captures", {
            keyPath: "requestId",
          });
          store.createIndex("status", "status", { unique: false });
          store.createIndex("createdAt", "createdAt", { unique: false });
        }
        if (!database.objectStoreNames.contains("tasks"))
          database.createObjectStore("tasks", { keyPath: "requestId" });
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("captures", "readwrite");
      tx.objectStore("captures").put({
        requestId: id,
        text: "Private capture body must stay out of Recovery UI",
        createdAt: Date.now(),
        status: "pending",
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, requestId);
  await page.getByRole("button", { name: "Refresh device state" }).click();
  await expect(page.getByText("Capture 11111111…")).toBeVisible();
  await expect(
    page.getByText("Private capture body must stay out of Recovery UI"),
  ).toHaveCount(0);
  await expect(page.getByText("Verified local receipt")).toBeVisible();
});
