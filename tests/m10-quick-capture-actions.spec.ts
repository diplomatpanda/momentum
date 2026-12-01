import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page, type Route } from "@playwright/test";

const actions = ["Scratch"] as const;
type Action = (typeof actions)[number];

const saveScratchButtonName = /^Save(?: \(Ctrl\/Cmd\+Enter\))?$/;

const endpoints: Record<Action, string> = {
  Scratch: "/api/library",
};

const receipts: Record<Action, string> = {
  Scratch: "Open Scratch",
};

function responseFor(action: Action, requestId: string) {
  const id = `${action.toLowerCase()}-${requestId}`;
  return {
    item: {
      id,
      body: "Ship the compact capture\nKeep it small",
      title: "Ship the compact capture",
      userComment: "Context from the capture",
      kind: "Note",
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
    const action = path === "/api/library" ? "Scratch" : undefined;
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
  await expect(dialog.getByLabel("Text or URL")).toBeFocused();
  await expect(dialog.getByLabel("Context (optional)")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: saveScratchButtonName }),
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

  const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
  const save = dialog.getByRole("button", { name: "Save", exact: true });
  expect((await cancel.boundingBox())!.x).toBeLessThan(
    (await save.boundingBox())!.x,
  );
  await dialog.getByLabel("Text or URL").fill("Check action order");
  await cancel.focus();
  await page.keyboard.press("Tab");
  await expect(save).toBeFocused();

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

test("repeat capture resets the entry and refocuses it after each save", async ({
  page,
}) => {
  const writes: Array<{ action: Action; payload: Record<string, unknown> }> =
    [];
  await mockCaptureWrites(page, writes);
  const dialog = await openQuickCapture(page);
  await expect(dialog.getByText("Saves to Scratch")).toBeVisible();
  const multiple = dialog.getByRole("checkbox", { name: "Create multiple" });
  const input = dialog.getByLabel("Text or URL");
  await multiple.check();
  for (let index = 0; index < 2; index += 1) {
    await input.fill("Repeat this Scratch item");
    await dialog.getByRole("button", { name: saveScratchButtonName }).click();
    await expect(input).toHaveValue("");
    await expect(input).toBeFocused();
    await expect(multiple).toBeChecked();
    await expect(
      dialog.getByRole("link", { name: "Open Scratch" }),
    ).toBeVisible();
  }
  expect(writes).toHaveLength(2);
  expect(writes[0].payload.requestId).not.toBe(writes[1].payload.requestId);
});

test("repeat capture keeps two durable offline entries and syncs each once", async ({
  page,
  context,
}) => {
  const writes: Array<{ action: Action; payload: Record<string, unknown> }> =
    [];
  await mockCaptureWrites(page, writes);
  const dialog = await openQuickCapture(page);
  await dialog.getByRole("checkbox", { name: "Create multiple" }).check();
  const disconnected = (route: Route) => route.abort("internetdisconnected");
  await page.route("**/api/library", disconnected);
  await context.setOffline(true);
  try {
    for (const text of ["First offline capture", "Second offline capture"]) {
      await dialog.getByLabel("Text or URL").fill(text);
      await dialog.getByRole("button", { name: saveScratchButtonName }).click();
      await expect(dialog.getByLabel("Text or URL")).toHaveValue("");
      await expect(dialog.getByText(/Queued offline/)).toBeVisible();
    }
    await expect(dialog.getByText("Queued captures (2)")).toBeVisible();
    expect(writes).toHaveLength(0);
  } finally {
    await page.unroute("**/api/library", disconnected);
    await context.setOffline(false);
  }
  await expect.poll(() => writes.length).toBe(2);
  expect(new Set(writes.map(({ payload }) => payload.requestId)).size).toBe(2);
  await expect(dialog.getByText("Queued captures (2)")).toHaveCount(0);
  await expect(
    dialog.getByRole("link", { name: "Open Scratch" }),
  ).toBeVisible();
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
    await dialog.getByLabel("Text or URL").fill(body);
    await dialog
      .getByLabel("Context (optional)")
      .fill("Context from the capture");
    const request = page.waitForRequest(
      (candidate) =>
        candidate.method() === "POST" &&
        new URL(candidate.url()).pathname === endpoints[action],
    );
    await dialog.getByRole("button", { name: saveScratchButtonName }).click();
    const captured = await request;
    const payload = captured.postDataJSON() as Record<string, unknown>;
    expect(payload.requestId).toMatch(/^[0-9a-f-]{36}$/i);

    expect(payload.text).toBe(body);
    expect(payload.context).toBe("Context from the capture");
    expect(payload.kind).toBe("Scratch");
    await expect(dialog).toBeHidden();
    await expect(
      page.getByRole("link", { name: receipts[action] }),
    ).toBeVisible();
    expect(
      writes.filter((write) => write.payload.requestId === payload.requestId),
    ).toEqual([{ action, payload }]);
  }
});
