import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext } from "@playwright/test";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";
import { currentWorkspaceWeek } from "../lib/weekly-shortlist";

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
  const response = await request.get(
    date === currentWorkspaceWeek()
      ? "/api/weekly-shortlist?week=current"
      : `/api/weekly-shortlist?date=${date}`,
  );
  expect(response.ok()).toBeTruthy();
  return (await response.json()).week as {
    version: number;
    items: { id: string; kind: string }[];
  };
}

test("task card buttons keep the list at its scroll position", async ({
  page,
  request,
}) => {
  const project = (
    await post(request, "/api/projects", {
      name: `Long card list ${crypto.randomUUID()}`,
    })
  ).project;
  const titles = Array.from(
    { length: 28 },
    (_, index) => `Card ${String(index).padStart(2, "0")}`,
  );
  for (const title of titles)
    await post(request, "/api/tasks", {
      title,
      projectId: project.id,
      notes: "Read https://example.test/task-reference.",
    });
  const title = titles[16];
  await page.goto(`/tasks?project=${project.id}`);
  const card = page.getByRole("button", { name: title, exact: true });
  const archive = page.getByRole("button", {
    name: `Archive ${title}`,
    exact: true,
  });
  await archive.evaluate((button) =>
    button.scrollIntoView({ block: "center" }),
  );
  const y = await page.evaluate(() => scrollY);
  expect(y).toBeGreaterThan(0);

  const pageRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/tasks")
      pageRequests.push(request.url());
  });
  await card.click();
  await expect(
    page.getByRole("link", { name: "https://example.test/task-reference" }),
  ).toHaveAttribute("href", "https://example.test/task-reference");
  await card.click();
  const weekly = page.getByRole("button", { name: `This week for ${title}` });
  await weekly.click();
  await expect(weekly).toHaveAttribute("aria-pressed", "true");
  const nearbyCard = page.getByRole("button", {
    name: titles[15],
    exact: true,
  });
  const before = await nearbyCard.evaluate(
    (button) => button.getBoundingClientRect().top,
  );
  const updated = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/projects" && response.ok(),
  );
  await archive.click();
  await updated;
  await expect(card).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({ hasText: `Archived “${title}”.` }),
  ).toBeAttached();
  await expect
    .poll(async () =>
      Math.abs(
        (await nearbyCard.evaluate(
          (button) => button.getBoundingClientRect().top,
        )) - before,
      ),
    )
    .toBeLessThan(8);
  expect(pageRequests).toEqual([]);
});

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

  await page.goto("/tasks");
  await expect(page.getByRole("group", { name: "Task actions" })).toBeVisible();
  const disclosure = (name: string) =>
    page
      .getByRole("button", { name: new RegExp(name, "i") })
      .and(page.locator("[aria-expanded]"))
      .first();
  await expect(disclosure(emptyName)).toHaveCount(0);
  const hide = page.getByRole("button", {
    name: "Hide empty parents",
    exact: true,
  });
  await expect(hide).toHaveAttribute("aria-pressed", "true");
  await hide.click();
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
  ).toHaveAttribute("href", `/tasks/${task.id}?from=tasks&return=%2Ftasks`);
  await expect(disclosure("No project")).toBeVisible();
  const filter = page.getByRole("combobox", { name: "Project filter" });
  await filter.fill(`${parentName} / ${childName}`);
  await expect(subproject).toBeVisible();
  expect(await rowColors(subproject)).toEqual(colors[1]);
  await expect(disclosure(taskTitle)).toBeVisible();
  await expect(disclosure("No project")).toHaveCount(0);
  await filter.fill("");
  await filter.press("Escape");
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

  const date = currentWorkspaceWeek();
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
  const weekly = page.getByRole("button", {
    name: `This week for ${taskTitle}`,
    exact: true,
  });
  const archive = page.getByRole("button", {
    name: new RegExp(`archive.*${taskTitle}`, "i"),
  });
  for (const control of [weekly, archive]) {
    const box = await control.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(44);
    expect(box?.height).toBeGreaterThanOrEqual(44);
  }
  await weekly.click();
  await expect
    .poll(
      async () =>
        (await week(request, date)).items.filter((item) => item.id === task.id)
          .length,
    )
    .toBe(1);
  await expect(weekly).toHaveAttribute("aria-pressed", "true");
  await expect(weekly).toBeEnabled();
  const before = await week(request, date);
  await archive.click();
  await expect(disclosure(taskTitle)).toHaveCount(0);
  await expect(disclosure(groupName)).toBeVisible();
  await expect(disclosure(parentName)).toBeVisible();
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

  await hide.click();
  await archive.click();
  await expect(disclosure(taskTitle)).toHaveCount(0);
  await expect(disclosure(groupName)).toHaveCount(0);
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
  await page.getByRole("button", { name: "Collapse all", exact: true }).click();
  await page.getByRole("button", { name: "Expand all", exact: true }).click();
  await expect(disclosure(taskTitle)).toBeVisible();
  await expect(disclosure(loose.title)).toBeVisible();
  await page.getByRole("button", { name: "Collapse all", exact: true }).click();
  await expect(disclosure(parentName)).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(
    page.getByRole("button", { name: "Expand all", exact: true }),
  ).toBeVisible();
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
  const date = currentWorkspaceWeek();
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
    request.post("/api/weekly-shortlist?week=current", {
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

test("toggles weekly tasks beyond the first 25 and preserves ordered API writes", async ({
  page,
  request,
}) => {
  test.setTimeout(60_000);
  const sql = postgres(process.env.TEST_DATABASE_URL!);
  let tasks: { id: string; title: string }[];
  try {
    const prefix = `Long week ${crypto.randomUUID().slice(0, 8)}`;
    tasks = await sql<{ id: string; title: string }[]>`
      INSERT INTO quests (id, request_id, title, status, created_at, updated_at)
      SELECT gen_random_uuid(), gen_random_uuid(), ${prefix} || ' ' || n, 'ready', now(), now()
      FROM generate_series(1, 28) AS n
      RETURNING id, title
    `;
  } finally {
    await sql.end();
  }
  const date = currentWorkspaceWeek();
  const endpoint = "/api/weekly-shortlist?week=current";
  const initial = await week(request, date);
  const original = initial.items.map(({ kind, id }) => ({ kind, id }));
  const seeded = await request.put(endpoint, {
    data: {
      weekStart: date,
      expectedVersion: initial.version,
      items: [
        ...original,
        ...tasks.slice(0, 25).map(({ id }) => ({ kind: "task", id })),
      ],
    },
  });
  expect(seeded.status(), await seeded.text()).toBe(200);

  try {
    const [inline, detail, ordered] = tasks.slice(25);
    await page.goto("/tasks");
    await page.getByRole("button", { name: "Expand all", exact: true }).click();
    const weekly = page.getByRole("button", {
      name: `This week for ${inline.title}`,
      exact: true,
    });
    await expect(weekly).toHaveAttribute("aria-pressed", "false");
    await weekly.click();
    await expect(weekly).toHaveAttribute("aria-pressed", "true");

    const beforeConcurrentEdit = await week(request, date);
    const concurrentEdit = await request.post(endpoint, {
      data: {
        action: "add",
        weekStart: date,
        expectedVersion: beforeConcurrentEdit.version,
        item: { kind: "task", id: ordered.id },
      },
    });
    expect(concurrentEdit.status(), await concurrentEdit.text()).toBe(200);
    await weekly.click();
    await expect(
      page.getByText(
        "This week changed. Review the saved list before retrying.",
      ),
    ).toBeVisible();
    await expect(weekly).toHaveAttribute("aria-pressed", "true");
    await weekly.click();
    await expect(weekly).toHaveAttribute("aria-pressed", "false");
    expect(
      (await week(request, date)).items.some(({ id }) => id === inline.id),
    ).toBe(false);
    await weekly.click();
    await expect(weekly).toHaveAttribute("aria-pressed", "true");

    await page.goto(`/tasks/${detail.id}`);
    await page
      .getByRole("button", { name: "Add this week", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Added this week", exact: true }),
    ).toBeDisabled();

    const expected = [...tasks.slice(0, 26), ordered, detail].map(
      ({ id }) => id,
    );
    const latest = await week(request, date);
    const saved = await request.put(endpoint, {
      data: {
        weekStart: date,
        expectedVersion: latest.version,
        items: [...original, ...expected.map((id) => ({ kind: "task", id }))],
      },
    });
    expect(saved.status(), await saved.text()).toBe(200);
    const fixtureIds = new Set(tasks.map(({ id }) => id));
    await expect
      .poll(async () =>
        (await week(request, date)).items
          .filter(({ id }) => fixtureIds.has(id))
          .map(({ id }) => id),
      )
      .toEqual(expected);

    const otherDate = "2080-01-01";
    const other = await week(request, otherDate);
    const legacy = await request.put(
      `/api/weekly-shortlist?date=${otherDate}`,
      {
        data: { expectedVersion: other.version, questIds: expected },
      },
    );
    expect(legacy.status(), await legacy.text()).toBe(200);
    expect(
      (await legacy.json()).week.quests.map(({ id }: { id: string }) => id),
    ).toEqual(expected);
  } finally {
    const latest = await week(request, date);
    const restore = await request.put(endpoint, {
      data: {
        weekStart: date,
        expectedVersion: latest.version,
        items: original,
      },
    });
    expect(restore.status(), await restore.text()).toBe(200);
  }
});
