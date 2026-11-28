import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";
import { localCivilDate } from "../lib/weekly-shortlist";

test.beforeEach(({ baseURL }) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Use a disposable workspace.",
  );
});

async function post(request: APIRequestContext, route: string, data: object) {
  const response = await request.post(route, {
    data: { requestId: crypto.randomUUID(), ...data },
  });
  expect(response.ok(), `${route}: ${await response.text()}`).toBeTruthy();
  return response.json();
}

async function week(request: APIRequestContext, date: string) {
  const response = await request.get(`/api/weekly-shortlist?date=${date}`);
  expect(response.ok()).toBeTruthy();
  return (await response.json()).week as {
    version: number;
    items: { id: string; kind: string }[];
  };
}

test("browse the full task hierarchy and add, archive and undo a task", async ({
  page,
  request,
}, testInfo) => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const parentName = `Workshop ${suffix}`;
  const childName = `Bench ${suffix}`;
  const emptyName = `Empty studio ${suffix}`;
  const groupName = `Build the shelf ${suffix}`;
  const emptyQuestName = `Future sketches ${suffix}`;
  const taskTitle = `Mark the long shelves for the next workshop build ${suffix}`;
  const parent = (await post(request, "/api/projects", { name: parentName }))
    .project;
  const child = (
    await post(request, "/api/projects", {
      name: childName,
      parentProjectId: parent.id,
    })
  ).project;
  const other = (await post(request, "/api/projects", { name: emptyName }))
    .project;
  const group = (
    await post(request, "/api/quest-groups", {
      title: groupName,
      projectId: child.id,
    })
  ).quest;
  await post(request, "/api/quest-groups", {
    title: emptyQuestName,
    projectId: child.id,
  });
  const task = (
    await post(request, "/api/tasks", {
      title: taskTitle,
      projectId: other.id,
      notes: "Keep the jig level.",
    })
  ).task;
  const loose = (
    await post(request, "/api/tasks", { title: `Separate sanding ${suffix}` })
  ).task;
  const groupVersion = (
    await (await request.get(`/api/quest-groups/${group.id}`)).json()
  ).quest.version;
  expect(
    (
      await request.patch(`/api/quest-groups/${group.id}`, {
        data: {
          version: groupVersion,
          membership: { action: "add", taskId: task.id },
        },
      })
    ).ok(),
  ).toBe(true);

  await page.goto("/quests");
  await expect(
    page.getByRole("button", { name: "List", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  const disclosure = (name: string) =>
    page
      .getByRole("button", { name: new RegExp(name, "i") })
      .and(page.locator("[aria-expanded]"))
      .first();
  await expect(disclosure(emptyName)).toBeVisible();
  await expect(disclosure(parentName)).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(disclosure(childName)).toHaveCount(0);
  await disclosure(parentName).press("Enter");
  await disclosure(childName).click();
  await expect(disclosure(emptyQuestName)).toBeVisible();
  await disclosure(groupName).click();
  await disclosure(taskTitle).click();
  await expect(page.getByText("Keep the jig level.")).toBeVisible();
  const rowColors = (row: ReturnType<typeof disclosure>) =>
    row.evaluate((element) => ({
      background: getComputedStyle(element.parentElement!).backgroundColor,
      icon: getComputedStyle(element.querySelector("svg")!).color,
    }));
  const subproject = disclosure(childName);
  const colors = await Promise.all(
    [
      disclosure(parentName),
      subproject,
      disclosure(groupName),
      disclosure(taskTitle),
    ].map(rowColors),
  );
  expect(new Set(colors.map(({ background }) => background)).size).toBe(4);
  expect(new Set(colors.map(({ icon }) => icon)).size).toBe(4);
  await expect(
    page.getByRole("link", { name: /open task/i }).filter({ visible: true }),
  ).toHaveAttribute("href", `/tasks/${task.id}`);
  await expect(disclosure("No project")).toBeVisible();
  const filter = page.getByRole("combobox", { name: "Project filter" });
  await filter.selectOption(child.id);
  await expect(subproject).toBeVisible();
  expect(await rowColors(subproject)).toEqual(colors[1]);
  await expect(disclosure(taskTitle)).toBeVisible();
  await expect(disclosure("No project")).toHaveCount(0);
  await filter.selectOption("");
  await expect(disclosure("No project")).toBeVisible();
  const scan = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa"])
    .include('[aria-label="Tasks hierarchy"]')
    .analyze();
  expect(scan.violations.map((violation) => violation.id)).toEqual([]);
  if (process.env.MOMENTUM_SCREENSHOTS === "1") {
    const name = `tasks-expanded-${testInfo.project.name}`;
    const path = testInfo.outputPath(`${name}.png`);
    await page.screenshot({ path });
    await testInfo.attach(name, { path, contentType: "image/png" });
  }

  const zone = await page.evaluate(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  const date = localCivilDate(zone);
  const past = new Date(Date.UTC(2020, 0, 6 + (parseInt(suffix, 16) % 240) * 7))
    .toISOString()
    .slice(0, 10);
  const prior = await week(request, past);
  expect(
    (
      await request.post(`/api/weekly-shortlist?date=${past}`, {
        data: {
          action: "add",
          expectedVersion: prior.version,
          item: { kind: "task", id: task.id },
        },
      })
    ).ok(),
  ).toBe(true);
  const add = page.getByRole("button", {
    name: new RegExp(`add.*${taskTitle}.*week|add.*week.*${taskTitle}`, "i"),
  });
  const archive = page.getByRole("button", {
    name: new RegExp(`archive.*${taskTitle}`, "i"),
  });
  for (const control of [add, archive]) {
    const box = await control.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(44);
    expect(box?.height).toBeGreaterThanOrEqual(44);
  }
  await add.click();
  await expect
    .poll(
      async () =>
        (await week(request, date)).items.filter((item) => item.id === task.id)
          .length,
    )
    .toBe(1);
  await expect(
    page.getByRole("button", {
      name: new RegExp(`added.*${taskTitle}|${taskTitle}.*this week`, "i"),
    }),
  ).toBeDisabled();
  const before = await week(request, date);
  await archive.click();
  await expect(disclosure(taskTitle)).toHaveCount(0);
  await expect(disclosure(groupName)).toHaveAttribute("aria-expanded", "true");
  await expect
    .poll(async () => (await week(request, date)).items.map((item) => item.id))
    .toEqual(
      before.items.filter((item) => item.id !== task.id).map((item) => item.id),
    );
  expect((await week(request, date)).version).toBeGreaterThan(before.version);
  expect(
    (await week(request, past)).items.some((item) => item.id === task.id),
  ).toBe(true);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(disclosure(taskTitle)).toBeVisible();
  expect(
    (await week(request, date)).items.some((item) => item.id === task.id),
  ).toBe(false);

  await archive.click();
  await expect(disclosure(taskTitle)).toHaveCount(0);
  await page.getByRole("button", { name: "Board", exact: true }).click();
  await expect(page.getByText(taskTitle, { exact: true })).toHaveCount(0);
  await page.reload();
  await page.locator("summary").filter({ hasText: "Archived tasks" }).click();
  await expect(
    page.getByRole("link", { name: taskTitle, exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: new RegExp(`restore.*${taskTitle}`, "i") })
    .click();
  await expect
    .poll(
      async () =>
        (await (await request.get(`/api/tasks/${task.id}`)).json()).task
          .archivedAt,
    )
    .toBeNull();
  await page.getByRole("button", { name: "Expand all", exact: true }).click();
  await expect(disclosure(taskTitle)).toBeVisible();
  await expect(disclosure(loose.title)).toBeVisible();
  await page.getByRole("button", { name: "Collapse all", exact: true }).click();
  await expect(disclosure(parentName)).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await page.getByRole("button", { name: "Board", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Board", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

test("archive serializes with Weekly add and blocks stale edits", async ({
  request,
}) => {
  const task = (
    await post(request, "/api/tasks", { title: "Verify archive transaction" })
  ).task;
  const date = localCivilDate("UTC");
  const saved = await week(request, date);
  const endpoint = `/api/tasks/${task.id}`;
  expect(
    (
      await request.patch(endpoint, {
        data: {
          action: "archive",
          version: task.version,
          timeZone: "Unknown/Zone",
        },
      })
    ).status(),
  ).toBe(400);
  const [archive] = await Promise.all([
    request.patch(endpoint, {
      data: { action: "archive", version: task.version, timeZone: "UTC" },
    }),
    request.post(`/api/weekly-shortlist?date=${date}`, {
      data: {
        action: "add",
        expectedVersion: saved.version,
        item: { kind: "task", id: task.id },
      },
    }),
  ]);
  expect(archive.ok(), await archive.text()).toBe(true);
  const archived = (await archive.json()).task;
  expect(archived.archivedAt).toBeTruthy();
  expect(
    (await week(request, date)).items.some((item) => item.id === task.id),
  ).toBe(false);
  expect(
    (
      await request.patch(endpoint, {
        data: { action: "restore", version: task.version },
      })
    ).status(),
  ).toBe(409);
  expect(
    (
      await request.patch(endpoint, {
        data: { version: archived.version, title: "Changed while archived" },
      })
    ).status(),
  ).toBe(409);
  expect(
    (
      await request.patch(endpoint, {
        data: { action: "restore", version: archived.version },
      })
    ).ok(),
  ).toBe(true);
});

test("a full week explains why inline add is unavailable", async ({
  page,
  request,
}) => {
  const title = `Full week fixture ${crypto.randomUUID().slice(0, 8)}`;
  await post(request, "/api/tasks", { title });
  const weekStart = await page.evaluate(() => {
    const civil = new Date();
    const monday = new Date(
      Date.UTC(
        civil.getFullYear(),
        civil.getMonth(),
        civil.getDate() - ((civil.getDay() + 6) % 7),
      ),
    );
    return monday.toISOString().slice(0, 10);
  });
  await page.route("**/api/weekly-shortlist?date=*", (route) =>
    route.fulfill({
      json: {
        week: {
          weekStart,
          version: 12,
          items: Array.from({ length: 25 }, (_, index) => ({
            kind: "task",
            id: `fixture-${index}`,
          })),
        },
      },
    }),
  );
  await page.goto("/quests");
  await page.getByRole("button", { name: "Expand all", exact: true }).click();
  await expect(
    page.getByText("This Week is full. Remove an item before adding another."),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: `Add ${title} to this week` }),
  ).toBeDisabled();
});
