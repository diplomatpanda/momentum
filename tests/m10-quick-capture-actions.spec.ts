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
    if (route.request().method() !== "POST") return route.continue();
    const path = new URL(route.request().url()).pathname;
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
  await expect(dialog.getByLabel("What did you find?")).toBeFocused();
  await expect(dialog.getByLabel("Context (optional)")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Details", exact: true }),
  ).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: "Save", exact: true }),
  ).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: "New task", exact: true }),
  ).toHaveCount(0);
  for (const action of actions)
    await expect(
      dialog.getByRole("button", { name: action, exact: true }),
    ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeVisible();

  for (const width of [320, 393, 768]) {
    await page.setViewportSize({ width, height: 480 });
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
    await dialog.getByLabel("What did you find?").fill("Plan the next release");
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
  await dialog.getByLabel("What did you find?").fill("Keep this draft");
  await dialog.getByLabel("Context (optional)").fill("Keep this context");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();

  dialog = await openQuickCapture(page);
  await expect(dialog.getByLabel("What did you find?")).toHaveValue(
    "Keep this draft",
  );
  await expect(dialog.getByLabel("Context (optional)")).toHaveValue(
    "Keep this context",
  );
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  dialog = await openQuickCapture(page);
  await expect(dialog.getByLabel("What did you find?")).toHaveValue(
    "Keep this draft",
  );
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
    await dialog.getByLabel("What did you find?").fill(body);
    await dialog
      .getByLabel("Context (optional)")
      .fill("Context from the capture");
    const request = page.waitForRequest(
      (candidate) =>
        candidate.method() === "POST" &&
        new URL(candidate.url()).pathname === endpoints[action],
    );
    await dialog.getByRole("button", { name: action, exact: true }).click();
    const captured = await request;
    const payload = captured.postDataJSON() as Record<string, unknown>;
    expect(payload.requestId).toMatch(/^[0-9a-f-]{36}$/i);

    if (action === "Task") {
      expect(payload.title).toBe(title);
      expect(payload.notes).toContain("Keep it small");
      expect(payload.notes).toContain("Context from the capture");
    } else if (action === "Project") {
      expect(payload.name).toBe(title);
      expect(payload.description).toContain("Keep it small");
      expect(payload.description).toContain("Context from the capture");
    } else if (action === "Quest") {
      expect(payload.title).toBe(title);
      expect(payload.notes).toContain("Keep it small");
      expect(payload.notes).toContain("Context from the capture");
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
