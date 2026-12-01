import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";
import {
  currentWorkspaceWeek,
  previousMondayForWeekStart,
} from "../lib/weekly-shortlist";

const saveScratchButtonName = /^Save to Scratch(?: \(Ctrl\/Cmd\+Enter\))?$/;

async function capture(page: Page) {
  await page.getByRole("button", { name: "Capture", exact: true }).click();
  return page.getByRole("dialog", { name: "Quick capture" });
}

async function queuedCaptureDatabases(page: Page) {
  return page.evaluate(async () => {
    const existing = new Set(
      (await indexedDB.databases()).map(({ name }) => name),
    );
    async function records(databaseName: string, storeName: string) {
      if (!existing.has(databaseName)) return [];
      return new Promise<unknown[]>((resolve, reject) => {
        const request = indexedDB.open(databaseName);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains(storeName)) {
            database.close();
            resolve([]);
            return;
          }
          const transaction = database.transaction(storeName, "readonly");
          const read = transaction.objectStore(storeName).getAll();
          read.onsuccess = () => {
            database.close();
            resolve(read.result as unknown[]);
          };
          read.onerror = () => reject(read.error);
        };
      });
    }
    return {
      legacyCaptures: await records("momentum-capture-outbox", "captures"),
      legacyTasks: await records("momentum-capture-outbox", "tasks"),
      workspaceCaptures: await records(
        "momentum-workspace-capture-outbox",
        "captures",
      ),
      linkedCaptures: await records(
        "momentum-linked-capture-outbox",
        "captures",
      ),
    };
  });
}

async function seedLegacyQueuedTypes(
  page: Page,
  marker: string,
  projectId: string,
) {
  await page.evaluate(
    ({ marker, projectId }) =>
      new Promise<void>((resolve, reject) => {
        const requestId = () => crypto.randomUUID();
        const open = indexedDB.open("momentum-capture-outbox", 2);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const database = open.result;
          const transaction = database.transaction(
            ["captures", "tasks"],
            "readwrite",
          );
          transaction.objectStore("captures").put({
            requestId: requestId(),
            text: `https://example.test/${marker}`,
            context: "A little context",
            createdAt: Date.now(),
            status: "pending",
          });
          transaction.objectStore("captures").put({
            requestId: requestId(),
            text: `Review ${marker}\nDetail`,
            context: "A little context",
            kind: "Review",
            createdAt: Date.now() + 1,
            status: "pending",
          });
          transaction.oncomplete = () => {
            database.close();
            const workspace = indexedDB.open(
              "momentum-workspace-capture-outbox",
              1,
            );
            workspace.onerror = () => reject(workspace.error);
            workspace.onupgradeneeded = () => {
              const store = workspace.result.createObjectStore("captures", {
                keyPath: "requestId",
              });
              store.createIndex("status", "status", { unique: false });
              store.createIndex("createdAt", "createdAt", { unique: false });
            };
            workspace.onsuccess = () => {
              const db = workspace.result;
              const tx = db.transaction("captures", "readwrite");
              tx.objectStore("captures").put({
                requestId: requestId(),
                type: "task",
                title: `Task ${marker}`,
                notes: "Detail",
                projectId,
                projectName: "Offline link",
                addToThisWeek: true,
                createdAt: Date.now() + 2,
                status: "pending",
              });
              tx.oncomplete = () => {
                db.close();
                const linked = indexedDB.open(
                  "momentum-linked-capture-outbox",
                  1,
                );
                linked.onerror = () => reject(linked.error);
                linked.onupgradeneeded = () => {
                  const store = linked.result.createObjectStore("captures", {
                    keyPath: "requestId",
                  });
                  store.createIndex("status", "status", { unique: false });
                  store.createIndex("createdAt", "createdAt", {
                    unique: false,
                  });
                };
                linked.onsuccess = () => {
                  const linkedDb = linked.result;
                  const linkedTx = linkedDb.transaction(
                    "captures",
                    "readwrite",
                  );
                  const store = linkedTx.objectStore("captures");
                  store.put({
                    requestId: requestId(),
                    type: "project",
                    title: `Project ${marker}`,
                    notes: "Detail",
                    createdAt: Date.now() + 3,
                    status: "pending",
                  });
                  store.put({
                    requestId: requestId(),
                    type: "quest",
                    title: `Quest ${marker}`,
                    notes: "Detail",
                    projectId,
                    projectName: "Offline link",
                    createdAt: Date.now() + 4,
                    status: "pending",
                  });
                  linkedTx.oncomplete = () => {
                    linkedDb.close();
                    resolve();
                  };
                  linkedTx.onerror = () => reject(linkedTx.error);
                };
              };
              tx.onerror = () => reject(tx.error);
            };
          };
          transaction.onerror = () => reject(transaction.error);
        };
      }),
    { marker, projectId },
  );
}

test("replays all six offline types once without touching a newer draft", async ({
  page,
  baseURL,
}) => {
  const databaseUrl = process.env.TEST_DATABASE_URL;
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !databaseUrl ||
      databaseUrl !== process.env.DATABASE_URL,
    "Use a disposable local database.",
  );
  const marker = crypto.randomUUID();
  const link = `https://example.test/${marker}`;
  const title = (type: string) => `${type} ${marker}`;
  const sql = postgres(databaseUrl!, { max: 1 });
  const linkedProjectId = crypto.randomUUID();
  const linkedProjectRequestId = crypto.randomUUID();
  await sql`
    INSERT INTO projects (id, owner_key, request_id, name, description, created_at, updated_at, version)
    VALUES (${linkedProjectId}, 'local', ${linkedProjectRequestId}, ${"Offline link " + marker}, '', now(), now(), 1)
  `;
  const projectIds: string[] = [];
  let reconnected = false;
  await page.route("**/api/projects**", async (route) => {
    const requestUrl = new URL(route.request().url());
    if (
      route.request().method() === "GET" &&
      requestUrl.searchParams.get("view") === "choices"
    ) {
      await route.fulfill({
        status: 200,
        json: { projects: [{ id: linkedProjectId, name: "Offline link" }] },
      });
      return;
    }
    if (route.request().method() !== "POST") return route.continue();
    if (!reconnected) return route.abort("internetdisconnected");
    const result = await route.fetch();
    if (result.ok()) {
      projectIds.push(route.request().postDataJSON().requestId as string);
      if (projectIds.length === 1) return route.abort("connectionreset");
    }
    await route.fulfill({ response: result });
  });

  try {
    const currentWeek = currentWorkspaceWeek();
    const priorWeek = previousMondayForWeekStart(currentWeek);
    await page.clock.setFixedTime(new Date(priorWeek + "T12:00:00Z"));
    await page.goto("/");
    await page.context().setOffline(true);
    for (const type of ["Scratch"] as const) {
      const dialog = await capture(page);
      await expect(dialog.getByLabel("Text or URL")).toBeEmpty();
      await dialog.getByLabel("Text or URL").fill(title(type) + "\nDetail");
      await dialog.getByLabel("Context (optional)").fill("A little context");
      await dialog.getByRole("button", { name: saveScratchButtonName }).click();
      await expect(dialog).toBeHidden();
      await expect(
        page.getByText("Queued on this device.", { exact: false }),
      ).toBeVisible();
    }
    expect(projectIds).toHaveLength(0);
    await seedLegacyQueuedTypes(page, marker, linkedProjectId);
    const queued = await queuedCaptureDatabases(page);
    expect(queued.legacyCaptures).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: title("Task") }),
      ]),
    );
    expect(queued.linkedCaptures).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "quest",
          title: title("Quest"),
          projectId: linkedProjectId,
        }),
      ]),
    );
    expect(queued.workspaceCaptures).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "task",
          title: title("Task"),
          projectId: linkedProjectId,
          addToThisWeek: true,
        }),
      ]),
    );

    const newer = await capture(page);
    await newer.getByLabel("Text or URL").fill("A newer draft");
    await newer.getByLabel("Context (optional)").fill("Keep this context");
    reconnected = true;
    await page.clock.setFixedTime(new Date());
    await page.context().setOffline(false);
    await expect.poll(() => projectIds.length).toBe(1);
    await expect(page.getByText("Saved quest", { exact: true })).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(
      page.getByText("Saved project", { exact: true }),
    ).toBeVisible();
    await expect(newer.getByLabel("Text or URL")).toHaveValue("A newer draft");
    await expect(newer.getByLabel("Context (optional)")).toHaveValue(
      "Keep this context",
    );
    expect(projectIds).toEqual([projectIds[0], projectIds[0]]);
    await newer.getByRole("button", { name: "Cancel", exact: true }).click();
    for (const name of [
      "Open task",
      "Open saved item",
      "Open review item",
      "Open project",
      "Open quest",
      "Open Scratch",
    ])
      await expect(page.getByRole("link", { name, exact: true })).toBeVisible();

    const tasks =
      await sql`SELECT notes, project_id FROM quests WHERE title=${title("Task")}`;
    const memberships = await sql`
      SELECT m.week_start::text FROM weekly_quest_memberships m
      JOIN quests q ON q.id = m.quest_id WHERE q.title = ${title("Task")}
    `;
    const projects =
      await sql`SELECT description FROM projects WHERE name=${title("Project")}`;
    const quests =
      await sql`SELECT notes, project_id FROM quest_groups WHERE title=${title("Quest")}`;
    const library =
      await sql`SELECT kind, user_comment FROM content_items WHERE body=${link} OR body=${title("Review") + "\nDetail"} ORDER BY kind`;
    const scratch =
      await sql`SELECT tags, kind, user_comment FROM content_items WHERE body=${title("Scratch") + "\nDetail"}`;
    expect(tasks).toEqual([{ notes: "Detail", project_id: linkedProjectId }]);
    expect(memberships).toEqual([{ week_start: currentWeek }]);
    await expect(
      page.getByText("Task added to This Week", { exact: true }),
    ).toBeVisible();
    expect(projects).toEqual([{ description: "Detail" }]);
    expect(quests).toEqual([{ notes: "Detail", project_id: linkedProjectId }]);
    expect(library).toEqual([
      { kind: "Link", user_comment: "A little context" },
      { kind: "Review", user_comment: "A little context" },
    ]);
    expect(scratch).toEqual([
      { tags: ["scratch"], kind: "Note", user_comment: "A little context" },
    ]);
  } finally {
    await page.context().setOffline(false);
    await sql`DELETE FROM weekly_quest_memberships WHERE quest_id IN (SELECT id FROM quests WHERE title=${title("Task")})`;
    await sql.end();
  }
});

test("restores a rejected queued Scratch capture for editing", async ({
  page,
}) => {
  const writes: Array<{
    requestId: string;
    title: string;
  }> = [];
  await page.route("**/api/library", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const { requestId, text } = route.request().postDataJSON() as {
      requestId: string;
      text: string;
    };
    writes.push({
      requestId,
      title: text,
    });
    if (writes.length === 1) return route.abort("connectionreset");
    if (text === "Rejected scratch")
      return route.fulfill({
        status: 400,
        json: { error: "Please edit the Scratch." },
      });
    return route.fulfill({
      status: 201,
      json: {
        item: {
          id: "326114b3-df18-4fb7-965e-829af91cff8a",
          body: text,
          title: text.split(/\r?\n/, 1)[0],
          userComment: null,
          kind: "Note",
          version: 1,
        },
      },
    });
  });
  await page.goto("/");
  let dialog = await capture(page);
  await dialog.getByLabel("Text or URL").fill("Rejected scratch");
  await dialog.getByRole("button", { name: saveScratchButtonName }).click();
  await expect(dialog).toBeHidden();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  dialog = await capture(page);
  await dialog.getByText("Captures that need attention (1)").click();
  await expect(dialog.getByText("Please edit the Scratch.")).toBeVisible();
  await dialog.getByRole("button", { name: "Edit draft" }).click();
  await expect(dialog.getByLabel("Text or URL")).toHaveValue(
    "Rejected scratch",
  );
  await dialog.getByLabel("Text or URL").fill("Recovered scratch");
  await dialog.getByRole("button", { name: saveScratchButtonName }).click();
  await expect(page.getByRole("link", { name: "Open Scratch" })).toBeVisible();
  expect(writes).toHaveLength(3);
  expect(writes[0].requestId).toBe(writes[1].requestId);
  expect(writes[2].requestId).not.toBe(writes[0].requestId);
  dialog = await capture(page);
  await expect(
    dialog.getByText("Captures that need attention", { exact: false }),
  ).toHaveCount(0);
});
