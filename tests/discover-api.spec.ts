import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

test("Discover decisions replay safely and Make task keeps the canonical source", async ({
  baseURL,
  request,
}) => {
  test.skip(
    !baseURL || new URL(baseURL).hostname !== "127.0.0.1",
    "Use a disposable local store.",
  );
  const { item } = await (
    await request.post("/api/library", {
      data: {
        text: "M5 Discover " + crypto.randomUUID(),
        requestId: crypto.randomUUID(),
      },
    })
  ).json();
  const act = (action: string) =>
    request.post("/api/library/discover", {
      data: { itemId: item.id, action },
    });
  try {
    expect((await act("skipped")).status()).toBe(200);
    expect((await act("skipped")).status()).toBe(200);
    expect((await act("kept")).status()).toBe(200);
    const created = await act("quest");
    expect(created.status()).toBe(201);
    const { quest } = await created.json();
    expect(quest.sourceItemId).toBe(item.id);
    expect(quest.notes).toBe("");
    const replay = await act("quest");
    expect(replay.status()).toBe(200);
    expect((await replay.json()).quest.id).toBe(quest.id);
  } finally {
    expect((await request.delete(`/api/library/${item.id}`)).status()).toBe(
      200,
    );
  }
});

test("Discover archive rejects a stale item version", async ({ request }) => {
  const created = await request.post("/api/library", {
    data: {
      text: "Discover stale archive " + crypto.randomUUID(),
      requestId: crypto.randomUUID(),
    },
  });
  expect(created.status()).toBe(201);
  const { item } = await created.json();
  try {
    const edited = await request.patch(`/api/library/${item.id}`, {
      data: {
        version: item.version,
        title: item.title + " edited",
        context: null,
      },
    });
    expect(edited.status()).toBe(200);
    const stale = await request.post("/api/library/discover", {
      data: { itemId: item.id, version: item.version, action: "archive" },
    });
    expect(stale.status()).toBe(409);
  } finally {
    await request.delete(`/api/library/${item.id}`);
  }
});

test("Discover skip undo is version-safe and single-use", async ({
  request,
}) => {
  const created = await request.post("/api/library", {
    data: {
      text: "Discover undo " + crypto.randomUUID(),
      requestId: crypto.randomUUID(),
    },
  });
  expect(created.status()).toBe(201);
  const { item } = await created.json();
  try {
    const skipped = await request.post("/api/library/discover", {
      data: { itemId: item.id, version: item.version, action: "skipped" },
    });
    expect(skipped.status()).toBe(200);
    const undone = await request.post("/api/library/discover", {
      data: {
        itemId: item.id,
        version: item.version,
        action: "undo-skipped",
      },
    });
    expect(undone.status()).toBe(200);
    const replay = await request.post("/api/library/discover", {
      data: {
        itemId: item.id,
        version: item.version,
        action: "undo-skipped",
      },
    });
    expect(replay.status()).toBe(409);
  } finally {
    await request.delete(`/api/library/${item.id}`);
  }
});

test("Discover draft cancels without writes and saves the source task and decision together", async ({
  baseURL,
  page,
  request,
}) => {
  const url = process.env.TEST_DATABASE_URL;
  test.skip(
    !isLocalTestTarget(baseURL) || !url || url !== process.env.DATABASE_URL,
    "Use an isolated local database.",
  );
  const sql = postgres(url!, { max: 1 });
  const itemId = crypto.randomUUID();
  const projectId = crypto.randomUUID();
  try {
    await sql`INSERT INTO content_items (id,request_id,kind,title,body,status,created_at,updated_at,captured_at)
      VALUES (${itemId},${crypto.randomUUID()},'Link','Discover fixture','https://example.test/source','active',now(),now(),now())`;
    await sql`INSERT INTO projects (id,request_id,name,state,archived_from_state,created_at,updated_at)
      VALUES (${projectId},${crypto.randomUUID()},'Archived fixture','archived','idea',now(),now())`;
    await page.route("**/api/library/discover", async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      await route.fulfill({
        json: {
          item: {
            id: itemId,
            version: 1,
            kind: "Link",
            title: "Discover fixture",
            body: "https://example.test/source",
            reason: "recent",
          },
        },
      });
    });
    await page.goto("/library?view=discover");
    await page.getByText("More actions", { exact: true }).click();
    const open = page.getByRole("button", {
      name: "Create task",
      exact: true,
    });
    await open.click();
    const dialog = page.getByRole("dialog", { name: "Make task" });
    await expect(dialog.getByLabel("Title")).toHaveValue("Discover fixture");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
    const endpoint = `/api/library/${itemId}/quest`;
    const body = { title: "Discover fixture", fromDiscover: true, version: 1 };
    const denied = await request.post(endpoint, {
      data: { ...body, projectId },
    });
    expect(denied.status()).toBe(409);
    expect(
      await sql`SELECT 1 FROM quests WHERE source_item_id=${itemId}`,
    ).toHaveLength(0);
    expect(
      await sql`SELECT 1 FROM library_discover_decisions WHERE item_id=${itemId}`,
    ).toHaveLength(0);
    await open.click();
    await dialog.getByRole("button", { name: "Create task" }).click();
    await expect(page).toHaveURL(/\/tasks\/[0-9a-f-]+$/);
    const [saved] =
      await sql`SELECT id FROM quests WHERE source_item_id=${itemId}`;
    const replay = await request.post(endpoint, { data: body });
    expect(replay.status()).toBe(200);
    expect((await replay.json()).quest.id).toBe(saved.id);
    expect(
      await sql`SELECT decision FROM library_discover_decisions WHERE item_id=${itemId}`,
    ).toEqual([{ decision: "kept" }]);
  } finally {
    await sql`DELETE FROM quests WHERE source_item_id=${itemId}`;
    await sql`DELETE FROM content_items WHERE id=${itemId}`;
    await sql`DELETE FROM projects WHERE id=${projectId}`;
    await sql.end();
  }
});
