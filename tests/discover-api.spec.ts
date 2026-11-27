import { expect, test } from "@playwright/test";

test("Discover decisions replay safely and Make quest keeps the canonical source", async ({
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
