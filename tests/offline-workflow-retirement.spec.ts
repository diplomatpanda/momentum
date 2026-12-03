import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test("keeps an old planning draft downloadable without replaying it", async ({
  baseURL,
  page,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a disposable local workspace.");
  const oldDraft = {
    requestId: crypto.randomUUID(),
    id: crypto.randomUUID(),
    kind: "product_workflow",
    action: "create",
    baseVersion: 0,
    changes: {
      workflowKind: "handoff",
      payload: { notes: "Keep this unsent handoff." },
      status: "draft",
    },
    status: "pending",
    createdAt: Date.now(),
    attempts: 0,
  };
  const replayed: unknown[] = [];
  await page.route("**/api/sync/mutations", async (route) => {
    const { operations = [] } = route.request().postDataJSON();
    replayed.push(...operations);
    await route.continue();
  });
  await page.goto("/offline?view=device");
  await expect(
    page.getByRole("heading", { name: /Queued and conflicted/ }),
  ).toBeVisible();
  await page.evaluate(
    (draft) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("momentum-offline-workspace", 3);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const database = open.result;
          const tx = database.transaction("outbox", "readwrite");
          tx.objectStore("outbox").put(draft);
          tx.oncomplete = () => {
            database.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    oldDraft,
  );

  await page.goto("/offline?view=planning");
  await expect(
    page.getByRole("heading", { name: "Cached weekly order" }),
  ).toBeVisible();
  for (const name of ["Closeout", "Work session", "Handoff"]) {
    await expect(page.getByRole("tab", { name, exact: true })).toHaveCount(0);
  }
  await page
    .getByRole("button", { name: "Device status", exact: true })
    .click();
  await expect(page.getByText(/This workflow was retired/)).toBeVisible();
  await expect(page.getByRole("button", { name: /retry/i })).toHaveCount(0);
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download draft" }).click();
  const downloaded = await downloading;
  const recovered = JSON.parse(
    await readFile((await downloaded.path())!, "utf8"),
  );
  expect(recovered).toMatchObject({
    requestId: oldDraft.requestId,
    status: "conflict",
    changes: oldDraft.changes,
  });
  expect(replayed).not.toContainEqual(
    expect.objectContaining({ requestId: oldDraft.requestId }),
  );
});
