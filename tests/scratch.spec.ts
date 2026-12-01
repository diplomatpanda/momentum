import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

test("lists Scratch captures and existing tagged items using their Library records", async ({
  page,
  request,
  baseURL,
}) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Use a disposable local database.",
  );

  const suffix = crypto.randomUUID().slice(0, 8);
  const noteText = `Existing note ${suffix}`;
  const noteInput = { text: noteText, requestId: crypto.randomUUID() };
  const noteResponse = await request.post("/api/library", { data: noteInput });
  expect(noteResponse.status()).toBe(201);
  const { item: note } = await noteResponse.json();
  const wrongDestination = await request.post("/api/library", {
    data: { ...noteInput, kind: "Scratch" },
  });
  expect(wrongDestination.status()).toBe(409);

  await page.goto("/scratch");
  const scratch = page.getByRole("region", { name: "Scratch items" });
  const existing = scratch.getByRole("link", { name: noteText, exact: true });
  await expect(existing).toHaveCount(0);
  const tagged = await request.patch(`/api/library/${note.id}`, {
    data: {
      version: note.version,
      title: noteText,
      context: null,
      tags: ["Scratch"],
    },
  });
  expect(tagged.ok()).toBe(true);
  await page.reload();
  await expect(existing).toHaveAttribute("href", `/library/${note.id}`);

  await expect(
    scratch.getByRole("searchbox", { name: "Search Scratch" }),
  ).toHaveCount(0);
  await expect(scratch.getByLabel("Order")).toHaveCount(0);

  const captureTitle = `Scratch thought ${suffix}`;
  const captureText = `${captureTitle}\nKeep the exact second line.`;
  const context = "A little context for later.";
  await page.getByRole("button", { name: "Capture", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Quick capture" });
  await expect(dialog.getByRole("group", { name: "Type" })).toHaveCount(0);
  for (const type of ["Scratch", "Task", "Note", "Review", "Quest", "Project"])
    await expect(
      dialog.getByRole("button", { name: type, exact: true }),
    ).toHaveCount(0);
  await dialog.getByLabel("Text or URL").fill(captureText);
  await dialog.getByLabel("Context (optional)").fill(context);
  const pending = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === "POST" &&
      new URL(candidate.url()).pathname === "/api/library",
  );
  await dialog.getByRole("button", { name: /^Save$/ }).click();
  const saved = await pending;
  expect(saved.status()).toBe(201);
  const { item } = await saved.json();
  expect(item).toMatchObject({
    kind: "Note",
    tags: ["scratch"],
    body: captureText,
  });
  const retry = await request.post("/api/library", {
    data: saved.request().postDataJSON(),
  });
  expect(retry.status()).toBe(200);
  expect((await retry.json()).item.id).toBe(item.id);

  const receipt = page.getByRole("link", { name: "Open Scratch", exact: true });
  await expect(receipt).toHaveAttribute("href", `/scratch#scratch-${item.id}`);
  const entry = scratch.getByRole("listitem").filter({ hasText: captureTitle });
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText(context);
  await expect(entry.getByRole("link")).toHaveAttribute(
    "href",
    `/library/${item.id}`,
  );
  const ordered = await scratch.getByRole("listitem").allTextContents();
  expect(ordered.findIndex((line) => line.includes(captureTitle))).toBeLessThan(
    ordered.findIndex((line) => line.includes(noteText)),
  );

  if (process.env.MOMENTUM_CAPTURE_SCREENSHOTS === "1")
    await page.screenshot({ path: test.info().outputPath("scratch.png") });
  await page.setViewportSize({ width: 320, height: 720 });
  const buttons = await entry.getByRole("button").evaluateAll((controls) =>
    controls.map((control) => {
      const { x, y, width, height } = control.getBoundingClientRect();
      return { x, y, width, height };
    }),
  );
  expect(buttons).toHaveLength(4);
  for (const button of buttons) {
    expect(button.y).toBe(buttons[0].y);
    expect(button.width).toBeGreaterThanOrEqual(44);
    expect(button.height).toBeGreaterThanOrEqual(44);
    expect(button.x + button.width).toBeLessThanOrEqual(320);
  }
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  const audit = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(audit.violations.map(({ id }) => id)).toEqual([]);

  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(entry).toHaveCount(0);
  const archive = await request.get(`/api/library/${item.id}`);
  expect((await archive.json()).item.status).toBe("archived");
  await page.reload();
  await expect(entry).toHaveCount(0);
  await expect(existing).toBeVisible();
});

test("converts Scratch items into linked Tasks, Notes, and Review entries", async ({
  page,
  request,
  baseURL,
}) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Use a disposable local database.",
  );
  const suffix = crypto.randomUUID();
  const fixtures = await Promise.all(
    [
      ["Task", `Scratch follow-up ${suffix}\nThe task source is retained.`],
      ["Note", `https://example.com/scratch-${suffix}`],
      ["Review", `Scratch to review ${suffix}`],
    ].map(async ([target, text]) => {
      const saved = await request.post("/api/library", {
        data: {
          requestId: crypto.randomUUID(),
          kind: "Scratch",
          text,
          context: "Context from Scratch",
          tags: ["fixture"],
        },
      });
      expect(saved.status()).toBe(201);
      return { target, item: (await saved.json()).item };
    }),
  );
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/scratch");
  const receipt = page.getByRole("status");
  for (const { target, item } of fixtures) {
    const row = page.locator(`#scratch-${item.id}`);
    await expect(row.getByRole("checkbox")).toHaveCount(0);
    await expect(row.getByRole("button")).toHaveText([
      "Task",
      "Note",
      "Review",
      "Archive",
    ]);
    const button = row.getByRole("button", { name: target, exact: true });
    const conversion = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/library/${item.id}/scratch`,
    );
    await button.press("Enter");
    const response = await conversion;
    expect(response.status()).toBe(200);
    const { id } = await response.json();
    await expect(row).toHaveCount(0);
    await expect(page).toHaveURL("/scratch");
    const lower = target.toLowerCase();
    const link = receipt.getByRole("link", { name: `Open ${lower}` });
    await expect(link).toBeFocused();
    const { item: source } = await (
      await request.get(`/api/library/${item.id}`)
    ).json();
    expect(source).toMatchObject({
      id: item.id,
      originalUrl: item.originalUrl,
      tags: ["fixture"],
      body: item.body,
      userComment: "Context from Scratch",
    });
    if (target === "Task") {
      await expect(link).toHaveAttribute("href", `/tasks/${id}`);
      const { task } = await (await request.get(`/api/tasks/${id}`)).json();
      expect(source.status).toBe("archived");
      expect(task).toMatchObject({
        title: item.title,
        sourceItemId: item.id,
        notes: `${item.body}\n\nContext from Scratch`,
      });
    } else if (target === "Review") {
      await expect(link).toHaveAttribute("href", `/movement/review?item=${id}`);
      const { item: review } = await (
        await request.get(`/api/movement/review/${id}`)
      ).json();
      expect(review).toMatchObject({
        contentItemId: item.id,
        state: "pending",
      });
    } else {
      await expect(link).toHaveAttribute("href", `/library/${item.id}`);
      expect(id).toBe(item.id);
      expect(source.kind).toBe("Note");
    }
    const replay = await request.post(`/api/library/${item.id}/scratch`, {
      data: { target: lower, version: item.version },
    });
    expect(replay.status()).toBe(409);
  }
  await page.reload();
  for (const { item } of fixtures)
    await expect(page.locator(`#scratch-${item.id}`)).toHaveCount(0);
});

test("undo restores a converted capture and only removes a task created by that conversion", async ({
  page,
  request,
  baseURL,
}) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Use a disposable local database.",
  );
  for (const mode of ["new", "reused", "legacy"] as const) {
    const title = "Scratch Undo " + crypto.randomUUID();
    const capture = await request.post("/api/library", {
      data: { requestId: crypto.randomUUID(), kind: "Scratch", text: title },
    });
    expect(capture.status()).toBe(201);
    const { item } = await capture.json();
    const earlier =
      mode !== "new"
        ? await request.post(`/api/library/${item.id}/quest`, {
            data: { title: "Keep this title", passage: title },
          })
        : null;
    if (earlier) expect(earlier.status()).toBe(201);
    const originalTask = earlier ? (await earlier.json()).quest : null;

    await page.goto("/scratch");
    const row = page.locator(`#scratch-${item.id}`);
    const converted = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/library/${item.id}/scratch`,
    );
    await row.getByRole("button", { name: "Task", exact: true }).click();
    const result = await converted;
    expect(result.status()).toBe(200);
    const { id } = await result.json();
    if (originalTask) expect(id).toBe(originalTask.id);
    await expect(row).toHaveCount(0);
    if (mode === "legacy") {
      // Older receipts recorded both new and reused targets, and left the source active.
      const sql = postgres(process.env.TEST_DATABASE_URL!);
      try {
        await sql`UPDATE content_items SET status='active', archived_at=NULL WHERE id=${item.id}`;
        const [receipt] =
          await sql`SELECT target_id, task_created FROM scratch_conversions WHERE source_item_id=${item.id}`;
        expect(receipt).toMatchObject({ target_id: id, task_created: false });
      } finally {
        await sql.end();
      }
    }
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(row.getByRole("link", { name: title })).toBeVisible();
    const { item: restored } = await (
      await request.get(`/api/library/${item.id}`)
    ).json();
    expect(restored.status).toBe("active");
    expect(restored.tags).toContain("scratch");
    const taskResponse = await request.get(`/api/tasks/${id}`);
    if (originalTask) {
      expect(taskResponse.status()).toBe(200);
      expect((await taskResponse.json()).task).toMatchObject({
        title: originalTask.title,
        notes: originalTask.notes,
      });
    } else expect(taskResponse.status()).toBe(404);
  }
});

test("deletes a current Scratch capture and restores it from Archived", async ({
  page,
  request,
  baseURL,
}) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Use a disposable local database.",
  );
  const title = `Scratch to delete ${crypto.randomUUID().slice(0, 8)}`;
  const capture = await request.post("/api/library", {
    data: {
      kind: "Scratch",
      requestId: crypto.randomUUID(),
      text: title,
      context: "Keep this context on restore.",
    },
  });
  expect(capture.status()).toBe(201);
  const { item } = await capture.json();
  const path = `/api/library/${item.id}`;
  await page.goto("/scratch");
  const row = page.locator(`#scratch-${item.id}`);
  const remove = row.getByRole("button", { name: "Archive", exact: true });
  const changed = await request.patch(path, {
    data: {
      version: item.version,
      title,
      context: "Updated context survives.",
    },
  });
  expect(changed.ok()).toBe(true);
  await remove.click();
  await expect(row.getByRole("alert")).toContainText("changed");
  await expect(row).toBeVisible();

  await page.reload();
  await remove.focus();
  await page.keyboard.press("Enter");
  await expect(row).toHaveCount(0);
  const archived = page.getByRole("link", { name: "Open archived item" });
  await expect(archived).toBeFocused();
  await expect(
    page.getByRole("button", { name: "Undo", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL("/scratch");
  const saved = (await (await request.get(path)).json()).item;
  expect(saved).toMatchObject({
    id: item.id,
    status: "archived",
    tags: ["scratch"],
    userComment: "Updated context survives.",
  });
  await archived.click();
  await page.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(
    page.getByText("Restored to Library.", { exact: true }),
  ).toBeVisible();
  await page.goto("/scratch");
  await expect(row).toContainText("Updated context survives.");
});

test("keeps an older submitted draft from creating a duplicate Scratch item", async ({
  page,
  baseURL,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a local browser fixture.");
  const legacyId = crypto.randomUUID();
  await page.addInitScript((requestId) => {
    const key = "momentum:quick-capture-draft:v1";
    localStorage.setItem(key, requestId);
    localStorage.setItem(
      `${key}:${requestId}`,
      JSON.stringify({
        requestId,
        text: "An older submitted task",
        context: "Older draft context",
        selectedType: "task",
        submissionType: "task",
      }),
    );
  }, legacyId);
  const submitted: {
    kind: string;
    requestId: string;
    text: string;
    context: string;
  }[] = [];
  await page.route("**/api/library", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const draft = route.request().postDataJSON();
    submitted.push(draft);
    await route.fulfill({
      status: 201,
      json: {
        item: {
          id: crypto.randomUUID(),
          kind: "Note",
          tags: ["scratch"],
          body: draft.text,
          title: draft.text,
          userComment: draft.context,
          version: 1,
        },
      },
    });
  });
  await page.goto("/?capture=1");
  const dialog = page.getByRole("dialog", { name: "Quick capture" });
  await expect(dialog.getByLabel("Text or URL")).toHaveValue(
    "An older submitted task",
  );
  await expect(dialog.getByLabel("Context (optional)")).toHaveValue(
    "Older draft context",
  );
  const save = dialog.getByRole("button", { name: /^Save$/ });
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText(
    "This draft was already submitted.",
  );
  expect(submitted).toHaveLength(0);
  await dialog.getByLabel("Text or URL").fill("A new Scratch entry");
  await save.click();
  await expect(
    page.getByRole("link", { name: "Open Scratch", exact: true }),
  ).toBeVisible();
  expect(submitted).toHaveLength(1);
  expect(submitted[0]).toMatchObject({
    kind: "Scratch",
    text: "A new Scratch entry",
    context: "Older draft context",
  });
  expect(submitted[0].requestId).not.toBe(legacyId);
});
