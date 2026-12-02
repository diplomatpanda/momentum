import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { isLocalTestTarget } from "./local-test-target";

test("subtype counts cover all matching pages, including overlapping and legacy subtypes", async ({
  request,
  baseURL,
}, testInfo) => {
  const database = process.env.TEST_DATABASE_URL;
  test.skip(
    !isLocalTestTarget(baseURL) ||
      !database ||
      database !== process.env.DATABASE_URL ||
      testInfo.project.name !== "desktop",
    "Use a disposable local DB and run this API check once.",
  );

  const sql = postgres(database!, { max: 1 });
  const query = crypto.randomUUID();
  const rows = [
    ...Array.from({ length: 26 }, (_, index) => ({
      kind: "Note",
      tags: ["scope", "subtype:resource", "type:journal"],
      status: "active",
      title: `${query} note ${index}`,
    })),
    { kind: "Link", tags: ["scope", "memory"], status: "active", title: query },
    {
      kind: "Note",
      tags: ["scope", "subtype:reference"],
      status: "archived",
      title: query,
    },
    {
      kind: "Note",
      tags: ["subtype:reference"],
      status: "active",
      title: query,
    },
  ];
  try {
    await sql`
      INSERT INTO content_items (id, owner_key, request_id, kind, title, body, tags, status, archived_at, captured_at, created_at, updated_at)
      SELECT gen_random_uuid(), 'local', gen_random_uuid(), row.kind, row.title,
             row.title, row.tags, row.status, CASE WHEN row.status='archived' THEN now() END, now(), now(), now()
      FROM jsonb_to_recordset(${sql.json(rows)}::jsonb)
        AS row(kind text, title text, tags text[], status text)
    `;
    const active = await request.get("/api/library/cards", {
      params: { q: query, tag: "scope" },
    });
    expect(active.ok()).toBeTruthy();
    const firstPage = await active.json();
    expect(firstPage.items).toHaveLength(25);
    expect(firstPage.total).toBe(27);
    expect(firstPage.subtypeCounts).toMatchObject({
      resource: 26,
      journal: 26,
      link: 1,
      memory: 1,
      reference: 0,
    });

    const next = await request.get("/api/library/cards", {
      params: { q: query, tag: "scope", cursor: firstPage.nextCursor },
    });
    expect(next.ok()).toBeTruthy();
    expect(await next.json()).not.toHaveProperty("subtypeCounts");

    const selected = await request.get("/api/library/cards", {
      params: { q: query, tag: "scope", subtype: "memory" },
    });
    expect(selected.ok()).toBeTruthy();
    expect(await selected.json()).toMatchObject({
      total: 1,
      subtypeCounts: firstPage.subtypeCounts,
    });

    const archived = await request.get("/api/library/cards", {
      params: { q: query, tag: "scope", status: "archived", kind: "note" },
    });
    expect(archived.ok()).toBeTruthy();
    expect(await archived.json()).toMatchObject({
      total: 1,
      subtypeCounts: { resource: 0, link: 0, reference: 1 },
    });

    const unfiled = await request.get("/api/library/cards", {
      params: { q: query, unfiled: "true" },
    });
    expect(unfiled.ok()).toBeTruthy();
    expect(await unfiled.json()).toMatchObject({
      total: 0,
      subtypeCounts: {
        resource: 0,
        journal: 0,
        link: 0,
        memory: 0,
        reference: 0,
      },
    });
  } finally {
    await sql`DELETE FROM content_items WHERE owner_key='local' AND title LIKE ${query + "%"}`;
    await sql.end();
  }
});
