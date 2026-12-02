import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

test.setTimeout(120_000);

test("Library Notes and Archived filters expose seeded acceptance fields", async ({
  request,
  baseURL,
}) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Library acceptance checks use one local disposable database.",
  );
  const requestId = () => crypto.randomUUID();
  const title = `M20 seeded ${requestId()}`;
  const created = await request.post("/api/library", {
    data: {
      requestId: requestId(),
      text: `# Heading\nA highlighted ${title} passage`,
      context: "Seeded context",
      tags: ["alpha", "beta"],
      noteSubtype: "resource",
    },
  });
  expect(created.status()).toBe(201);
  const item = (await created.json()).item as { id: string; version: number };

  const all = await request.get("/api/library/cards", {
    params: { kind: "note" },
  });
  expect(all.status()).toBe(200);
  const counts = (await all.json()).subtypeCounts as Record<string, number>;
  expect(counts.resource).toBeGreaterThanOrEqual(1);

  const matched = await request.get("/api/library/cards", {
    params: new URLSearchParams(
      `kind=note&tag=alpha&tag=beta&tagMode=all&q=${encodeURIComponent(title)}`,
    ),
  });
  expect(matched.status()).toBe(200);
  const matchedBody = await matched.json();
  expect(
    matchedBody.items.some((entry: { id: string }) => entry.id === item.id),
  ).toBe(true);
  expect(
    matchedBody.items.find((entry: { id: string }) => entry.id === item.id),
  ).toHaveProperty("searchSnippet");

  const archived = await request.patch(`/api/library/${item.id}`, {
    data: { version: item.version, status: "archived" },
  });
  expect(archived.ok()).toBeTruthy();
  const month = new Date().toISOString().slice(0, 7);
  const archivedPage = await request.get("/api/library/cards", {
    params: { status: "archived", archiveMonth: month, q: title },
  });
  expect(archivedPage.status()).toBe(200);
  expect(
    (await archivedPage.json()).items.some(
      (entry: { id: string }) => entry.id === item.id,
    ),
  ).toBe(true);
});

test("Library normal entry point exposes Notes and Archived controls", async ({
  page,
  baseURL,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Use the local Library entry point.");
  await page.goto("/library?view=notes");
  await expect(page.getByLabel("Has unresolved links")).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "Tags" })).toBeVisible();
  await expect(page.getByLabel("Match tags")).toBeVisible();
  await page.goto("/library?status=archived");
  await expect(page).toHaveURL(/\/settings\/archive$/);
  await expect(page.getByLabel("Archive month")).toBeVisible();
  await expect(page.getByLabel("Original type")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Archive", exact: true }),
  ).toBeVisible();
});

test("Library needs-filing filter excludes tags, projects, and collections before paging", async ({
  request,
  baseURL,
}, testInfo) => {
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !process.env.TEST_DATABASE_URL ||
      process.env.TEST_DATABASE_URL !== process.env.DATABASE_URL,
    "Needs-filing acceptance checks use one local disposable database.",
  );
  test.skip(testInfo.project.name !== "desktop", "Run this API check once.");
  const sql = postgres(process.env.TEST_DATABASE_URL!, { max: 1 });
  const bare = crypto.randomUUID();
  const tagged = crypto.randomUUID();
  const projected = crypto.randomUUID();
  const collected = crypto.randomUUID();
  const projectId = crypto.randomUUID();
  const collectionId = crypto.randomUUID();
  const now = new Date();
  try {
    for (const [id, title, tags] of [
      [bare, "Needs filing bare", []],
      [tagged, "Needs filing tagged", ["already-filed"]],
      [projected, "Needs filing project", []],
      [collected, "Needs filing collection", []],
    ] as const)
      await sql`
        INSERT INTO content_items
          (id, owner_key, request_id, kind, title, body, tags, status,
           captured_at, created_at, updated_at, version)
        VALUES
          (${id}, 'local', ${crypto.randomUUID()}, 'Note', ${title}, ${title},
           ${tags}, 'active', ${now}, ${now}, ${now}, 1)
      `;
    await sql`
      INSERT INTO projects
        (id, owner_key, request_id, name, description, state, last_decision,
         next_action, created_at, updated_at, version)
      VALUES
        (${projectId}, 'local', ${crypto.randomUUID()}, 'Needs filing project',
         '', 'idea', '', '', ${now}, ${now}, 1)
    `;
    await sql`
      INSERT INTO review_collections
        (id, owner_key, request_id, name, status, version, created_at, updated_at)
      VALUES
        (${collectionId}, 'local', ${crypto.randomUUID()}, 'Needs filing collection',
         'active', 1, ${now}, ${now})
    `;
    await sql`
      INSERT INTO project_library_items(project_id,item_id)
      VALUES(${projectId},${projected})
    `;
    await sql`
      INSERT INTO review_collection_members
        (id, owner_key, collection_id, item_id, position, item_version,
         item_status, member_status, origin, decision, version, created_at, updated_at)
      VALUES
        (${crypto.randomUUID()}, 'local', ${collectionId}, ${collected}, 1,
         1, 'active', 'active', 'manual', 'pending', 1, now(), now())
    `;
    const response = await request.get("/api/library/cards", {
      params: { unfiled: "true", status: "active" },
    });
    expect(response.status()).toBe(200);
    const ids = ((await response.json()).items as Array<{ id: string }>).map(
      (item) => item.id,
    );
    expect(ids).toContain(bare);
    expect(ids).not.toContain(tagged);
    expect(ids).not.toContain(projected);
    expect(ids).not.toContain(collected);
  } finally {
    await sql`DELETE FROM review_collection_members WHERE item_id=${collected}`;
    await sql`DELETE FROM project_library_items WHERE item_id=${projected}`;
    await sql`DELETE FROM review_collections WHERE id=${collectionId}`;
    await sql`DELETE FROM projects WHERE id=${projectId}`;
    await sql`DELETE FROM content_items WHERE id IN (${bare},${tagged},${projected},${collected})`;
    await sql.end();
  }
});

test("Library note headings and paragraphs expose copyable stable links", async ({
  page,
  request,
  baseURL,
}) => {
  test.skip(!isLocalTestTarget(baseURL), "Use the local Library entry point.");
  const created = await request.post("/api/library", {
    data: {
      requestId: crypto.randomUUID(),
      text: "# Evidence heading\nA precise paragraph for a task.",
    },
  });
  expect(created.status()).toBe(201);
  const item = (await created.json()).item as { id: string };
  try {
    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto(`/library/${item.id}`);
    await expect(
      page.getByRole("button", { name: "Copy heading link: Evidence heading" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: "Copy paragraph link: A precise paragraph for a task.",
      }),
    ).toBeVisible();
  } finally {
    await request.delete(`/api/library/${item.id}`);
  }
});
