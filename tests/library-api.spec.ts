import { isLocalTestTarget } from "./local-test-target";
import { expect, test } from "@playwright/test";

test.describe("persistent Library API", () => {
  test.beforeEach(async ({ baseURL }) => {
    test.skip(
      !isLocalTestTarget(baseURL),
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

  test("literal search stays within a single saved field", async ({
    request,
  }) => {
    const prefix = crypto.randomUUID();
    const capture = await request.post("/api/library", {
      data: { requestId: crypto.randomUUID(), text: `Only ${prefix}-body` },
    });
    expect(capture.status()).toBe(201);
    const { item } = await capture.json();
    try {
      const updated = await request.patch(`/api/library/${item.id}`, {
        data: {
          title: `${prefix}-title`,
          body: `body%_${prefix}`,
          context: `alpha\u001fbeta-${prefix}`,
          version: item.version,
        },
      });
      expect(updated.status()).toBe(200);
      const found = async (q: string) => {
        const response = await request.get("/api/search", {
          params: { q, type: "note" },
        });
        expect(response.ok()).toBeTruthy();
        return (await response.json()).library.some(
          (row: { id: string }) => row.id === item.id,
        );
      };
      expect(await found(`body%_${prefix}`)).toBe(true);
      expect(await found(`alpha\u001fbeta-${prefix}`)).toBe(true);
      expect(await found(`${prefix}-titlebody`)).toBe(false);
      expect(await found(`${prefix}-title\u001fbody`)).toBe(false);
    } finally {
      await request.delete(`/api/library/${item.id}`);
    }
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

  test("normalizes tags, rejects stale mutations, and indexes each label separately", async ({
    request,
  }) => {
    const title = "Tagged sample " + crypto.randomUUID();
    const created = await request.post("/api/library", {
      data: { text: title, requestId: crypto.randomUUID() },
    });
    expect(created.status()).toBe(201);
    const item = (await created.json()).item;
    expect(item.tags).toEqual([]);
    const itemPath = "/api/library/" + item.id;
    try {
      const form = { version: item.version, title, context: null };
      const invalid = await request.patch(itemPath, {
        data: { ...form, tags: ["bad\u0001tag"] },
      });
      expect(invalid.status()).toBe(400);
      const edited = await request.patch(itemPath, {
        data: { ...form, tags: ["  Cozy   RPG ", "Research", "cozy rpg"] },
      });
      expect(edited.ok()).toBeTruthy();
      const editedItem = (await edited.json()).item;
      expect(editedItem.tags).toEqual(["cozy rpg", "research"]);
      const legacyEdit = await request.patch(itemPath, {
        data: {
          ...form,
          version: editedItem.version,
          title: title + " updated",
        },
      });
      expect((await legacyEdit.json()).item.tags).toEqual([
        "cozy rpg",
        "research",
      ]);
      const stale = await request.patch(itemPath, {
        data: { ...form, tags: ["stale"] },
      });
      expect(stale.status()).toBe(409);
      const tagOnly = await request.get("/api/search", {
        params: { tag: "Cozy RPG", type: "note" },
      });
      expect(tagOnly.ok()).toBeTruthy();
      const tagResult = (await tagOnly.json()).library;
      expect(
        tagResult.some((row: { id: string }) => row.id === item.id),
      ).toBeTruthy();
      const matchedTagText = (
        await (
          await request.get("/api/search", { params: { q: "COZY RPG" } })
        ).json()
      ).library;
      expect(
        matchedTagText.some((row: { id: string }) => row.id === item.id),
      ).toBeTruthy();
      const wrongTag = await (
        await request.get("/api/search", {
          params: { q: "home lab", tag: "cozy" },
        })
      ).json();
      expect(wrongTag.library).toEqual([]);
      expect(wrongTag.projects).toEqual([]);
      expect(wrongTag.quests).toEqual([]);
      const filtered = (
        await (
          await request.get("/api/search", {
            params: { tag: "cozy rpg", type: "link" },
          })
        ).json()
      ).library;
      expect(
        filtered.some((row: { id: string }) => row.id === item.id),
      ).toBeFalsy();
    } finally {
      await request.delete(itemPath);
    }
  });

  test("ranks literal title and URL matches ahead of newer body matches and caps results", async ({
    request,
  }) => {
    const query = "hub_%20_" + crypto.randomUUID();
    const ids: string[] = [];
    async function add(text: string) {
      const created = await request.post("/api/library", {
        data: { text, requestId: crypto.randomUUID() },
      });
      expect(created.status()).toBe(201);
      const { item } = await created.json();
      ids.push(item.id);
      return item.id as string;
    }
    try {
      const exact = await add(query);
      const partial = await add("Before " + query + " after");
      for (let index = 0; index < 10; index++)
        await add("Extra heading " + index + "\n" + query);
      await add(query.replaceAll("_", "Z").replace("%20", " anywhere 20"));
      const response = await request.get("/api/search", {
        params: { q: query, type: "note" },
      });
      expect(response.ok()).toBeTruthy();
      const groups = await response.json();
      expect(groups.library).toHaveLength(10);
      expect(
        groups.library.slice(0, 2).map((row: { id: string }) => row.id),
      ).toEqual([exact, partial]);
      expect(groups.limited).toBe(true);

      const url = "https://Example.test/" + query;
      const exactLink = await add("  " + url + "  ");
      await add("Link mentioned in a note\n" + url);
      const match = (
        await (await request.get("/api/search", { params: { q: url } })).json()
      ).library;
      expect(match[0].id).toBe(exactLink);
      expect(match[0].source).toBe(url);
    } finally {
      await Promise.all(ids.map((id) => request.delete("/api/library/" + id)));
    }
  });
});
