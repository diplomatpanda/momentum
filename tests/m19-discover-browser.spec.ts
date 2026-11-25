import { AxeBuilder } from "@axe-core/playwright";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { isLocalTestTarget } from "./local-test-target";

type LibraryItem = {
  id: string;
  title: string;
  version: number;
  status?: "active" | "archived";
};
type Project = {
  id: string;
  version: number;
  state?: string;
};
type Quest = { id: string; version: number };

async function capture(request: APIRequestContext, title: string) {
  const response = await request.post("/api/library", {
    data: {
      text: `${title} ${crypto.randomUUID()}`,
      requestId: crypto.randomUUID(),
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).item as LibraryItem;
}

async function createActiveProject(
  request: APIRequestContext,
): Promise<Project> {
  const created = await request.post("/api/projects", {
    data: {
      name: `M19 Discover ${crypto.randomUUID()}`,
      requestId: crypto.randomUUID(),
    },
  });
  expect(created.status()).toBe(201);
  const project = (await created.json()).project as Project;
  const active = await request.patch(`/api/projects/${project.id}`, {
    data: { version: project.version, state: "active" },
  });
  expect(active.status()).toBe(200);
  return (await active.json()).project as Project;
}

async function touchSource(
  request: APIRequestContext,
  item: LibraryItem,
  tags: string[] = [],
) {
  const response = await request.patch(`/api/library/${item.id}`, {
    data: {
      version: item.version,
      title: item.title,
      context: null,
      tags,
    },
  });
  expect(response.status()).toBe(200);
  return (await response.json()).item as LibraryItem;
}

type DecisionPayload = {
  signalId: string;
  evidenceFingerprint: string;
  sourceItemId: string;
  sourceItemVersion: number;
  requestId: string;
  decision: "kept" | "snoozed" | "dismissed";
};

async function captureDecisionPayload(page: Page): Promise<DecisionPayload> {
  let payload: DecisionPayload | null = null;
  await page.route("**/api/hideout/relevance", async (route) => {
    payload = route.request().postDataJSON() as DecisionPayload;
    await route.abort();
  });
  await page.goto("/");
  const card = page.getByRole("region", { name: "A saved source may help" });
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect.poll(() => payload).not.toBeNull();
  await page.unroute("**/api/hideout/relevance");
  if (!payload) throw new Error("Decision request was not captured.");
  return payload;
}

async function createSignalFixture(request: APIRequestContext) {
  const first = await capture(request, "M19 exact source one");
  const second = await capture(request, "M19 exact source two");
  const discover = await capture(request, "M19 current discover source");
  const taggedFirst = await touchSource(request, first, ["m19-shared"]);
  const taggedSecond = await touchSource(request, second, ["m19-shared"]);
  return { first: taggedFirst, second: taggedSecond, discover };
}

async function createBlockedQuest(
  request: APIRequestContext,
  itemId: string,
): Promise<Quest> {
  const created = await request.post("/api/quests", {
    data: {
      requestId: crypto.randomUUID(),
      title: `M19 evidence quest ${crypto.randomUUID()}`,
    },
  });
  expect(created.status()).toBe(201);
  const quest = (await created.json()).quest as Quest;
  await link(request, itemId, quest.id, "quest");
  const blocked = await request.patch(`/api/quests/${quest.id}`, {
    data: { version: quest.version, blockedReason: "Held for M19 evidence." },
  });
  expect(blocked.status()).toBe(200);
  return (await blocked.json()).quest as Quest;
}

async function createQuestSignalFixture(request: APIRequestContext) {
  const first = await capture(request, "M19 quest evidence source");
  const second = await capture(request, "M19 quest evidence neighbor");
  const discover = await capture(request, "M19 quest current discover source");
  const quest = await createBlockedQuest(request, first.id);
  return { first, second, discover, quest };
}

async function createCheckpointSignalFixture(request: APIRequestContext) {
  const first = await capture(request, "M19 checkpoint evidence source");
  const second = await capture(request, "M19 checkpoint evidence neighbor");
  const discover = await capture(
    request,
    "M19 checkpoint current discover source",
  );
  const project = await createActiveProject(request);
  await link(request, first.id, project.id);
  const current = (
    await (await request.get(`/api/projects/${project.id}`)).json()
  ).project as Project;
  const checkpoint = await request.patch(`/api/projects/${project.id}`, {
    data: {
      version: current.version,
      checkpoint: {
        lastDecision: "Checkpoint evidence.",
        nextAction: "Review related source.",
      },
    },
  });
  expect(checkpoint.status()).toBe(200);
  return {
    first,
    second,
    discover,
    project: (await checkpoint.json()).project as Project,
  };
}

async function link(
  request: APIRequestContext,
  itemId: string,
  destinationId: string,
  kind: "project" | "quest" = "project",
) {
  const response = await request.post("/api/workspace-links", {
    data: { kind, destinationId, itemId },
  });
  expect(response.status()).toBe(200);
}

async function archiveItem(request: APIRequestContext, item: LibraryItem) {
  const current = (await (await request.get(`/api/library/${item.id}`)).json())
    .item as LibraryItem;
  if (current?.status === "archived") return;
  await request.patch(`/api/library/${item.id}`, {
    data: { version: current.version, status: "archived" },
  });
}

async function archiveProject(request: APIRequestContext, project: Project) {
  const current = (
    await (await request.get(`/api/projects/${project.id}`)).json()
  ).project as Project;
  if (!current || current.state === "archived") return;
  await request.patch(`/api/projects/${project.id}`, {
    data: { version: current.version, state: "archived" },
  });
}

async function finishQuest(request: APIRequestContext, quest: Quest) {
  const current = (await (await request.get(`/api/quests/${quest.id}`)).json())
    .quest as Quest;
  await request.patch(`/api/quests/${quest.id}`, {
    data: { version: current.version, status: "done", blockedReason: null },
  });
}

async function expectConnectionSurface(
  page: Page,
  source: LibraryItem,
  projectId: string,
) {
  const card = page.getByRole("region", { name: "A saved source may help" });
  await expect(card).toBeVisible();
  await expect(
    page.locator(".connection-suggestion, .library-suggestion"),
  ).toHaveCount(1);
  await expect(card.locator(".connection-evidence a")).toHaveCount(2);
  await expect(
    card.getByRole("link", { name: "Open", exact: true }),
  ).toHaveAttribute("href", `/library/${source.id}`);
  const evidenceLinks = card.locator(".connection-evidence a");
  await expect(evidenceLinks.filter({ hasText: source.title })).toHaveAttribute(
    "href",
    `/library/${source.id}`,
  );
  await expect(
    evidenceLinks.filter({ hasText: "Project activity" }),
  ).toHaveAttribute("href", `/quests/projects/${projectId}#activity`);
  for (const name of ["Keep", "Snooze", "Dismiss"])
    await expect(card.getByRole("button", { name, exact: true })).toBeVisible();
  return card;
}

test.describe("M19-02 Hideout timely connection", () => {
  test.beforeEach(async ({ baseURL }) => {
    test.skip(
      !isLocalTestTarget(baseURL),
      "Requires a disposable local database.",
    );
    test.skip(
      !process.env.DATABASE_URL ||
        process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
      "Writes require the browser to target the disposable test database.",
    );
  });

  test("keeps one evidence-linked slot quiet after keyboard or touch decisions", async ({
    page,
    request,
  }, testInfo) => {
    let first = await capture(request, "M19 linked source one");
    let second = await capture(request, "M19 linked source two");
    const firstProject = await createActiveProject(request);
    const secondProject = await createActiveProject(request);
    const unrelated = await capture(request, "M19 unrelated Library fallback");
    const createdNext = await request.post("/api/quests", {
      data: {
        title: "M19 standalone next quest",
        requestId: crypto.randomUUID(),
      },
    });
    expect(createdNext.status()).toBe(201);
    const nextQuest = (await createdNext.json()).quest as Quest;
    let nextVersion = nextQuest.version;
    try {
      await link(request, first.id, firstProject.id);
      await link(request, second.id, secondProject.id);
      const startedNext = await request.patch(`/api/quests/${nextQuest.id}`, {
        data: { version: nextVersion, status: "in_progress" },
      });
      expect(startedNext.status()).toBe(200);
      nextVersion = ((await startedNext.json()).quest as Quest).version;
      await page.addInitScript(() => {
        Object.defineProperty(globalThis.crypto, "randomUUID", {
          value: undefined,
          configurable: true,
        });
      });
      await page.emulateMedia({ reducedMotion: "reduce" });

      await page.goto("/");
      let card = page.getByRole("region", { name: "A saved source may help" });
      await expect(card).toBeVisible();
      const selectedHref = await card
        .locator('.connection-evidence a[href^="/library/"]')
        .getAttribute("href");
      const selected = [first, second].find(
        (item) => `/library/${item.id}` === selectedHref,
      );
      expect(selected).toBeTruthy();
      const other = selected?.id === first.id ? second : first;
      const selectedProject =
        selected?.id === first.id ? firstProject : secondProject;
      const otherProject =
        selected?.id === first.id ? secondProject : firstProject;
      card = await expectConnectionSurface(page, selected!, selectedProject.id);
      await test.step("Keep the suggestion usable at narrow widths with reduced motion", async () => {
        const viewport = await page.evaluate(() => ({
          width: innerWidth,
          height: innerHeight,
        }));
        for (const width of [320, 393, 768, 1024, 1440]) {
          await page.setViewportSize({ width, height: viewport.height });
          await expect(card).toBeVisible();
          await expect
            .poll(() =>
              page.evaluate(() => document.documentElement.scrollWidth),
            )
            .toBeLessThanOrEqual(width);
        }
        await page.setViewportSize({ width: 320, height: viewport.height });
        await card.getByRole("link", { name: "Open", exact: true }).focus();
        await page.keyboard.press("Tab");
        const keep = card.getByRole("button", { name: "Keep", exact: true });
        await expect(keep).toBeFocused();
        await expect(keep).toHaveCSS("outline-style", "solid");
        await expect(keep).not.toHaveCSS("outline-width", "0px");
        expect(
          await keep.evaluate((button) => {
            const style = getComputedStyle(button);
            return (
              matchMedia("(prefers-reduced-motion: reduce)").matches &&
              [style.transitionDuration, style.animationDuration].every(
                (durations) =>
                  durations.split(",").every((value) => {
                    const duration = Number.parseFloat(value);
                    return value.trim().endsWith("ms")
                      ? duration <= 1
                      : duration <= 0.001;
                  }),
              )
            );
          }),
        ).toBe(true);
        const { violations } = await new AxeBuilder({ page })
          .include(".connection-suggestion")
          .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
          .analyze();
        expect(violations.map(({ id }) => id)).toEqual([]);
        await page.setViewportSize(viewport);
      });
      const expectUnrelatedFallback = async () => {
        await expect(page.locator(".connection-suggestion")).toHaveCount(0);
        const fallback = page.locator(".library-suggestion");
        await expect(fallback).toHaveCount(1);
        await expect(fallback.locator("a")).toHaveAttribute(
          "href",
          `/library/${unrelated.id}`,
        );
        await expect(fallback.locator("a")).toContainText(unrelated.title);
      };

      const useTouch = testInfo.project.name === "phone";
      const applyDecision = async (name: "Dismiss" | "Snooze") => {
        const button = card.getByRole("button", { name, exact: true });
        await button.focus();
        await expect(button).toBeFocused();
        const submitted = page.waitForResponse(
          (response) =>
            response.url().endsWith("/api/hideout/relevance") &&
            response.request().method() === "POST",
        );
        if (useTouch) await button.tap();
        else await page.keyboard.press("Enter");
        expect((await submitted).status()).toBe(200);
      };
      await applyDecision("Dismiss");
      card = await expectConnectionSurface(page, other, otherProject.id);
      await expect(
        card.locator(`.connection-evidence a[href="/library/${selected!.id}"]`),
      ).toHaveCount(0);
      await expect(
        card.getByRole("button", { name: "Snooze", exact: true }),
      ).toBeEnabled();

      await applyDecision("Dismiss");
      await expect(page.locator(".connection-suggestion")).toHaveCount(0);
      await page.reload();
      await expectUnrelatedFallback();

      const current = (
        await (await request.get(`/api/library/${selected!.id}`)).json()
      ).item as LibraryItem;
      const revised = await touchSource(request, current);
      if (selected!.id === first.id) first = revised;
      else second = revised;
      await page.reload();
      card = await expectConnectionSurface(page, revised, selectedProject.id);
      await applyDecision("Snooze");
      await expect(page.locator(".connection-suggestion")).toHaveCount(0);
      await page.reload();
      await expectUnrelatedFallback();
    } finally {
      const finishedNext = await request.patch(`/api/quests/${nextQuest.id}`, {
        data: { version: nextVersion, status: "done" },
      });
      expect(finishedNext.status()).toBe(200);
      await archiveItem(request, first);
      await archiveItem(request, second);
      await archiveItem(request, unrelated);
      await archiveProject(request, firstProject);
      await archiveProject(request, secondProject);
    }
  });

  test("accepts the exact canonical signal and replays only the exact receipt", async ({
    page,
    request,
  }) => {
    const fixture = await createSignalFixture(request);
    try {
      const payload = await captureDecisionPayload(page);
      const success = await request.post("/api/hideout/relevance", {
        data: payload,
      });
      expect(success.status()).toBe(200);
      const replay = await request.post("/api/hideout/relevance", {
        data: payload,
      });
      expect(replay.status()).toBe(200);
      const source =
        payload.sourceItemId === fixture.first.id
          ? fixture.first
          : fixture.second;
      await touchSource(request, source, ["m19-shared", "edited"]);
      await archiveItem(request, source);
      const replayAfterArchive = await request.post("/api/hideout/relevance", {
        data: payload,
      });
      expect(replayAfterArchive.status()).toBe(200);
      const altered = await request.post("/api/hideout/relevance", {
        data: { ...payload, decision: "kept" },
      });
      expect(altered.status()).toBe(409);
    } finally {
      await archiveItem(request, fixture.first);
      await archiveItem(request, fixture.second);
      await archiveItem(request, fixture.discover);
    }
  });

  test("rejects half-matching and stale-related-evidence decisions", async ({
    page,
    request,
  }) => {
    const fixture = await createSignalFixture(request);
    try {
      const halfMatching = await captureDecisionPayload(page);
      expect(halfMatching.signalId).toBe(
        [
          "signal",
          "shared_tag",
          "tag:m19-shared",
          ...[fixture.first.id, fixture.second.id]
            .sort()
            .map((id) => `library:${id}`),
        ].join("|"),
      );
      const forged = await request.post("/api/hideout/relevance", {
        data: { ...halfMatching, signalId: `${halfMatching.signalId}|forged` },
      });
      expect(forged.status()).toBe(409);
      const halfFingerprint = await request.post("/api/hideout/relevance", {
        data: {
          ...halfMatching,
          evidenceFingerprint: `${halfMatching.evidenceFingerprint}|forged`,
        },
      });
      expect(halfFingerprint.status()).toBe(409);

      const relatedId = [fixture.first.id, fixture.second.id].find(
        (id) => id !== halfMatching.sourceItemId,
      );
      expect(relatedId).toBeTruthy();
      const related =
        relatedId === fixture.first.id ? fixture.first : fixture.second;
      await touchSource(request, related, ["m19-shared", "changed"]);
      const stale = await request.post("/api/hideout/relevance", {
        data: halfMatching,
      });
      expect(stale.status()).toBe(409);

      const source =
        halfMatching.sourceItemId === fixture.first.id
          ? fixture.first
          : fixture.second;
      await archiveItem(request, source);
      const archived = await request.post("/api/hideout/relevance", {
        data: halfMatching,
      });
      expect(archived.status()).toBe(409);
    } finally {
      await archiveItem(request, fixture.first);
      await archiveItem(request, fixture.second);
      await archiveItem(request, fixture.discover);
    }
  });

  test("binds quest version changes into stale related evidence", async ({
    page,
    request,
  }) => {
    const fixture = await createQuestSignalFixture(request);
    try {
      const payload = await captureDecisionPayload(page);
      expect(payload.sourceItemId).toBe(fixture.first.id);
      const changed = await request.patch(`/api/quests/${fixture.quest.id}`, {
        data: {
          version: fixture.quest.version,
          notes: "Changed related evidence.",
        },
      });
      expect(changed.status()).toBe(200);
      const stale = await request.post("/api/hideout/relevance", {
        data: payload,
      });
      expect(stale.status()).toBe(409);
    } finally {
      await finishQuest(request, fixture.quest);
      await archiveItem(request, fixture.first);
      await archiveItem(request, fixture.second);
      await archiveItem(request, fixture.discover);
    }
  });

  test("binds project version changes into stale related evidence", async ({
    page,
    request,
  }) => {
    const fixture = await createCheckpointSignalFixture(request);
    try {
      const payload = await captureDecisionPayload(page);
      expect(payload.sourceItemId).toBe(fixture.first.id);
      const changed = await request.patch(
        `/api/projects/${fixture.project.id}`,
        {
          data: {
            version: fixture.project.version,
            checkpoint: {
              lastDecision: "Changed checkpoint evidence.",
              nextAction: "Review related source.",
            },
          },
        },
      );
      expect(changed.status()).toBe(200);
      const stale = await request.post("/api/hideout/relevance", {
        data: payload,
      });
      expect(stale.status()).toBe(409);
    } finally {
      await archiveItem(request, fixture.first);
      await archiveItem(request, fixture.second);
      await archiveItem(request, fixture.discover);
      await archiveProject(request, fixture.project);
    }
  });

  test("re-evaluates a saved decision after related quest evidence changes", async ({
    page,
    request,
  }) => {
    const fixture = await createQuestSignalFixture(request);
    try {
      const payload = await captureDecisionPayload(page);
      expect(payload.sourceItemId).toBe(fixture.first.id);
      expect(payload.sourceItemVersion).toBe(fixture.first.version);
      const saved = await request.post("/api/hideout/relevance", {
        data: payload,
      });
      expect(saved.status()).toBe(200);
      await page.reload();
      await expect(
        page.locator(
          `.connection-suggestion .connection-evidence a[href="/library/${fixture.first.id}"]`,
        ),
      ).toHaveCount(0);

      const changed = await request.patch(`/api/quests/${fixture.quest.id}`, {
        data: {
          version: fixture.quest.version,
          notes: "Changed related evidence without changing the source.",
        },
      });
      expect(changed.status()).toBe(200);
      const source = (
        await (await request.get(`/api/library/${fixture.first.id}`)).json()
      ).item as LibraryItem;
      expect(source.version).toBe(payload.sourceItemVersion);

      await page.reload();
      const card = page.getByRole("region", {
        name: "A saved source may help",
      });
      await expect(card).toBeVisible();
      await expect(
        card.locator(
          `.connection-evidence a[href="/library/${fixture.first.id}"]`,
        ),
      ).toHaveCount(1);
    } finally {
      await finishQuest(request, fixture.quest);
      await archiveItem(request, fixture.first);
      await archiveItem(request, fixture.second);
      await archiveItem(request, fixture.discover);
    }
  });

  test("re-evaluates a saved decision after related project evidence changes", async ({
    page,
    request,
  }) => {
    const fixture = await createCheckpointSignalFixture(request);
    try {
      const payload = await captureDecisionPayload(page);
      expect(payload.sourceItemId).toBe(fixture.first.id);
      expect(payload.sourceItemVersion).toBe(fixture.first.version);
      const saved = await request.post("/api/hideout/relevance", {
        data: payload,
      });
      expect(saved.status()).toBe(200);
      await page.reload();
      await expect(
        page.locator(
          `.connection-suggestion .connection-evidence a[href="/library/${fixture.first.id}"]`,
        ),
      ).toHaveCount(0);

      const changed = await request.patch(
        `/api/projects/${fixture.project.id}`,
        {
          data: {
            version: fixture.project.version,
            checkpoint: {
              lastDecision:
                "Changed related evidence without changing the source.",
              nextAction: "Review related source.",
            },
          },
        },
      );
      expect(changed.status()).toBe(200);
      const source = (
        await (await request.get(`/api/library/${fixture.first.id}`)).json()
      ).item as LibraryItem;
      expect(source.version).toBe(payload.sourceItemVersion);

      await page.reload();
      const card = page.getByRole("region", {
        name: "A saved source may help",
      });
      await expect(card).toBeVisible();
      await expect(
        card.locator(
          `.connection-evidence a[href="/library/${fixture.first.id}"]`,
        ),
      ).toHaveCount(1);
    } finally {
      await archiveItem(request, fixture.first);
      await archiveItem(request, fixture.second);
      await archiveItem(request, fixture.discover);
      await archiveProject(request, fixture.project);
    }
  });
});
