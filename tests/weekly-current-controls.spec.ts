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

test("adds weekly quests through the task detail flow", async ({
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

    const afterDetail = await currentWeek(request);
    await save(currentWeeklyUrl, await currentWeek(request), [
      ...refs(afterDetail),
      groupRefs[26],
    ]);
    const expected = [...refs(afterDetail), groupRefs[26]];
    await expect
      .poll(async () => refs(await currentWeek(request)))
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
  const add = page.getByRole("button", { name: "Add task to this week" });
  const addBounds = (await add.boundingBox())!;
  expect(addBounds.width).toBeGreaterThanOrEqual(44);
  expect(addBounds.height).toBeGreaterThanOrEqual(44);

  await add.click();
  const dialog = page.getByRole("dialog", { name: "New This Week" });
  const titleField = dialog.getByRole("textbox", { name: "Task title" });
  await expect(titleField).toBeFocused();
  expect(
    await dialog.locator("form").evaluate((form) => {
      const formElement = form as HTMLFormElement;
      const title = formElement.elements.namedItem("title");
      const notes = formElement.elements.namedItem("notes");
      const actions = form.querySelector(".dialog-actions");
      if (
        !(title instanceof HTMLElement) ||
        !(notes instanceof HTMLElement) ||
        !actions
      )
        return null;
      const follows = (before: Node, after: Node) =>
        Boolean(
          before.compareDocumentPosition(after) &
          Node.DOCUMENT_POSITION_FOLLOWING,
        );
      return {
        titleBeforeActions: follows(title, actions),
        actionsBeforeNotes: follows(actions, notes),
      };
    }),
  ).toEqual({ titleBeforeActions: true, actionsBeforeNotes: true });
  expect(
    (await new AxeBuilder({ page }).include("dialog[open]").analyze())
      .violations,
  ).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(add).toBeFocused();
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

test("a weekly rollover keeps the required destination below the actions", async ({
  page,
  request,
}) => {
  const response = await request.get("/api/hideout/work?week=current");
  expect(response.ok()).toBe(true);
  const work = await response.json();
  let rolled = false;
  await page.route("**/api/hideout/work?week=current", (route) =>
    route.fulfill({
      json: {
        ...work,
        weekStart: rolled
          ? work.weekStart
          : previousMondayForWeekStart(work.weekStart),
      },
    }),
  );

  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto("/");
  await expect(page.getByText(/of \d+ tasks? complete/)).toBeVisible();
  await page.getByRole("button", { name: "Add task to this week" }).click();
  const dialog = page.getByRole("dialog", { name: "New This Week" });
  const title = dialog.getByRole("textbox", { name: "Task title" });
  await title.fill("Keep the draft during rollover");

  rolled = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const destination = dialog.getByRole("combobox", { name: /destination/ });
  await expect(destination).toBeVisible();
  await expect(title).toHaveValue("Keep the draft during rollover");
  const create = dialog.getByRole("button", { name: "Create task" });
  expect((await destination.boundingBox())!.y).toBeGreaterThan(
    (await create.boundingBox())!.y,
  );

  const writes: unknown[] = [];
  await page.route("**/api/tasks", (route) => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({
      status: 503,
      json: { error: "Test write captured" },
    });
  });
  await create.click();
  await expect(destination).toBeFocused();
  expect(writes).toHaveLength(0);
  await destination.selectOption(work.weekStart);
  await create.click();
  await expect(dialog.getByRole("alert")).toHaveText("Test write captured");
  expect(writes).toEqual([
    expect.objectContaining({
      title: "Keep the draft during rollover",
      expectedWeekStart: work.weekStart,
      previousWeekConfirmed: false,
    }),
  ]);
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

test("keeps the weekly task form open for same-week repeating creates", async ({
  page,
}) => {
  await page.goto("/");
  const add = page.getByRole("button", { name: "Add task to this week" });
  await add.click();
  const dialog = page.getByRole("dialog", { name: "New This Week" });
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
