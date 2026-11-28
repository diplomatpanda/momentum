import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test("plan nested project work and review its source note from Hideout", async ({
  page,
  request,
  baseURL,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Uses a disposable local workspace.");
  const token = crypto.randomUUID().slice(0, 8);
  const date = new Date(
    Date.UTC(2040, 0, 3 + (parseInt(token, 16) % 15000) * 7, 16),
  );
  await page.clock.setFixedTime(date);
  const dateKey = date.toISOString().slice(0, 10);
  const post = async (route: string, body: Record<string, unknown>) => {
    const response = await request.post(route, {
      data: { requestId: crypto.randomUUID(), ...body },
    });
    expect(
      response.ok(),
      `${route} (${response.status()}): ${await response.text()}`,
    ).toBeTruthy();
    return response.json();
  };
  const areaName = `Design ${token}`;
  const parentName = `Prototype ${token}`;
  const childName = `Packaging ${token}`;
  const taskTitle = `Choose paper ${token}`;
  const questTitle = `Proof set ${token}`;
  const noteTitle = `Paper reference ${token}`;
  const area = (await post("/api/areas", { name: areaName })).area;
  const parent = (
    await post("/api/projects", { name: parentName, areaId: area.id })
  ).project;
  const child = (
    await post("/api/projects", { name: childName, parentProjectId: parent.id })
  ).project;
  const task = (
    await post("/api/tasks", { title: taskTitle, projectId: child.id })
  ).task;
  const quest = (
    await post("/api/quest-groups", { title: questTitle, projectId: child.id })
  ).quest;
  const note = (await post("/api/library", { text: noteTitle })).item;
  for (const [path, label] of [
    [`/tasks/${task.id}`, /add.*(this )?week/i],
    [`/quests/${quest.id}`, /add.*(this )?week/i],
    [`/library/${note.id}`, /review this week/i],
  ] as const) {
    await page.goto(path);
    const add = page.getByRole("button", { name: label }).first();
    await add.focus();
    await add.press("Enter");
    await expect(
      page
        .getByRole("button", {
          name: /added.*week|already.*week|in this week|planned.*week/i,
        })
        .first(),
    ).toBeVisible();
  }
  const week = async () =>
    (await (await request.get(`/api/weekly-shortlist?date=${dateKey}`)).json())
      .week;
  expect((await week()).items.map((item: { id: string }) => item.id)).toEqual([
    task.id,
    quest.id,
    note.id,
  ]);
  await page.goto("/");
  const card = page
    .getByRole("article")
    .filter({ has: page.getByRole("button", { name: new RegExp(taskTitle) }) })
    .first();
  await card
    .getByRole("button", { name: new RegExp(taskTitle) })
    .first()
    .press("Enter");
  await expect(card.getByText(areaName)).toBeVisible();
  await expect(card.getByRole("link", { name: parentName })).toBeVisible();
  await card.getByRole("button", { name: `Mark ${taskTitle} done` }).click();
  await expect
    .poll(
      async () =>
        (await week()).items.find((item: { id: string }) => item.id === task.id)
          ?.followThrough,
    )
    .toBe("completed");
  const review = page
    .getByRole("article")
    .filter({ has: page.getByRole("button", { name: new RegExp(noteTitle) }) })
    .first();
  await review.getByRole("button", { name: /done|mark reviewed/i }).click();
  await expect
    .poll(
      async () =>
        (await week()).items.find((i: { id: string }) => i.id === note.id)
          ?.followThrough,
    )
    .toBe("completed");
  await page.reload();
  expect((await week()).items.map((item: { id: string }) => item.id)).toEqual([
    task.id,
    quest.id,
    note.id,
  ]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBeTruthy();
});
