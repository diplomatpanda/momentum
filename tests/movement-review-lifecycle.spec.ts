import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

test("Review commands replay, fence stale decisions, and preserve canonical outputs", async ({
  baseURL,
  request,
}, testInfo) => {
  test.skip(
    !isLocalTestTarget(baseURL) || !process.env.MOMENTUM_REVIEW_SOURCE_FIXTURE,
    "Use the disposable integration workspace.",
  );
  test.skip(testInfo.project.name !== "desktop", "Exercise storage once.");

  const sourceIdempotencyKey = randomUUID();
  const title = `Review decision fixture ${sourceIdempotencyKey}`;
  const canonical = await request.post("/api/library", {
    data: { requestId: sourceIdempotencyKey, text: title },
  });
  expect(canonical.status()).toBe(201);
  const { item: original } = await canonical.json();
  expect(original.kind).toBe("Note");

  const libraryIds = [original.id];
  let questId: string | undefined;
  try {
    const send = await request.post(`/api/library/${original.id}/review`, {
      data: { requestId: randomUUID() },
    });
    expect(send.ok()).toBe(true);
    const { reviewId } = await send.json();
    const detailPath = `/api/movement/review/${reviewId}`;
    const commandPath = detailPath + "/actions";

    async function item() {
      const response = await request.get(detailPath);
      expect(response.ok()).toBe(true);
      return (await response.json()).item;
    }

    const first = await item();
    libraryIds.push(first.contentItemId);
    expect(first.contentItemId).not.toBe(original.id);
    expect(first.state).toBe("pending");
    const keep = {
      requestId: randomUUID(),
      itemId: reviewId,
      itemVersion: first.version,
      action: "keep",
    };
    const defer = { ...keep, requestId: randomUUID(), action: "defer" };
    const decisions = await Promise.all([
      request.post(commandPath, { data: keep }),
      request.post(commandPath, { data: defer }),
    ]);
    const success = decisions.findIndex((response) => response.ok());
    expect(success).toBeGreaterThanOrEqual(0);
    expect(decisions[1 - success].status()).toBe(409);
    const repeat = await request.post(commandPath, {
      data: [keep, defer][success],
    });
    expect(await repeat.json()).toEqual(await decisions[success].json());

    async function roundTripThroughLibrary(expectedState: "kept" | "deferred") {
      const before = await item();
      if (before.state !== expectedState) {
        const decision = await request.post(commandPath, {
          data: {
            requestId: randomUUID(),
            itemId: reviewId,
            itemVersion: before.version,
            action: expectedState === "kept" ? "keep" : "defer",
          },
        });
        expect(decision.ok()).toBe(true);
      }
      const decided = await item();
      expect(decided.state).toBe(expectedState);
      const libraryPath = `/api/library/${decided.contentItemId}`;
      const archivedResponse = await request.patch(libraryPath, {
        data: { version: decided.itemVersion, status: "archived" },
      });
      expect(archivedResponse.ok()).toBe(true);
      const archived = await item();
      expect(archived).toMatchObject({
        state: "deleted",
        itemStatus: "archived",
        archivedFromState: expectedState,
      });
      const staleRestore = await request.patch(libraryPath, {
        data: { version: decided.itemVersion, status: "active" },
      });
      expect(staleRestore.status()).toBe(409);
      const restoredResponse = await request.patch(libraryPath, {
        data: { version: archived.itemVersion, status: "active" },
      });
      expect(restoredResponse.ok()).toBe(true);
      expect(await item()).toMatchObject({
        state: expectedState,
        itemStatus: "active",
        archivedFromState: null,
      });
    }

    await roundTripThroughLibrary("deferred");
    await roundTripThroughLibrary("kept");

    const replayedReviewed = await item();
    const taskTitle = `Task made from ${title}`;
    const convert = {
      requestId: randomUUID(),
      itemId: reviewId,
      itemVersion: replayedReviewed.version,
      action: "convert",
      targetKind: "quest",
      title: taskTitle,
    };
    const created = await request.post(commandPath, { data: convert });
    expect(created.ok()).toBe(true);
    const receipt = await created.json();
    questId = receipt.target.id;
    const replay = await request.post(commandPath, { data: convert });
    expect(await replay.json()).toEqual(receipt);

    const archive = await request.post(commandPath, {
      data: {
        requestId: randomUUID(),
        itemId: reviewId,
        itemVersion: (await item()).version,
        action: "delete",
      },
    });
    expect(archive.ok()).toBe(true);
    const archived = await item();
    expect(archived.state).toBe("deleted");

    const restore = await request.post(commandPath, {
      data: {
        requestId: randomUUID(),
        itemId: reviewId,
        itemVersion: archived.version,
        action: "restore",
      },
    });
    expect(restore.ok()).toBe(true);
    expect((await item()).state).toBe("kept");

    const source = await request.get(`/api/library/${original.id}`);
    expect((await source.json()).item).toMatchObject({
      body: title,
      kind: "Note",
      status: "active",
    });
    const results = await request.get(
      "/api/search?" + new URLSearchParams({ q: taskTitle, type: "quest" }),
    );
    const quests = (await results.json()).quests.filter(
      (result: { title: string }) => result.title === taskTitle,
    );
    expect(quests).toHaveLength(1);
  } finally {
    // Leave no eligible sources or open quests for later Hideout browser tests.
    for (const id of libraryIds) {
      const path = `/api/library/${id}`;
      const current = await request.get(path);
      if (!current.ok()) continue;
      const { item: saved } = await current.json();
      if (saved.status === "archived") continue;
      const archived = await request.patch(path, {
        data: { version: saved.version, status: "archived" },
      });
      expect(archived.ok()).toBe(true);
    }
    if (questId) {
      const path = `/api/quests/${questId}`;
      const current = await request.get(path);
      const { quest } = await current.json();
      const finished = await request.patch(path, {
        data: { version: quest.version, status: "done", blockedReason: null },
      });
      expect(finished.ok()).toBe(true);
    }
  }
});
