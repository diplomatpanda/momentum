import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page, type Route } from "@playwright/test";

const actions = [
  "Task",
  "Note",
  "Review",
  "Project",
  "Quest",
  "Scratch",
] as const;
type Action = (typeof actions)[number];

const endpoints: Record<Action, string> = {
  Task: "/api/tasks",
  Note: "/api/library",
  Review: "/api/library",
  Project: "/api/projects",
  Quest: "/api/quest-groups",
  Scratch: "/api/library",
};

const receipts: Record<Action, string> = {
  Task: "Open task",
  Note: "Open saved item",
  Review: "Open review item",
  Project: "Open project",
  Quest: "Open quest",
  Scratch: "Open Scratch",
};

function responseFor(action: Action, requestId: string) {
  const id = `${action.toLowerCase()}-${requestId}`;
  if (action === "Task")
    return {
      task: {
        id,
        title: "Ship the compact capture",
        notes: "Keep it small",
        version: 1,
      },
    };
  if (action === "Project")
    return {
      project: {
        id,
        name: "Ship the compact capture",
        description: "Keep it small",
      },
    };
  if (action === "Quest") return { quest: { id } };
  return {
    item: {
      id,
      body: "Ship the compact capture\nKeep it small",
      title: "Ship the compact capture",
      userComment: "Context from the capture",
      kind: action === "Scratch" ? "Note" : action,
      version: 1,
    },
  };
}

async function mockCaptureWrites(
  page: Page,
  writes: Array<{ action: Action; payload: Record<string, unknown> }>,
) {
  await page.route("**/api/**", async (route: Route) => {
    const requestUrl = new URL(route.request().url());
    if (
      route.request().method() === "GET" &&
      requestUrl.pathname === "/api/projects" &&
      requestUrl.searchParams.get("view") === "choices"
    ) {
      await route.fulfill({ status: 200, json: { projects: [] } });
      return;
    }
    if (route.request().method() !== "POST") return route.continue();
    const path = requestUrl.pathname;
    const payload = route.request().postDataJSON() as Record<string, unknown>;
    const action =
      path === "/api/library"
        ? payload.kind === "Review"
          ? "Review"
          : payload.kind === "Scratch"
            ? "Scratch"
            : "Note"
        : actions.find((candidate) => endpoints[candidate] === path);
    if (!action) return route.continue();
    writes.push({ action, payload });
    await route.fulfill({
      status: 201,
      json: responseFor(action, String(payload.requestId)),
    });
  });
}

async function openQuickCapture(page: Page) {
  await page.goto("/");
  await page
    .getByRole("button", { name: "Capture", exact: true })
    .first()
    .click();
  return page.getByRole("dialog", { name: "Quick capture" });
}

test("Quick Capture is compact, explicit, and accessible at phone widths", async ({
  page,
}) => {
  const dialog = await openQuickCapture(page);
  const initialSize = await dialog.boundingBox();
  expect(initialSize?.height).toBe(560);
  expect(initialSize?.width).toBe(
    Math.min(500, page.viewportSize()!.width - 16),
  );
  await expect(
    dialog.getByRole("radio", { name: "Scratch", exact: true }),
  ).toBeChecked();
  await expect(
    dialog.getByRole("radio", { name: "Task", exact: true }),
  ).toBeVisible();
  await expect(dialog.getByLabel("Text or URL")).toBeFocused();
  await expect(dialog.getByLabel("Context (optional)")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Save", exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Details", exact: true }),
  ).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: "New task", exact: true }),
  ).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeVisible();

  await dialog.getByRole("radio", { name: "Task", exact: true }).check();
  await expect(
    dialog.getByRole("radio", { name: "Task", exact: true }),
  ).toBeChecked();
  await expect(dialog.getByLabel("Title")).toBeVisible();
  await expect(dialog.getByLabel("Notes (optional)")).toBeVisible();
  await expect(dialog.getByLabel("Project (optional)")).toBeVisible();
  await expect(
    dialog.getByRole("checkbox", { name: "Add to This Week" }),
  ).not.toBeChecked();
  expect(await dialog.boundingBox()).toEqual(initialSize);
  await expect(dialog.getByLabel("Text or URL")).toHaveCount(0);

  await dialog.getByRole("radio", { name: "Project", exact: true }).check();
  await expect(dialog.getByLabel("Name")).toBeVisible();
  await expect(
    dialog.getByRole("checkbox", { name: "Add to This Week" }),
  ).toHaveCount(0);
  await expect(dialog.getByLabel("Description (optional)")).toBeVisible();
  await expect(dialog.getByLabel("Title")).toHaveCount(0);

  await dialog.getByRole("radio", { name: "Review", exact: true }).check();
  await expect(dialog.getByLabel("Text or URL")).toBeVisible();
  await expect(dialog.getByLabel("Context (optional)")).toBeVisible();

  for (const width of [320, 393, 768]) {
    await page.setViewportSize({ width, height: 480 });
    expect((await dialog.boundingBox())?.height).toBe(464);
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth + 1,
      ),
    ).toBe(true);
    await expect(
      dialog.getByRole("button", { name: "Cancel", exact: true }),
    ).toBeVisible();
  }

  const scan = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(scan.violations.map(({ id }) => id)).toEqual([]);
  if (process.env.MOMENTUM_CAPTURE_SCREENSHOTS === "1") {
    const phone = test.info().project.name === "phone";
    await page.setViewportSize({
      width: phone ? 320 : 1366,
      height: phone ? 568 : 900,
    });
    await dialog.getByLabel("Text or URL").fill("Plan the next release");
    await dialog
      .getByLabel("Context (optional)")
      .fill("Check the draft on desktop and phone.");
    await page.screenshot({
      path: test.info().outputPath("quick-capture.png"),
    });
  }
});

test("Cancel and Escape preserve an unfinished Quick Capture draft", async ({
  page,
}) => {
  let dialog = await openQuickCapture(page);
  await dialog.getByLabel("Text or URL").fill("Keep this draft");
  await dialog.getByLabel("Context (optional)").fill("Keep this context");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();

  dialog = await openQuickCapture(page);
  await expect(dialog.getByLabel("Text or URL")).toHaveValue("Keep this draft");
  await expect(dialog.getByLabel("Context (optional)")).toHaveValue(
    "Keep this context",
  );
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  dialog = await openQuickCapture(page);
  await expect(dialog.getByLabel("Text or URL")).toHaveValue("Keep this draft");
  await expect(dialog.getByLabel("Context (optional)")).toHaveValue(
    "Keep this context",
  );
});

test("each Quick Capture action freezes its type and payload", async ({
  page,
}) => {
  const writes: Array<{ action: Action; payload: Record<string, unknown> }> =
    [];
  await mockCaptureWrites(page, writes);

  for (const action of actions) {
    const dialog = await openQuickCapture(page);
    const title = "Ship the compact capture";
    const body = `${title}\nKeep it small`;
    await dialog.getByRole("radio", { name: action, exact: true }).check();
    if (action === "Task" || action === "Quest") {
      await dialog.getByLabel("Title").fill(title);
      await dialog.getByLabel("Notes (optional)").fill("Keep it small");
    } else if (action === "Project") {
      await dialog.getByLabel("Name").fill(title);
      await dialog.getByLabel("Description (optional)").fill("Keep it small");
    } else {
      await dialog.getByLabel("Text or URL").fill(body);
      await dialog
        .getByLabel("Context (optional)")
        .fill("Context from the capture");
    }
    const request = page.waitForRequest(
      (candidate) =>
        candidate.method() === "POST" &&
        new URL(candidate.url()).pathname === endpoints[action],
    );
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    const captured = await request;
    const payload = captured.postDataJSON() as Record<string, unknown>;
    expect(payload.requestId).toMatch(/^[0-9a-f-]{36}$/i);

    if (action === "Task") {
      expect(payload.title).toBe(title);
      expect(payload.notes).toContain("Keep it small");
      expect(payload.addToThisWeek).toBeUndefined();
    } else if (action === "Project") {
      expect(payload.name).toBe(title);
      expect(payload.description).toContain("Keep it small");
    } else if (action === "Quest") {
      expect(payload.title).toBe(title);
      expect(payload.notes).toContain("Keep it small");
    } else {
      expect(payload.text).toBe(body);
      expect(payload.context).toBe("Context from the capture");
      if (action === "Review") expect(payload.kind).toBe("Review");
      if (action === "Scratch") expect(payload.kind).toBe("Scratch");
    }
    await expect(dialog).toBeHidden();
    await expect(
      page.getByRole("link", { name: receipts[action] }),
    ).toBeVisible();
    expect(
      writes.filter((write) => write.payload.requestId === payload.requestId),
    ).toEqual([{ action, payload }]);
  }
});

test("task and quest captures can link an optional project", async ({
  page,
}) => {
  const writes: Array<{ action: Action; payload: Record<string, unknown> }> =
    [];
  await mockCaptureWrites(page, writes);
  await page.route("**/api/projects**", async (route) => {
    if (new URL(route.request().url()).searchParams.get("view") !== "choices") {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 200,
      json: { projects: [{ id: "project-1", name: "North star" }] },
    });
  });

  for (const action of ["Task", "Quest"] as const) {
    const dialog = await openQuickCapture(page);
    await dialog.getByRole("radio", { name: action, exact: true }).check();
    await dialog.getByLabel("Title").fill(`Linked ${action.toLowerCase()}`);
    await dialog.getByLabel("Project (optional)").selectOption("project-1");
    if (action === "Task") {
      await dialog.getByRole("checkbox", { name: "Add to This Week" }).check();
    }
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect
      .poll(() => writes.some(({ action: kind }) => kind === action))
      .toBe(true);
    const write = writes.find(({ action: kind }) => kind === action);
    expect(write?.payload.projectId).toBe("project-1");
    expect(write?.payload.addToThisWeek).toBe(
      action === "Task" ? true : undefined,
    );
  }
});

test("legacy task and review capture preferences select their type", async ({
  page,
}) => {
  await page.goto("/?capture=task");
  await expect(
    page
      .getByRole("dialog", { name: "Quick capture" })
      .getByRole("radio", { name: "Task", exact: true }),
  ).toBeChecked();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.goto("/?capture=review");
  await expect(
    page
      .getByRole("dialog", { name: "Quick capture" })
      .getByRole("radio", { name: "Review", exact: true }),
  ).toBeChecked();
});

test("a full week preserves the task and accepts saving it without weekly membership", async ({
  page,
}) => {
  const writes: Array<Record<string, unknown>> = [];
  await page.route("**/api/tasks", async (route) => {
    const payload = route.request().postDataJSON() as Record<string, unknown>;
    writes.push(payload);
    return payload.addToThisWeek
      ? route.fulfill({ status: 400, json: { error: "This Week is full." } })
      : route.fulfill({
          status: 201,
          json: responseFor("Task", String(payload.requestId)),
        });
  });
  const dialog = await openQuickCapture(page);
  await dialog.getByRole("radio", { name: "Task", exact: true }).check();
  await dialog.getByLabel("Title").fill("Plan the next release");
  const weekly = dialog.getByRole("checkbox", { name: "Add to This Week" });
  await weekly.check();
  const save = dialog.getByRole("button", { name: "Save", exact: true });
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText("This Week is full.");
  await expect(dialog.getByLabel("Title")).toHaveValue("Plan the next release");
  await expect(weekly).toBeChecked();
  await weekly.uncheck();
  await save.click();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByRole("link", { name: "Open task", exact: true }),
  ).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[1].addToThisWeek).toBeUndefined();
  expect(writes[1].requestId).not.toBe(writes[0].requestId);
});

test("linked capture recovery preserves the project and assigns a new request ID", async ({
  page,
}) => {
  const requests: Array<Record<string, unknown>> = [];
  let projectChoicesReads = 0;
  await page.route("**/api/projects**", async (route) => {
    if (new URL(route.request().url()).searchParams.get("view") !== "choices") {
      await route.continue();
      return;
    }
    projectChoicesReads += 1;
    await route.fulfill({
      status: 200,
      json: {
        projects:
          projectChoicesReads === 1
            ? [
                {
                  id: "archived-project",
                  name: "Archived project",
                  state: "active",
                },
              ]
            : [],
      },
    });
  });
  await page.route("**/api/quest-groups", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const payload = route.request().postDataJSON() as Record<string, unknown>;
    requests.push(payload);
    if (requests.length === 1) {
      await route.fulfill({
        status: 409,
        json: { error: "The selected project is unavailable." },
      });
      return;
    }
    await route.fulfill({
      status: 201,
      json: { quest: { id: "quest-recovered" } },
    });
  });

  const dialog = await openQuickCapture(page);
  await dialog.getByRole("radio", { name: "Quest", exact: true }).check();
  await dialog.getByLabel("Title").fill("Recover this linked quest");
  await dialog
    .getByLabel("Project (optional)")
    .selectOption("archived-project");
  await dialog.getByLabel("Title").evaluate((element) => {
    const input = element as HTMLInputElement;
    input.setSelectionRange(2, 8);
    input.dispatchEvent(new Event("select", { bubbles: true }));
  });
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "The selected project is unavailable.",
  );

  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.reload();
  const recovered = await openQuickCapture(page);
  await expect(
    recovered.getByRole("radio", { name: "Quest", exact: true }),
  ).toBeChecked();
  await expect(recovered.getByLabel("Title")).toHaveValue(
    "Recover this linked quest",
  );
  await expect(recovered.getByLabel("Project (optional)")).toHaveValue(
    "archived-project",
  );
  await expect
    .poll(() =>
      recovered.getByLabel("Title").evaluate((element) => {
        const input = element as HTMLInputElement;
        return [input.selectionStart, input.selectionEnd];
      }),
    )
    .toEqual([2, 8]);

  await recovered.getByLabel("Project (optional)").selectOption("");
  await recovered.getByRole("button", { name: "Save", exact: true }).click();
  await expect(recovered).toBeHidden();
  await expect(page.getByRole("link", { name: "Open quest" })).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(requests[1].requestId).not.toBe(requests[0].requestId);
  expect(requests[0].projectId).toBe("archived-project");
  expect(requests[1].projectId).toBeUndefined();
});
