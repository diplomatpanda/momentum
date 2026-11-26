import AxeBuilder from "@axe-core/playwright";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import postgres, { type Sql } from "postgres";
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

async function safeArchive(request: APIRequestContext, item: LibraryItem) {
  await archive(request, item).catch(() => undefined);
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

async function createPerson(request: APIRequestContext, displayName: string) {
  const response = await request.post("/api/people", {
    data: { requestId: randomUUID(), displayName },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).person as { id: string };
}

async function linkPerson(
  request: APIRequestContext,
  personId: string,
  itemId: string,
) {
  const response = await request.post(`/api/people/${personId}/relationships`, {
    data: { requestId: randomUUID(), targetKind: "library", targetId: itemId },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).relationship as {
    id: string;
    version: number;
  };
}

async function removeWorkspaceFixture(
  sql: Sql<Record<string, unknown>>,
  project: { id: string; version: number },
  quests: { id: string; version: number }[],
) {
  for (const quest of quests)
    await sql`DELETE FROM quest_library_items WHERE quest_id=${quest.id}`;
  await sql`DELETE FROM project_library_items WHERE project_id=${project.id}`;
  for (const quest of quests)
    await sql`DELETE FROM quests WHERE id=${quest.id}`;
  await sql`DELETE FROM projects WHERE id=${project.id}`;
}

function fixtureSql() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required for memory fixtures.");
  return postgres(url, { max: 1, prepare: false });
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
  test.setTimeout(120_000);
  const marker = randomUUID().replaceAll("-", "").slice(0, 12);
  const scopeTag = `m23-memory-${marker}`;
  const exactTag = `m23-garden-${marker}`;
  const capTag = `m23-cap-${marker}`;
  const literalText = `Literal 100%_match-${marker}`;
  const leap = await tag(
    request,
    await capture(
      request,
      `Leap garden note ${marker}`,
      "Garden visit source context",
    ),
    ["memory", "memory/date/2028-02-29", scopeTag, exactTag],
  );
  const undated = await tag(
    request,
    await capture(request, `Undated memory ${marker}`),
    ["memory", scopeTag, `${exactTag}-path`],
  );
  const invalid = await tag(
    request,
    await capture(request, `Invalid date memory ${marker}`),
    ["memory", scopeTag, "memory/date/2028-02-30"],
  );
  const multiple = await tag(
    request,
    await capture(request, `Multiple date memory ${marker}`),
    ["memory", scopeTag, "memory/date/2028-02-28", "memory/date/2028-02-29"],
  );
  const unclassified = await tag(
    request,
    await capture(request, `Unclassified note ${marker}`),
    [exactTag],
  );
  const link = await tag(
    request,
    await capture(request, `https://example.test/memory-${marker}`),
    ["memory", scopeTag, "memory/date/2028-02-29"],
  );
  const archived = await tag(
    request,
    await capture(request, `Archived memory ${marker}`),
    ["memory", scopeTag, "memory/date/2028-02-29"],
  );
  const project = await createProject(request);
  const quest = await createQuest(request, project.id);
  const capItems: LibraryItem[] = [];
  let literal: LibraryItem | undefined;
  const sql = fixtureSql();
  let sourceQuest: { id: string; version: number } | undefined;
  try {
    await archive(request, archived);
    await request.post("/api/workspace-links", {
      data: { kind: "project", destinationId: project.id, itemId: leap.id },
    });
    await request.post("/api/workspace-links", {
      data: { kind: "quest", destinationId: quest.id, itemId: leap.id },
    });
    sourceQuest = (
      await (
        await request.post(`/api/library/${leap.id}/quest`, {
          data: {
            title: `Source quest ${randomUUID()}`,
            projectId: project.id,
          },
        })
      ).json()
    ).quest;
    expect(sourceQuest?.id).toBeTruthy();

    const allResponse = await request.get("/api/library/memories");
    expect(allResponse.status()).toBe(200);
    const all = await allResponse.json();
    expect(all.items.map((item: { id: string }) => item.id)).toEqual(
      expect.arrayContaining([leap.id, undated.id, invalid.id, multiple.id]),
    );
    expect(all.items.map((item: { id: string }) => item.id)).not.toContain(
      unclassified.id,
    );
    expect(all.items.map((item: { id: string }) => item.id)).not.toContain(
      link.id,
    );
    expect(all.items.map((item: { id: string }) => item.id)).not.toContain(
      archived.id,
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
        params: {
          tag: scopeTag,
          from: "2028-02-29",
          to: "2028-02-29",
        },
      })
    ).json();
    expect(inclusive.items.map((item: { id: string }) => item.id)).toEqual([
      leap.id,
    ]);
    expect(inclusive.items[0].reasons[0]).toMatchObject({ kind: "date" });

    const exactTagResponse = await (
      await request.get("/api/library/memories", { params: { tag: exactTag } })
    ).json();
    expect(
      exactTagResponse.items.map((item: { id: string }) => item.id),
    ).toEqual([leap.id]);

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
    if (!sourceQuest) throw new Error("Source quest fixture was not created.");
    const sourceQuestMatches = await (
      await request.get("/api/library/memories", {
        params: { quest: sourceQuest.id },
      })
    ).json();
    expect(
      sourceQuestMatches.items.map((item: { id: string }) => item.id),
    ).toEqual([leap.id]);

    literal = await tag(request, await capture(request, literalText), [
      "memory",
      scopeTag,
      "literal",
    ]);
    const literalMatches = await (
      await request.get("/api/library/memories", {
        params: { q: literalText },
      })
    ).json();
    expect(literalMatches.items.map((item: { id: string }) => item.id)).toEqual(
      [literal.id],
    );

    for (let index = 0; index < 27; index++) {
      const id = randomUUID();
      const title = `Cap memory ${index} ${marker}`;
      await sql`INSERT INTO content_items
        (id, owner_key, request_id, kind, title, body, tags,
         captured_at, created_at, updated_at, version)
        VALUES (${id}, 'local', ${randomUUID()}, 'Note', ${title}, ${title},
          ARRAY['memory', ${capTag}]::text[], now(), now(), now(), 1)`;
      capItems.push({
        id,
        title,
        body: title,
        userComment: null,
        version: 1,
        status: "active",
      });
    }
    const capped = await (
      await request.get("/api/library/memories", { params: { tag: capTag } })
    ).json();
    const cappedAgain = await (
      await request.get("/api/library/memories", { params: { tag: capTag } })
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
    expect(
      (
        await request.get("/api/library/memories", {
          params: { person: "not-a-uuid" },
        })
      ).status(),
    ).toBe(400);
  } finally {
    await safeArchive(request, leap);
    await safeArchive(request, undated);
    await safeArchive(request, invalid);
    await safeArchive(request, multiple);
    await safeArchive(request, unclassified);
    await safeArchive(request, link);
    if (literal) await safeArchive(request, literal);
    for (const item of capItems)
      await sql`DELETE FROM content_items WHERE id=${item.id}`;
    await removeWorkspaceFixture(sql, project, [
      quest,
      ...(sourceQuest ? [sourceQuest] : []),
    ]);
    await sql.end();
  }
});

test("retrieves memories only through an active direct person relationship", async ({
  request,
  page,
}) => {
  test.setTimeout(120_000);
  const marker = randomUUID().replaceAll("-", "").slice(0, 12);
  const person = await createPerson(request, `M23 person ${marker}`);
  const linked = await tag(
    request,
    await capture(request, `Person memory ${marker}`),
    ["memory", `m23-person-${marker}`],
  );
  const unlinked = await tag(
    request,
    await capture(request, `Unlinked memory ${marker}`),
    ["memory", `m23-person-${marker}`],
  );
  const relationship = await linkPerson(request, person.id, linked.id);
  const sql = fixtureSql();
  try {
    const selected = await request.get("/api/library/memories", {
      params: { person: person.id },
    });
    expect(selected.status()).toBe(200);
    const selectedBody = await selected.json();
    expect(selectedBody.items.map((item: { id: string }) => item.id)).toEqual([
      linked.id,
    ]);
    expect(selectedBody.items[0].reasons).toContainEqual({
      kind: "person",
      label: "Linked to the selected person",
    });

    await page.goto("/library/memories");
    const personFilter = page.getByRole("combobox", {
      name: "Person",
      exact: true,
    });
    await personFilter.selectOption(person.id, { timeout: 5_000 });
    await page.getByRole("button", { name: "Filter memories" }).click();
    await expect(page).toHaveURL(
      new RegExp(`/library/memories\\?.*person=${person.id}`),
    );
    await expect(page.getByText("Linked to the selected person")).toBeVisible();
    await expect(page.getByRole("link", { name: unlinked.title })).toHaveCount(
      0,
    );
    await expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);

    const removed = await request.delete(
      `/api/people/${person.id}/relationships/${relationship.id}`,
      {
        data: { requestId: randomUUID(), version: relationship.version },
      },
    );
    expect(removed.status()).toBe(200);
    expect(
      (
        await (
          await request.get("/api/library/memories", {
            params: { person: person.id },
          })
        ).json()
      ).items,
    ).toEqual([]);

    await linkPerson(request, person.id, linked.id);
    await archive(request, linked);
    expect(
      (
        await (
          await request.get("/api/library/memories", {
            params: { person: person.id },
          })
        ).json()
      ).items,
    ).toEqual([]);
    await page.goto(`/library/memories?person=${person.id}`);
    await expect(personFilter).toHaveValue(person.id);
    await expect(
      page.getByText("No memories matched.", { exact: false }),
    ).toBeVisible();
  } finally {
    try {
      await safeArchive(request, unlinked);
      await safeArchive(request, linked);
      await sql.begin(async (tx) => {
        await tx`DELETE FROM person_relationship_removals AS removal
          USING person_relationships AS relationship
          WHERE removal.relationship_id=relationship.id
            AND removal.owner_key='local' AND relationship.owner_key='local'
            AND relationship.person_id=${person.id}`;
        await tx`DELETE FROM person_relationships WHERE owner_key='local' AND person_id=${person.id}`;
        await tx`DELETE FROM people WHERE owner_key='local' AND id=${person.id}`;
      });
    } finally {
      await sql.end();
    }
  }
});

test("rejects foreign endpoints and keeps canonical source links through the responsive browser path", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const marker = randomUUID().replaceAll("-", "").slice(0, 12);
  const originalContext = "Original memory context " + marker;
  const scopeTag = `m23-browser-${marker}`;
  const memory = await tag(
    request,
    await capture(request, `Canonical memory ${randomUUID()}`, originalContext),
    ["memory", scopeTag, "memory/date/2028-02-29"],
  );
  const source = await capture(request, `Source note [[${memory.title}]]`);
  const project = await createProject(request);
  const quest = await createQuest(request, project.id);
  const sourceQuestResponse = await request.post(
    `/api/library/${memory.id}/quest`,
    {
      data: {
        title: `Canonical source quest ${randomUUID()}`,
        projectId: project.id,
      },
    },
  );
  expect(sourceQuestResponse.status()).toBe(201);
  const sourceQuest = (await sourceQuestResponse.json()).quest as {
    id: string;
    version: number;
  };
  const sql = fixtureSql();
  const relation = {
    id: randomUUID(),
    requestId: randomUUID(),
    callerId: `m23-memory-${randomUUID()}`,
    checksum: createHash("sha256").update(source.body, "utf8").digest("hex"),
  };
  await sql`INSERT INTO note_relations
    (id, owner_key, request_id, caller_id, source_item_id, source_version,
     source_checksum, occurrence_locator, raw_target, raw_fragment, raw_label,
     relation_type, target_item_id, target_status, anchor_status,
     target_candidate_ids, relation_status, created_at, updated_at, version)
    VALUES (${relation.id}, 'local', ${relation.requestId}, ${relation.callerId},
      ${source.id}, ${source.version}, ${relation.checksum}, 'line:1:0',
      ${memory.title}, NULL, NULL, 'link', ${memory.id}, 'resolved', 'none',
      ARRAY[]::uuid[], 'active', now(), now(), 1)`;
  try {
    await request.post("/api/workspace-links", {
      data: { kind: "project", destinationId: project.id, itemId: memory.id },
    });
    await request.post("/api/workspace-links", {
      data: { kind: "quest", destinationId: quest.id, itemId: memory.id },
    });
    await sql`UPDATE projects SET owner_key='other' WHERE id=${project.id}`;
    const foreignProjectResponse = await request.get("/api/library/memories", {
      params: { project: project.id },
    });
    expect(foreignProjectResponse.status()).toBe(200);
    const foreignProject = await foreignProjectResponse.json();
    expect(foreignProject.items).toEqual([]);
    const foreignParentSource = await (
      await request.get("/api/library/memories", {
        params: { quest: sourceQuest.id },
      })
    ).json();
    expect(foreignParentSource.items).toEqual([]);
    await sql`UPDATE projects SET owner_key='local' WHERE id=${project.id}`;
    await sql`UPDATE quests SET owner_key='other' WHERE id=${quest.id}`;
    const foreignQuest = await (
      await request.get("/api/library/memories", {
        params: { quest: quest.id },
      })
    ).json();
    expect(foreignQuest.items).toEqual([]);
    await sql`UPDATE quests SET owner_key='local' WHERE id=${quest.id}`;
    await expect(
      sql`UPDATE content_items SET owner_key='other' WHERE id=${memory.id}`,
    ).rejects.toMatchObject({ code: "23514" });
    const localItems = await (
      await request.get("/api/library/memories")
    ).json();
    expect(localItems.items.map((item: { id: string }) => item.id)).toContain(
      memory.id,
    );
    await page.setViewportSize({ width: 393, height: 844 });
    await page.goto("/library");
    await page.getByText("More in Library", { exact: true }).press("Enter");
    await page.getByRole("link", { name: "Memories", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/library\/memories$/);
    await expect(
      page.getByRole("heading", { name: "Memories", level: 1 }),
    ).toBeVisible();
    const textFilter = page.getByLabel("Text", { exact: true });
    for (const width of [320, 393, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await expectNoHorizontalOverflow(page);
    }
    await textFilter.focus();
    expect(
      await textFilter.evaluate((element) => element.matches(":focus-visible")),
    ).toBe(true);
    await textFilter.fill("Canonical memory");
    await textFilter.press("Enter");
    await expect(
      page.getByRole("link", { name: memory.title, exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Original context: " + originalContext, {
        exact: true,
      }),
    ).toBeVisible();
    await page
      .getByRole("link", { name: "Open original", exact: true })
      .click();
    await expect(page).toHaveURL(`/library/${memory.id}`);
    await expect(
      page.getByText(originalContext, { exact: true }),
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
    await page.goto(
      `/library/memories?tag=${encodeURIComponent(scopeTag)}&from=2028-02-29&to=2028-02-29`,
    );
    await expect(
      page.getByRole("link", { name: memory.title, exact: true }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await expectAccessible(page);
  } finally {
    await sql`DELETE FROM note_relations WHERE id=${relation.id}`;
    await removeWorkspaceFixture(sql, project, [quest, sourceQuest]);
    await safeArchive(request, memory);
    await safeArchive(request, source);
    await sql.end();
  }
});
