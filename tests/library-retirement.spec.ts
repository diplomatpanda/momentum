import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { isLocalTestTarget } from "./local-test-target";

test("legacy Library mutations cannot reintroduce retired fields", async ({
  baseURL,
  page,
  request,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Use a disposable local workspace.");
  const token = randomUUID();
  const legacy = {
    context: `retired-context-${token}`,
    userComment: `retired-comment-${token}`,
    originalUserComment: `retired-original-${token}`,
    reviewStage: `retired-stage-${token}`,
    reviewPriority: 7,
  };
  const before = await request.get("/api/sync/bootstrap", {
    params: { limit: 1 },
  });
  expect(before.ok()).toBeTruthy();
  const { changesCursor } = await before.json();
  const capture = {
    requestId: randomUUID(),
    text: `Saved capture ${token}`,
    tags: ["retirement fixture"],
  };
  const created = await request.post("/api/library", {
    data: { ...capture, ...legacy },
  });
  expect(created.status()).toBe(201);
  const { item } = await created.json();
  try {
    for (const key of Object.keys(legacy)) expect(item).not.toHaveProperty(key);

    const replay = await request.post("/api/library", {
      data: {
        ...capture,
        context: "An older client submitted a changed context",
      },
    });
    expect(replay.status()).toBe(200);
    expect((await replay.json()).item.id).toBe(item.id);

    const updated = await request.patch(`/api/library/${item.id}`, {
      data: { version: item.version, title: "Updated Library note", ...legacy },
    });
    expect(updated.ok()).toBeTruthy();
    const saved = (await updated.json()).item;
    for (const key of Object.keys(legacy))
      expect(saved).not.toHaveProperty(key);
    expect(saved).toMatchObject({
      body: capture.text,
      title: "Updated Library note",
    });

    const changes = await request.get("/api/sync/changes", {
      params: { cursor: changesCursor, limit: 500 },
    });
    expect(changes.ok()).toBeTruthy();
    const record = (await changes.json()).records.find(
      (entry: { kind: string; id: string }) =>
        entry.kind === "library" && entry.id === item.id,
    );
    expect(record?.data).toMatchObject({ body: capture.text });
    for (const key of Object.keys(legacy))
      expect(record.data).not.toHaveProperty(key);

    const hidden = await request.get("/api/library", {
      params: { q: legacy.context },
    });
    expect(hidden.ok()).toBeTruthy();
    expect((await hidden.json()).items).toEqual([]);

    await page.goto(`/library/${item.id}`);
    await expect(
      page.getByRole("heading", { name: "Updated Library note" }),
    ).toBeVisible();
    await expect(page.locator("#note-body")).toContainText(capture.text);
    await expect(page.getByText(legacy.context)).toHaveCount(0);
    await page.getByRole("button", { name: "Edit title", exact: true }).click();
    await page
      .getByRole("textbox", { name: "Title", exact: true })
      .fill("Edited without context");
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Edited without context" }),
    ).toBeVisible();
  } finally {
    await request.delete(`/api/library/${item.id}`);
  }
});
