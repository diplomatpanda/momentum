import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type APIRequestContext } from "@playwright/test";
import postgres from "postgres";
import {
  currentWeeklyUrl,
  currentWorkspaceWeek,
  previousMondayForWeekStart,
  type WeeklyItemRef,
  type WeeklyWeek,
} from "../lib/weekly-shortlist";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(({ baseURL }) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL,
    "Use a disposable database.",
  );
});

async function currentWeek(request: APIRequestContext) {
  const response = await request.get(currentWeeklyUrl);
  expect(response.ok()).toBe(true);
  return (await response.json()).week;
}

test("adds quests and carries quests and reviews after the first 25", async ({
  page,
  request,
}) => {
  test.setTimeout(60_000);
  const prefix = `Long weekly quest list ${crypto.randomUUID().slice(0, 8)}`;
  const sql = postgres(process.env.TEST_DATABASE_URL!);
  let groups: { id: string; title: string }[];
  try {
    groups = await sql<{ id: string; title: string }[]>`
      INSERT INTO quest_groups (id, request_id, title, created_at, updated_at)
      SELECT gen_random_uuid(), gen_random_uuid(), ${prefix} || ' ' || n, now(), now()
      FROM generate_series(1, 28) AS n
      RETURNING id, title
    `;
  } finally {
    await sql.end();
  }
  const noteTitle = `${prefix} review`;
  const noteResponse = await request.post("/api/library", {
    data: { requestId: crypto.randomUUID(), text: noteTitle },
  });
  expect(noteResponse.status()).toBe(201);
  const review = {
    kind: "review",
    id: (await noteResponse.json()).item.id,
  } as const;
  const groupRefs = groups.map(({ id }) => ({ kind: "quest" as const, id }));
  const initial = await currentWeek(request);
  const priorUrl = `/api/weekly-shortlist?date=${previousMondayForWeekStart(initial.weekStart)}`;
  const priorResponse = await request.get(priorUrl);
  expect(priorResponse.ok()).toBe(true);
  const prior = (await priorResponse.json()).week as WeeklyWeek;
  const refs = (week: WeeklyWeek) =>
    week.items.map(({ kind, id }) => ({ kind, id }));
  const save = async (
    url: string,
    week: WeeklyWeek,
    items: WeeklyItemRef[],
  ) => {
    const response = await request.put(url, {
      data: { weekStart: week.weekStart, expectedVersion: week.version, items },
    });
    expect(response.status(), await response.text()).toBe(200);
  };

  try {
    await save(currentWeeklyUrl, initial, [
      ...refs(initial),
      ...groupRefs.slice(0, 25),
    ]);
    await save(priorUrl, prior, [...refs(prior), groupRefs[27], review]);

    await page.goto(`/quests/${groups[25].id}`);
    await page
      .getByRole("button", { name: "Add this week", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Added this week", exact: true }),
    ).toBeDisabled();

    await page.goto("/");
    await page.getByRole("button", { name: "Edit week", exact: true }).click();
    const editor = page.getByRole("region", {
      name: "Weekly list",
      exact: true,
    });
    await editor.getByLabel("Add work").selectOption(`quest:${groups[26].id}`);
    await editor.getByRole("button", { name: "Add", exact: true }).click();
    await editor
      .getByRole("button", { name: "Carry forward last week", exact: true })
      .click();
    await expect(
      editor.getByRole("link", { name: groups[27].title, exact: true }),
    ).toBeVisible();
    await expect(
      editor.getByRole("link", { name: noteTitle, exact: true }),
    ).toBeVisible();
    await editor
      .getByRole("button", { name: "Save list", exact: true })
      .click();
    const expected = [...groupRefs, review];
    const fixtureIds = new Set(expected.map(({ id }) => id));
    await expect
      .poll(async () =>
        refs(await currentWeek(request)).filter(({ id }) => fixtureIds.has(id)),
      )
      .toEqual(expected);
  } finally {
    const latestPrior = (await (await request.get(priorUrl)).json())
      .week as WeeklyWeek;
    await save(priorUrl, latestPrior, refs(prior));
    await save(currentWeeklyUrl, await currentWeek(request), refs(initial));
  }
});

test("current-week removal preserves work and rejects stale week and version", async ({
  request,
}) => {
  const requestId = () => crypto.randomUUID();
  const createdTask = await request.post("/api/tasks", {
    data: { requestId: requestId(), title: "Keep this Task" },
  });
  const task = (await createdTask.json()).task;
  const createdNote = await request.post("/api/library", {
    data: { requestId: requestId(), text: "Keep this Note in Review" },
  });
  const note = (await createdNote.json()).item;
  const taskRef = { kind: "task", id: task.id };
  const reviewRef = { kind: "review", id: note.id };
  const initial = await currentWeek(request);
  expect(initial.weekStart).toBe(currentWorkspaceWeek());
  let week = initial;
  for (const item of [taskRef, reviewRef]) {
    const response = await request.post(currentWeeklyUrl, {
      data: {
        action: "add",
        weekStart: week.weekStart,
        expectedVersion: week.version,
        item,
      },
    });
    expect(response.ok()).toBe(true);
    week = (await response.json()).week;
  }
  const remove = (
    item: typeof taskRef,
    expectedVersion: number,
    weekStart = week.weekStart,
  ) =>
    request.post(currentWeeklyUrl, {
      data: { action: "remove", item, expectedVersion, weekStart },
    });

  const wrongWeek = await remove(
    taskRef,
    week.version,
    previousMondayForWeekStart(week.weekStart),
  );
  expect(wrongWeek.status()).toBe(409);
  expect((await wrongWeek.json()).week.weekStart).toBe(week.weekStart);
  expect((await remove(taskRef, initial.version)).status()).toBe(409);
  const removedTask = await remove(taskRef, week.version);
  expect(removedTask.ok()).toBe(true);
  week = (await removedTask.json()).week;
  expect(week.items).not.toEqual(
    expect.arrayContaining([expect.objectContaining(taskRef)]),
  );

  const removedNote = await remove(reviewRef, week.version);
  expect(removedNote.ok()).toBe(true);
  expect((await removedNote.json()).week.items).not.toEqual(
    expect.arrayContaining([expect.objectContaining(reviewRef)]),
  );
  expect(
    (await (await request.get(`/api/tasks/${task.id}`)).json()).task.archivedAt,
  ).toBeNull();
  const movement = await request.get(`/api/movement/review?item=${note.id}`);
  expect(movement.ok()).toBe(true);
  expect((await movement.json()).items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ contentItemId: note.id, state: "pending" }),
    ]),
  );
});

test("creates a task in this week with an idempotent retry", async ({
  page,
  request,
}) => {
  const title = `Task from This Week ${crypto.randomUUID().slice(0, 8)}`;
  const notes = "Notes from the weekly task form.";
  await page.goto("/");
  await expect(page.getByText(/of \d+ tasks? complete/)).toBeVisible();
  const edit = page.getByRole("button", { name: "Edit week", exact: true });
  const add = page.getByRole("button", { name: "Add task to this week" });
  const editBounds = (await edit.boundingBox())!;
  const addBounds = (await add.boundingBox())!;
  expect(addBounds.y + addBounds.height / 2).toBeCloseTo(
    editBounds.y + editBounds.height / 2,
  );
  expect(addBounds.x).toBeGreaterThan(editBounds.x);
  expect(addBounds.width).toBeGreaterThanOrEqual(44);
  expect(addBounds.height).toBeGreaterThanOrEqual(44);

  await add.click();
  const dialog = page.getByRole("dialog", { name: "New task for this week" });
  const titleField = dialog.getByRole("textbox", { name: "Task title" });
  await expect(titleField).toBeFocused();
  expect(
    (await new AxeBuilder({ page }).include("dialog[open]").analyze())
      .violations,
  ).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(add).toBeFocused();
  await edit.click();
  const editor = page.getByRole("region", { name: "Weekly list" });
  await expect(editor).toBeVisible();
  await add.click();
  await titleField.fill(title);
  await dialog.getByLabel("Notes (optional)").fill(notes);

  let taskId = "";
  const requestIds: string[] = [];
  await page.route("**/api/tasks", async (route) => {
    const input = route.request().postDataJSON();
    expect(input).toMatchObject({ title, notes, addToThisWeek: true });
    requestIds.push(input.requestId);
    const response = await route.fetch();
    const { task } = await response.json();
    if (requestIds.length === 1) {
      expect(response.status()).toBe(201);
      taskId = task.id;
      await route.fulfill({
        status: 503,
        json: { error: "The connection was interrupted." },
      });
    } else {
      expect(response.status()).toBe(200);
      expect(task.id).toBe(taskId);
      await route.fulfill({ response });
    }
  });
  const submit = dialog.getByRole("button", {
    name: "Create task",
    exact: true,
  });
  await submit.click();
  await expect(dialog.getByRole("alert")).toContainText(
    "connection was interrupted",
  );
  await expect(titleField).toHaveValue(title);
  await submit.click();
  await expect(dialog).toHaveCount(0);
  await expect(add).toBeFocused();
  await expect(
    page.getByRole("button", { name: `Mark ${title} done` }),
  ).toHaveCount(1);
  await expect(editor.getByText(title, { exact: true })).toBeVisible();
  const createdCard = page.locator(`[data-hideout-task-id="${taskId}"]`);
  await expect(createdCard).toHaveClass(/hideout-card-highlight/);
  await expect(add).toBeFocused();
  await expect(page).toHaveURL("/");
  expect(requestIds).toEqual([requestIds[0], requestIds[0]]);
  const week = await currentWeek(request);
  expect(
    week.items.filter((item: { id: string }) => item.id === taskId),
  ).toHaveLength(1);
  const saved = (await (await request.get(`/api/tasks/${taskId}`)).json()).task;
  expect(saved).toMatchObject({ title, notes });
  await page.reload();
  await expect(
    page.getByRole("button", { name: `Mark ${title} done` }),
  ).toHaveCount(1);
});

test("rejects a weekly task create when the expected week is stale", async ({
  request,
}) => {
  const staleWeek = previousMondayForWeekStart(currentWorkspaceWeek());
  const title = `Stale weekly task ${crypto.randomUUID().slice(0, 8)}`;
  const response = await request.post("/api/tasks", {
    data: {
      requestId: crypto.randomUUID(),
      title,
      addToThisWeek: true,
      expectedWeekStart: staleWeek,
    },
  });
  expect(response.status()).toBe(409);
  expect(await response.json()).toMatchObject({
    error: expect.stringContaining("week changed"),
  });
  const week = await currentWeek(request);
  expect(week.items).not.toEqual(
    expect.arrayContaining([expect.objectContaining({ title })]),
  );
});

test("filters the weekly list and supports drag and keyboard reorder", async ({
  page,
  request,
}, testInfo) => {
  test.skip(
    testInfo.project.name === "phone",
    "Native drag-and-drop is not supported by the touch emulation project.",
  );
  const firstTitle = `Searchable first ${crypto.randomUUID().slice(0, 8)}`;
  const secondTitle = `Searchable second ${crypto.randomUUID().slice(0, 8)}`;
  const created = await Promise.all(
    [firstTitle, secondTitle].map((title) =>
      request.post("/api/tasks", {
        data: { requestId: crypto.randomUUID(), title },
      }),
    ),
  );
  await Promise.all(
    created.map(async (response) => {
      expect(response.status()).toBe(201);
      await response.json();
    }),
  );
  const initial = await currentWeek(request);
  const initialRefs: WeeklyItemRef[] = initial.items.map(
    (item: { kind: WeeklyItemRef["kind"]; id: string }) => ({
      kind: item.kind,
      id: item.id,
    }),
  );
  try {
    await page.goto("/");
    await page.getByRole("button", { name: "Edit week", exact: true }).click();
    const editor = page.getByRole("region", {
      name: "Weekly list",
      exact: true,
    });
    await editor.getByLabel("Search tasks and quests").fill("Searchable first");
    // Native <option> elements are not exposed as visible in Chromium even
    // when they are present in the filtered select; presence is the behavior
    // we need to verify here.
    await expect(editor.getByRole("option", { name: firstTitle })).toHaveCount(
      1,
    );
    await expect(editor.getByRole("option", { name: secondTitle })).toHaveCount(
      0,
    );
    await editor.getByLabel("Add work").selectOption({ label: firstTitle });
    await editor.getByRole("button", { name: "Add", exact: true }).click();
    await editor
      .getByLabel("Search tasks and quests")
      .fill("Searchable second");
    await editor.getByLabel("Add work").selectOption({ label: secondTitle });
    await editor.getByRole("button", { name: "Add", exact: true }).click();
    const rows = editor.locator(".weekly-shortlist-item");
    await expect(rows).toHaveCount(initial.items.length + 2);
    const firstRow = rows.filter({ hasText: firstTitle });
    const secondRow = rows.filter({ hasText: secondTitle });
    await expect(firstRow).toHaveAttribute("draggable", "true");
    const beforeKeyboard = await rows.allTextContents();
    const firstIndex = beforeKeyboard.findIndex((text) =>
      text.includes(firstTitle),
    );
    await firstRow.getByRole("button", { name: "Move down" }).press("Enter");
    const afterKeyboard = await rows.allTextContents();
    expect(afterKeyboard.findIndex((text) => text.includes(firstTitle))).toBe(
      firstIndex + 1,
    );
    await secondRow.dragTo(firstRow, {
      sourcePosition: { x: 8, y: 8 },
      targetPosition: { x: 8, y: 8 },
    });
    await expect
      .poll(async () => {
        const afterDrag = await rows.allTextContents();
        return (
          afterDrag.findIndex((text) => text.includes(secondTitle)) -
          afterDrag.findIndex((text) => text.includes(firstTitle))
        );
      })
      .toBe(1);
    await editor
      .getByRole("button", { name: "Save list", exact: true })
      .click();
    await expect(editor.getByText("Weekly list saved.")).toBeVisible();
  } finally {
    const latest = await currentWeek(request);
    await request.put(currentWeeklyUrl, {
      data: {
        weekStart: latest.weekStart,
        expectedVersion: latest.version,
        items: initialRefs,
      },
    });
  }
});

test("keeps the weekly task form open for same-week repeating creates", async ({
  page,
}) => {
  await page.goto("/");
  const add = page.getByRole("button", { name: "Add task to this week" });
  await add.click();
  const dialog = page.getByRole("dialog", { name: "New task for this week" });
  const title = dialog.getByRole("textbox", { name: "Task title" });
  await dialog.getByRole("checkbox", { name: "Create multiple" }).check();
  await title.fill(`Repeat one ${crypto.randomUUID().slice(0, 8)}`);
  await dialog
    .getByRole("button", { name: "Create task", exact: true })
    .click();
  await expect(
    dialog.getByRole("status").filter({ hasText: /Task added to this week/ }),
  ).toBeVisible();
  await expect(dialog).toBeVisible();
  await expect(title).toHaveValue("");
  await expect(title).toBeFocused();
  await dialog.getByRole("checkbox", { name: "Create multiple" }).uncheck();
  await title.fill(`Repeat two ${crypto.randomUUID().slice(0, 8)}`);
  await dialog
    .getByRole("button", { name: "Create task", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(add).toBeFocused();
});

test("a stale editor draft requires an explicit choice before saving to a new week", async ({
  page,
  request,
}) => {
  const taskTitle = `Unsaved rollover draft ${crypto.randomUUID()}`;
  const response = await request.post("/api/tasks", {
    data: { requestId: crypto.randomUUID(), title: taskTitle },
  });
  const { task } = await response.json();
  const next = currentWorkspaceWeek();
  const previous = previousMondayForWeekStart(next);
  const snapshot = (weekStart: string) => ({
    week: { ownerKey: "local", version: 3, weekStart, items: [], quests: [] },
    suggestions: [],
  });
  let obsolete = true;
  let accepted = 0;
  await page.route(`**${currentWeeklyUrl}`, async (route) => {
    if (route.request().method() === "PUT") {
      if (obsolete) {
        obsolete = false;
        await route.fulfill({
          status: 409,
          json: { ...snapshot(next), error: "A new week has started." },
        });
      } else {
        const data = route.request().postDataJSON();
        expect(data.weekStart).toBe(next);
        expect(data.items).toEqual([{ kind: "task", id: task.id }]);
        accepted++;
        const saved = [
          { kind: "task", id: task.id, title: taskTitle, status: "ready" },
        ];
        await route.fulfill({
          json: {
            ...snapshot(next),
            week: { ...snapshot(next).week, items: saved, quests: saved },
          },
        });
      }
      return;
    }
    await route.fulfill({ json: snapshot(obsolete ? previous : next) });
  });
  await page.route("**/api/hideout/work?week=current", (route) =>
    route.fulfill({
      json: {
        weekStart: previous,
        weekVersion: 3,
        taskProgress: { completed: 0, total: 0 },
        items: [],
        agents: [],
      },
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Edit week", exact: true }).click();
  const editor = page.getByRole("region", { name: "Weekly list", exact: true });
  await editor.getByLabel("Add work").selectOption({ label: taskTitle });
  await editor.getByRole("button", { name: "Add", exact: true }).click();
  const save = editor.getByRole("button", { name: "Save list", exact: true });
  await save.click();
  await expect(editor.getByRole("alert")).toHaveText(/A new week has started/);
  await expect(editor.getByRole("link", { name: taskTitle })).toBeVisible();
  await expect(save).toBeDisabled();
  expect(accepted).toBe(0);
  await editor
    .getByRole("button", { name: "Keep draft for this week" })
    .click();
  await save.click();
  await expect(editor.getByText("Weekly list saved.")).toBeVisible();
  expect(accepted).toBe(1);
});
