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
  const questIds: string[] = [];
  const projectIds: string[] = [];
  let capturedReviewTitle: string | undefined;
  try {
    const send = await request.post(`/api/library/${original.id}/review`, {
      data: { requestId: randomUUID() },
    });
    expect(send.ok()).toBe(true);
    const { reviewId } = await send.json();
    const repeatSend = await request.post(
      `/api/library/${original.id}/review`,
      {
        data: { requestId: randomUUID() },
      },
    );
    expect(repeatSend.ok()).toBe(true);
    expect((await repeatSend.json()).reviewId).toBe(reviewId);
    const detailPath = `/api/movement/review/${reviewId}`;
    const commandPath = detailPath + "/actions";

    async function item() {
      const response = await request.get(detailPath);
      expect(response.ok()).toBe(true);
      return (await response.json()).item;
    }

    const first = await item();
    expect(first.contentItemId).toBe(original.id);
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
      const pending = await request.get("/api/movement/review", {
        params: { state: "pending", item: reviewId },
      });
      expect(pending.ok()).toBe(true);
      expect((await pending.json()).items).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ id: reviewId })]),
      );
      const libraryPath = `/api/library/${decided.contentItemId}`;
      const archivedResponse = await request.patch(libraryPath, {
        data: { version: decided.itemVersion, status: "archived" },
      });
      expect(archivedResponse.ok()).toBe(true);
      const archived = await item();
      expect(archived).toMatchObject({
        state: expectedState,
        itemStatus: "archived",
        archivedFromState: null,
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
    questIds.push(receipt.target.id);
    const replay = await request.post(commandPath, { data: convert });
    expect(await replay.json()).toEqual(receipt);

    const projectTitle = `Project made from ${title}`;
    const projectConvert = {
      requestId: randomUUID(),
      itemId: reviewId,
      itemVersion: (await item()).version,
      action: "convert",
      targetKind: "project",
      title: projectTitle,
    };
    const projectCreated = await request.post(commandPath, {
      data: projectConvert,
    });
    expect(projectCreated.ok()).toBe(true);
    const projectReceipt = await projectCreated.json();
    expect(projectReceipt.target.kind).toBe("project");
    projectIds.push(projectReceipt.target.id);
    const projectReplay = await request.post(commandPath, {
      data: projectConvert,
    });
    expect(await projectReplay.json()).toEqual(projectReceipt);

    capturedReviewTitle = `Captured Review ${randomUUID()}`;
    const capturedResponse = await request.post("/api/library", {
      data: {
        requestId: randomUUID(),
        text: capturedReviewTitle,
        kind: "Review",
      },
    });
    expect(capturedResponse.status()).toBe(201);
    const captured = (await capturedResponse.json()).item;
    libraryIds.push(captured.id);
    const capturedReviewResponse = await request.get(
      "/api/movement/review?item=" + encodeURIComponent(captured.id),
    );
    expect(capturedReviewResponse.ok()).toBe(true);
    const capturedReview = (await capturedReviewResponse.json()).items[0];
    expect(capturedReview.canonicalSourceItemId).toBeNull();
    const capturedDetailPath = `/api/movement/review/${capturedReview.id}`;
    const capturedCommandPath = capturedDetailPath + "/actions";
    const missingSourceConvert = {
      requestId: randomUUID(),
      itemId: capturedReview.id,
      itemVersion: capturedReview.version,
      action: "convert",
      targetKind: "quest",
      title: `Task made from ${capturedReviewTitle}`,
    };
    const missingSourceCreated = await request.post(capturedCommandPath, {
      data: missingSourceConvert,
    });
    expect(missingSourceCreated.ok()).toBe(true);
    const missingSourceReceipt = await missingSourceCreated.json();
    expect(missingSourceReceipt.target.kind).toBe("quest");
    questIds.push(missingSourceReceipt.target.id);
    const missingSourceReplay = await request.post(capturedCommandPath, {
      data: missingSourceConvert,
    });
    expect(await missingSourceReplay.json()).toEqual(missingSourceReceipt);
    expect(missingSourceReceipt.state).toBe("deleted");
    const captureNotes = await request.get(
      "/api/library/cards?" +
        new URLSearchParams({
          q: capturedReviewTitle,
          kind: "note",
          status: "all",
        }),
    );
    expect(captureNotes.ok()).toBe(true);
    expect((await captureNotes.json()).items).toEqual([]);

    const archivedCapture = (
      await (await request.get(capturedDetailPath)).json()
    ).item;
    const restoredCapture = await request.post(capturedCommandPath, {
      data: {
        requestId: randomUUID(),
        itemId: capturedReview.id,
        itemVersion: archivedCapture.version,
        action: "restore",
      },
    });
    expect(restoredCapture.ok()).toBe(true);
    const currentCapture = (
      await (await request.get(capturedDetailPath)).json()
    ).item;
    const convertedAgain = await request.post(capturedCommandPath, {
      data: {
        ...missingSourceConvert,
        requestId: randomUUID(),
        itemVersion: currentCapture.version,
      },
    });
    expect(convertedAgain.ok()).toBe(true);
    expect(await convertedAgain.json()).toMatchObject({
      state: "deleted",
      target: missingSourceReceipt.target,
    });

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
      "/api/search?" + new URLSearchParams({ q: taskTitle, type: "task" }),
    );
    const tasks = (await results.json()).tasks.filter(
      (result: { title: string }) => result.title === taskTitle,
    );
    expect(tasks).toHaveLength(1);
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
    for (const questId of questIds) {
      const path = `/api/quests/${questId}`;
      const current = await request.get(path);
      if (!current.ok()) continue;
      const { quest } = await current.json();
      if (quest.status === "done") continue;
      const finished = await request.patch(path, {
        data: { version: quest.version, status: "done", blockedReason: null },
      });
      expect(finished.ok()).toBe(true);
    }
    for (const projectId of projectIds) {
      const path = `/api/projects/${projectId}`;
      const current = await request.get(path);
      if (!current.ok()) continue;
      const { project } = await current.json();
      if (project.state === "archived") continue;
      const archived = await request.patch(path, {
        data: { version: project.version, state: "archived" },
      });
      expect(archived.ok()).toBe(true);
    }
    if (capturedReviewTitle) {
      const notes = await request.get(
        "/api/search?" +
          new URLSearchParams({ q: capturedReviewTitle, type: "note" }),
      );
      if (notes.ok()) {
        const { library: noteResults } = await notes.json();
        for (const note of noteResults) {
          if (note.status !== "active") continue;
          const path = `/api/library/${note.id}`;
          const current = await request.get(path);
          expect(current.ok()).toBe(true);
          const { item: saved } = await current.json();
          const archived = await request.patch(path, {
            data: { version: saved.version, status: "archived" },
          });
          expect(archived.ok()).toBe(true);
        }
      }
    }
  }
});

test("task, project, and archive consume the original Scratch review without a new note", async ({
  baseURL,
  request,
}) => {
  test.skip(
    !isLocalTestTarget(baseURL) || !process.env.MOMENTUM_REVIEW_SOURCE_FIXTURE,
    "Use the disposable integration workspace.",
  );
  for (const action of ["task", "project", "archive", "note"] as const) {
    const title = `Scratch review ${action} ${randomUUID()}`;
    const capture = await request.post("/api/library", {
      data: { requestId: randomUUID(), text: title, kind: "Scratch" },
    });
    expect(capture.status()).toBe(201);
    const { item } = await capture.json();
    const send = await request.post(`/api/library/${item.id}/scratch`, {
      data: { version: item.version, target: "review" },
    });
    expect(send.ok()).toBe(true);
    const { id: reviewId } = await send.json();
    const detail = `/api/movement/review/${reviewId}`;
    const review = (await (await request.get(detail)).json()).item;
    const command = {
      requestId: randomUUID(),
      itemId: reviewId,
      itemVersion: review.version,
      contentVersion: review.itemVersion,
      action: action === "archive" ? "delete" : "convert",
      ...(action === "archive" ? {} : { targetKind: action }),
    };
    const result = await request.post(`${detail}/actions`, { data: command });
    expect(result.ok(), await result.text()).toBe(true);
    const receipt = await result.json();
    expect(receipt.state).toBe(action === "note" ? "kept" : "deleted");
    const replay = await request.post(`${detail}/actions`, { data: command });
    expect(await replay.json()).toEqual(receipt);
    const fresh = (await (await request.get(detail)).json()).item;
    expect(fresh.state).toBe(receipt.state);
    const cardSearch = await request.get(
      "/api/library/cards?" +
        new URLSearchParams({
          q: title,
          kind: "note",
        }),
    );
    expect(cardSearch.ok()).toBe(true);
    const notes = (await cardSearch.json()).items;
    if (action === "note") {
      expect(notes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: receipt.target.id }),
        ]),
      );
    } else {
      expect(notes).toEqual([]);
      expect(fresh.itemStatus).toBe("archived");
    }
    if (action === "task") {
      const target = (
        await (await request.get(`/api/tasks/${receipt.target.id}`)).json()
      ).task;
      expect(target).toMatchObject({ title, notes: title });
    } else if (action === "project") {
      const target = (
        await (await request.get(`/api/projects/${receipt.target.id}`)).json()
      ).project;
      expect(target).toMatchObject({ name: title, description: title });
    }
  }
});
