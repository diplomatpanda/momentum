import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

test("Library facets exclude internal tags and preserve Scratch", async ({
  request,
  baseURL,
}, testInfo) => {
  const database = process.env.TEST_DATABASE_URL;
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !database ||
      database !== process.env.DATABASE_URL ||
      testInfo.project.name !== "desktop",
    "Use a disposable local database and run this API check once.",
  );

  const sql = postgres(database!, { max: 1 });
  const key = `facet-${crypto.randomUUID()}`;
  const rows = [
    { tags: ["Alpha", "subtype:reference"], title: `${key} alpha` },
    { tags: ["alpha", "beta"], title: `${key} beta` },
    { tags: ["scratch", "public"], title: `${key} scratch` },
    { tags: ["subtype:note"], title: `${key} subtype-only` },
  ];
  try {
    await sql`
      INSERT INTO content_items
        (id, owner_key, request_id, kind, title, body, tags, status,
         captured_at, created_at, updated_at)
      SELECT gen_random_uuid(), 'local', gen_random_uuid(), 'Note', row.title,
             row.title, row.tags, 'active', now(), now(), now()
      FROM jsonb_to_recordset(${sql.json(rows)}::jsonb)
        AS row(title text, tags text[])
    `;

    const response = await request.get("/api/library/cards", {
      params: { scope: "library", q: key },
    });
    expect(response.ok()).toBeTruthy();
    const page = await response.json();
    expect(page.total).toBe(3);
    expect(
      page.items.map((item: { title: string }) => item.title),
    ).not.toContain(`${key} scratch`);
    expect(page.tagCounts).toEqual(
      expect.arrayContaining([
        { tag: "alpha", count: 2 },
        { tag: "beta", count: 1 },
      ]),
    );
    expect(page.tagCounts).not.toEqual(
      expect.arrayContaining([{ tag: "scratch", count: 1 }]),
    );
    expect(page.untaggedCount).toBe(1);

    const selected = await request.get("/api/library/cards", {
      params: { scope: "library", q: key, tag: "alpha" },
    });
    expect((await selected.json()).tagCounts).toEqual(page.tagCounts);

    const scratch = await request.get("/api/library/scratch", {
      params: { q: key },
    });
    expect(scratch.ok()).toBeTruthy();
    expect(
      (await scratch.json()).items.map((item: { title: string }) => item.title),
    ).toContain(`${key} scratch`);
  } finally {
    await sql`DELETE FROM content_items WHERE title LIKE ${key + "%"}`;
    await sql.end();
  }
});
