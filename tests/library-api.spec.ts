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
