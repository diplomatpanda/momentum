import { expect, test } from "@playwright/test";

test.describe("persistent Library API", () => {
  test.beforeEach(async ({ baseURL }) => {
    test.skip(
      !["127.0.0.1", "localhost", "[::1]"].includes(new URL(baseURL!).hostname),
      "Run write tests on a disposable local database.",
    );
  });

  test("persists exact captures, de-duplicates retries, searches, and archives", async ({
    request,
  }) => {
    const requestId = crypto.randomUUID();
    const body = {
      text: "  https://Example.com/a%2Fb  ",
      context: "  preserve this context  ",
      requestId,
    };
    const first = await request.post("/api/library", { data: body });
    expect(first.status()).toBe(201);
    const firstItem = (await first.json()).item;
    expect(firstItem.body).toBe(body.text);
    expect(firstItem.userComment).toBe(body.context);
    expect(firstItem.originalUrl).toBe("https://Example.com/a%2Fb");

    const retry = await request.post("/api/library", { data: body });
    expect((await retry.json()).item.id).toBe(firstItem.id);
    const searched = await request.get("/api/library?q=Example.com");
    expect(
      (await searched.json()).items.map((item: { id: string }) => item.id),
    ).toContain(firstItem.id);

    const archived = await request.delete(`/api/library/${firstItem.id}`);
    expect((await archived.json()).item.status).toBe("archived");
    const active = await request.get("/api/library");
    expect(
      (await active.json()).items.map((item: { id: string }) => item.id),
    ).not.toContain(firstItem.id);
  });

  test("accepts intentional duplicates and safely retries a single submission", async ({
    request,
  }) => {
    const text = "Concurrent capture " + crypto.randomUUID();
    const requestId = crypto.randomUUID();
    const send = (key: string) =>
      request.post("/api/library", { data: { text, requestId: key } });
    const simultaneous = await Promise.all([send(requestId), send(requestId)]);
    expect(simultaneous.map((r) => r.status()).sort()).toEqual([200, 201]);
    const [first, second] = await Promise.all(
      simultaneous.map((r) => r.json()),
    );
    expect(first.item.id).toBe(second.item.id);
    const replayEdit = await request.post("/api/library", {
      data: { requestId, text: text + " edited" },
    });
    expect(replayEdit.status()).toBe(409);
    const intentional = await (await send(crypto.randomUUID())).json();
    expect(intentional.item.id).not.toBe(first.item.id);
    const undo1 = await (
      await request.delete("/api/library/" + first.item.id)
    ).json();
    const undo2 = await (
      await request.delete("/api/library/" + first.item.id)
    ).json();
    expect(undo1.item.version).toBe(2);
    expect(undo2.item.archivedAt).toBe(undo1.item.archivedAt);
    const found = await (
      await request.get("/api/library", { params: { q: text } })
    ).json();
    expect(found.items.map((item: { id: string }) => item.id)).toEqual([
      intentional.item.id,
    ]);
    await request.delete("/api/library/" + intentional.item.id);
  });

  test("edits notes with optimistic versions and preserves the original replay", async ({
    request,
  }) => {
    const requestId = crypto.randomUUID();
    const original = {
      text: "A note that can be refined",
      context: "The first context",
      requestId,
    };
    const created = await request.post("/api/library", { data: original });
    const item = (await created.json()).item;
    const updated = await request.patch(`/api/library/${item.id}`, {
      data: {
        version: item.version,
        title: "Refined note",
        body: "The refined note body",
        context: "The refined context",
      },
    });
    expect(updated.status()).toBe(200);
    const edited = (await updated.json()).item;
    expect(edited.version).toBe(2);
    expect(edited.title).toBe("Refined note");
    expect(edited.body).toBe("The refined note body");
    expect(edited.userComment).toBe("The refined context");
    expect(edited.originalBody).toBe(original.text);
    expect(edited.originalUserComment).toBe(original.context);

    const replay = await request.post("/api/library", { data: original });
    expect(replay.status()).toBe(200);
    expect((await replay.json()).item.id).toBe(item.id);
    const stale = await request.patch(`/api/library/${item.id}`, {
      data: {
        version: item.version,
        title: "Stale edit",
        context: null,
      },
    });
    expect(stale.status()).toBe(409);
    expect((await stale.json()).item.version).toBe(2);
  });

  test("replays an original capture whose first context was empty", async ({
    request,
  }) => {
    const original = {
      text: "A note with no initial context " + crypto.randomUUID(),
      requestId: crypto.randomUUID(),
    };
    const created = await request.post("/api/library", { data: original });
    const item = (await created.json()).item;
    const edited = await request.patch(`/api/library/${item.id}`, {
      data: {
        version: item.version,
        title: "Context added later",
        context: "Later context",
      },
    });
    expect(edited.status()).toBe(200);
    const replay = await request.post("/api/library", { data: original });
    expect(replay.status()).toBe(200);
    expect((await replay.json()).item.id).toBe(item.id);
  });

  test("keeps links immutable while archiving and restoring by version", async ({
    request,
  }) => {
    const capture = {
      text: "https://example.com/immutable?x=1",
      context: "Link context",
      requestId: crypto.randomUUID(),
    };
    const created = await request.post("/api/library", { data: capture });
    const item = (await created.json()).item;
    const rejectedLinkEdit = await request.patch(`/api/library/${item.id}`, {
      data: {
        version: item.version,
        title: "Renamed link",
        body: "https://example.com/should-not-replace",
        context: null,
      },
    });
    expect(rejectedLinkEdit.status()).toBe(400);
    const edited = await request.patch(`/api/library/${item.id}`, {
      data: {
        version: item.version,
        title: "Renamed link",
        context: null,
      },
    });
    expect(edited.status()).toBe(200);
    const link = (await edited.json()).item;
    expect(link.body).toBe(capture.text);
    expect(link.originalUrl).toBe(capture.text);

    const archivedResponse = await request.patch(`/api/library/${item.id}`, {
      data: { version: link.version, status: "archived" },
    });
    expect(archivedResponse.status()).toBe(200);
    const archived = (await archivedResponse.json()).item;
    expect(archived.status).toBe("archived");
    expect((await request.get(`/api/library/${item.id}`)).status()).toBe(200);
    const activeItems = await (await request.get("/api/library")).json();
    expect(
      activeItems.items.some((entry: { id: string }) => entry.id === item.id),
    ).toBe(false);
    const archivedItems = await (
      await request.get("/api/library", { params: { status: "archived" } })
    ).json();
    expect(
      archivedItems.items.some((entry: { id: string }) => entry.id === item.id),
    ).toBe(true);

    const restoredResponse = await request.patch(`/api/library/${item.id}`, {
      data: { version: archived.version, status: "active" },
    });
    expect(restoredResponse.status()).toBe(200);
    const restored = (await restoredResponse.json()).item;
    expect(restored.status).toBe("active");
    const idempotent = await request.patch(`/api/library/${item.id}`, {
      data: { version: restored.version, status: "active" },
    });
    expect(idempotent.status()).toBe(200);
    expect((await idempotent.json()).item.version).toBe(restored.version);
  });

  test("rejects malformed input and cross-origin browser writes", async ({
    request,
  }) => {
    const body = { text: "Validate input", requestId: crypto.randomUUID() };
    const invalid = await request.post("/api/library", {
      data: { ...body, context: 42 },
    });
    expect(invalid.status()).toBe(400);
    const malformed = await request.post("/api/library", {
      headers: { "Content-Type": "application/json" },
      data: "{",
    });
    expect(malformed.status()).toBe(400);
    const headers = { Origin: "https://different.example" };
    expect(
      (await request.post("/api/library", { data: body, headers })).status(),
    ).toBe(403);
    expect(
      (
        await request.delete("/api/library/" + body.requestId, { headers })
      ).status(),
    ).toBe(403);
    expect((await request.get("/api/library/not-a-uuid")).status()).toBe(404);
  });

  test("reports readiness only after the expected migration is available", async ({
    request,
  }) => {
    const response = await request.get("/ready");
    expect(response.status()).toBe(200);
    expect((await response.json()).status).toBe("ok");
  });
});
