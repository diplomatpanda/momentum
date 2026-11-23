import AxeBuilder from "@axe-core/playwright";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { randomUUID } from "node:crypto";
import { isLocalTestTarget } from "./local-test-target";

test.beforeEach(async ({ baseURL }) => {
  test.skip(
    !process.env.TEST_DATABASE_URL ||
      process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL ||
      !isLocalTestTarget(baseURL),
    "Run memory retrieval proofs against a disposable local database.",
  );
});

type LibraryItem = {
  id: string;
  title: string;
  body: string;
  userComment: string | null;
  version: number;
  status: "active" | "archived";
};

async function capture(
  request: APIRequestContext,
  text: string,
  context?: string,
) {
  const response = await request.post("/api/library", {
    data: { text, context, requestId: randomUUID() },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).item as LibraryItem;
}

async function tag(
  request: APIRequestContext,
  item: LibraryItem,
  tags: string[],
) {
  const response = await request.patch(`/api/library/${item.id}`, {
    data: {
      version: item.version,
      title: item.title,
      context: item.userComment,
      tags,
    },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).item as LibraryItem;
}

async function archive(request: APIRequestContext, item: LibraryItem) {
  const current = (await (await request.get(`/api/library/${item.id}`)).json())
    .item as LibraryItem;
  if (current.status === "active") {
    const response = await request.patch(`/api/library/${item.id}`, {
      data: { version: current.version, status: "archived" },
    });
    expect(response.ok()).toBeTruthy();
  }
}

async function createProject(request: APIRequestContext) {
  const response = await request.post("/api/projects", {
    data: {
      requestId: randomUUID(),
      name: `M23 memory project ${randomUUID()}`,
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).project as { id: string; version: number };
}

async function createQuest(
  request: APIRequestContext,
  projectId: string,
  title = `M23 memory quest ${randomUUID()}`,
) {
  const response = await request.post("/api/quests", {
    data: { requestId: randomUUID(), projectId, title },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).quest as { id: string; version: number };
}

async function removeWorkspaceFixture(
  request: APIRequestContext,
  project: { id: string; version: number },
  quest: { id: string; version: number },
) {
  const { getDb } = await import("../lib/db/client");
  const { sql } = getDb();
  await sql`DELETE FROM quest_library_items WHERE quest_id=${quest.id}`;
  await sql`DELETE FROM project_library_items WHERE project_id=${project.id}`;
  await sql`DELETE FROM quests WHERE id=${quest.id}`;
  await sql`DELETE FROM projects WHERE id=${project.id}`;
  void request;
}

async function expectAccessible(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(violations.map(({ id }) => id)).toEqual([]);
}

async function expectNoHorizontalOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBeTruthy();
}

test("retrieves only eligible memories with grounded date, tag, text, and link semantics", async ({
  request,
}) => {
  const leap = await tag(
    request,
    await capture(
      request,
      `Leap garden note ${randomUUID()}`,
      "Garden visit source context",
    ),
    ["memory", "memory/date/2028-02-29", "garden"],
  );
  const undated = await tag(
    request,
    await capture(request, `Undated memory ${randomUUID()}`),
    ["memory", "garden path"],
  );
  const invalid = await tag(
    request,
    await capture(request, `Invalid date memory ${randomUUID()}`),
    ["memory", "memory/date/2028-02-30"],
  );
  const multiple = await tag(
    request,
    await capture(request, `Multiple date memory ${randomUUID()}`),
    ["memory", "memory/date/2028-02-28", "memory/date/2028-02-29"],
  );
  const unclassified = await tag(
    request,
    await capture(request, `Unclassified note ${randomUUID()}`),
    ["garden"],
  );
  const link = await tag(
    request,
    await capture(request, `https://example.test/memory-${randomUUID()}`),
    ["memory", "memory/date/2028-02-29"],
  );
  const archived = await tag(
    request,
    await capture(request, `Archived memory ${randomUUID()}`),
    ["memory", "memory/date/2028-02-29"],
  );
  const project = await createProject(request);
  const quest = await createQuest(request, project.id);
  const capItems: LibraryItem[] = [];
  let literal: LibraryItem | undefined;
  try {
    await archive(request, archived);
    await request.post("/api/workspace-links", {
      data: { kind: "project", destinationId: project.id, itemId: leap.id },
    });
    await request.post("/api/workspace-links", {
      data: { kind: "quest", destinationId: quest.id, itemId: leap.id },
    });

    const all = await (await request.get("/api/library/memories")).json();
    expect(all.items.map((item: { id: string }) => item.id)).toEqual(
      expect.arrayContaining([leap.id, undated.id, invalid.id, multiple.id]),
    );
    expect(all.items.map((item: { id: string }) => item.id)).not.toEqual(
      expect.arrayContaining([unclassified.id, link.id, archived.id]),
    );
    expect(
      all.items.find((item: { id: string }) => item.id === invalid.id),
    ).toMatchObject({
      memoryDate: null,
      dateReview: "invalid-or-multiple",
    });
    expect(
      all.items.find((item: { id: string }) => item.id === multiple.id),
    ).toMatchObject({
      memoryDate: null,
      dateReview: "invalid-or-multiple",
    });

    const inclusive = await (
      await request.get("/api/library/memories", {
        params: { from: "2028-02-29", to: "2028-02-29" },
      })
    ).json();
    expect(inclusive.items.map((item: { id: string }) => item.id)).toEqual([
      leap.id,
    ]);
    expect(inclusive.items[0].reasons[0]).toMatchObject({ kind: "date" });

    const exactTag = await (
      await request.get("/api/library/memories", { params: { tag: "garden" } })
    ).json();
    expect(exactTag.items.map((item: { id: string }) => item.id)).toEqual([
      leap.id,
    ]);

    const projectMatches = await (
      await request.get("/api/library/memories", {
        params: { project: project.id, quest: quest.id },
      })
    ).json();
    expect(projectMatches.items.map((item: { id: string }) => item.id)).toEqual(
      [leap.id],
    );
    expect(
      projectMatches.items[0].reasons.map(({ kind }: { kind: string }) => kind),
    ).toEqual(["project", "quest"]);

    literal = await tag(
      request,
      await capture(request, `Literal 100%_match ${randomUUID()}`),
      ["memory", "literal"],
    );
    const literalMatches = await (
      await request.get("/api/library/memories", {
        params: { q: "100%_match" },
      })
    ).json();
    expect(literalMatches.items.map((item: { id: string }) => item.id)).toEqual(
      [literal.id],
    );

    for (let index = 0; index < 27; index++) {
      capItems.push(
        await tag(
          request,
          await capture(request, `Cap memory ${index} ${randomUUID()}`),
          ["memory", "cap"],
        ),
      );
    }
    const capped = await (
      await request.get("/api/library/memories", { params: { tag: "cap" } })
    ).json();
    const cappedAgain = await (
      await request.get("/api/library/memories", { params: { tag: "cap" } })
    ).json();
    expect(capped.items).toHaveLength(25);
    expect(capped.limited).toBe(true);
    expect(capped.items.map((item: { id: string }) => item.id)).toEqual(
      cappedAgain.items.map((item: { id: string }) => item.id),
    );

    expect(
      (
        await request.get("/api/library/memories", {
          params: { from: "2028-02-30" },
        })
      ).status(),
    ).toBe(400);
    expect(
      (
        await request.get("/api/library/memories", {
          params: { project: "not-a-uuid" },
        })
      ).status(),
    ).toBe(400);
  } finally {
    await archive(request, leap);
    await archive(request, undated);
    await archive(request, invalid);
    await archive(request, multiple);
    await archive(request, unclassified);
    await archive(request, link);
    if (literal) await archive(request, literal);
    for (const item of capItems) await archive(request, item);
    await removeWorkspaceFixture(request, project, quest);
  }
});

test("rejects foreign endpoints and keeps canonical source links through the responsive browser path", async ({
  page,
  request,
}) => {
  const memory = await tag(
    request,
    await capture(
      request,
      `Canonical memory ${randomUUID()}`,
      "Original memory context",
    ),
    ["memory", "memory/date/2028-02-29"],
  );
  const source = await capture(request, `Source note [[${memory.title}]]`);
  const project = await createProject(request);
  const quest = await createQuest(request, project.id);
  const { getDb } = await import("../lib/db/client");
  const { createNoteRelation } = await import("../lib/db/note-relations");
  const { sql } = getDb();
  const relation = await createNoteRelation({
    requestId: randomUUID(),
    callerId: `m23-memory-${randomUUID()}`,
    sourceItemId: source.id,
    sourceVersion: source.version,
    sourceChecksum: "0".repeat(64),
    occurrenceLocator: "line:1:0",
    rawTarget: memory.title,
    rawFragment: null,
    rawLabel: null,
    relationType: "link",
    targetItemId: memory.id,
    targetStatus: "resolved",
    anchorStatus: "none",
  });
  try {
    await request.post("/api/workspace-links", {
      data: { kind: "project", destinationId: project.id, itemId: memory.id },
    });
    await request.post("/api/workspace-links", {
      data: { kind: "quest", destinationId: quest.id, itemId: memory.id },
    });
    await sql`UPDATE projects SET owner_key='other' WHERE id=${project.id}`;
    const foreignProject = await (
      await request.get("/api/library/memories", {
        params: { project: project.id },
      })
    ).json();
    expect(foreignProject.items).toEqual([]);
    await sql`UPDATE projects SET owner_key='local' WHERE id=${project.id}`;
    await sql`UPDATE quests SET owner_key='other' WHERE id=${quest.id}`;
    const foreignQuest = await (
      await request.get("/api/library/memories", {
        params: { quest: quest.id },
      })
    ).json();
    expect(foreignQuest.items).toEqual([]);
    await sql`UPDATE quests SET owner_key='local' WHERE id=${quest.id}`;
    await sql`UPDATE content_items SET owner_key='other' WHERE id=${memory.id}`;
    const foreignItem = await (
      await request.get("/api/library/memories")
    ).json();
    expect(
      foreignItem.items.map((item: { id: string }) => item.id),
    ).not.toContain(memory.id);
    await sql`UPDATE content_items SET owner_key='local' WHERE id=${memory.id}`;

    await page.setViewportSize({ width: 393, height: 844 });
    await page.goto("/library");
    await page.getByRole("link", { name: "Memories", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/library\/memories$/);
    await expect(
      page.getByRole("heading", { name: "Memories", level: 1 }),
    ).toBeVisible();
    await page.getByLabel("Text", { exact: true }).fill("Canonical memory");
    await page.getByLabel("Text", { exact: true }).press("Enter");
    await expect(
      page.getByRole("link", { name: memory.title, exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Original memory context", { exact: true }),
    ).toBeVisible();
    await page
      .getByRole("link", { name: "Open original", exact: true })
      .click();
    await expect(page).toHaveURL(`/library/${memory.id}`);
    await expect(
      page.getByText("Original memory context", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: source.title, exact: true }),
    ).toHaveAttribute("href", `/library/${source.id}`);
    await archive(request, source);
    await page.reload();
    await expect(
      page.getByRole("link", { name: source.title, exact: true }),
    ).toHaveAttribute("href", `/library/${source.id}`);
    await expectNoHorizontalOverflow(page);
    await expectAccessible(page);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/library/memories?from=2028-02-29&to=2028-02-29`);
    await expect(
      page.getByRole("link", { name: memory.title, exact: true }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await expectAccessible(page);
  } finally {
    await sql`DELETE FROM note_relations WHERE id=${relation.id}`;
    await removeWorkspaceFixture(request, project, quest);
    await archive(request, memory);
    await archive(request, source);
  }
});
