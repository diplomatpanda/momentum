import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createJiti } from "jiti";
import { createDisposableDatabase } from "./disposable-database.mjs";

test(
  "expanded work shows its area, ancestor path and unique active notes",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const db = await createDisposableDatabase("momentum_weekly_context");
    const original = process.env.DATABASE_URL;
    process.env.DATABASE_URL = db.url;
    const sql = db.sql;
    try {
      const [area, parent, child, task, group, note, archived] = Array.from(
        { length: 7 },
        () => randomUUID(),
      );
      await sql`INSERT INTO project_areas(id,request_id,name,created_at,updated_at) VALUES (${area},${randomUUID()},'Design',now(),now())`;
      await sql`INSERT INTO projects(id,request_id,name,description,state,area_id,created_at,updated_at) VALUES (${parent},${randomUUID()},'Parent','','idea',${area},now(),now())`;
      await sql`INSERT INTO projects(id,request_id,name,description,state,parent_project_id,created_at,updated_at) VALUES (${child},${randomUUID()},'Child','','idea',${parent},now(),now())`;
      for (const [id, status] of [
        [note, "active"],
        [archived, "archived"],
      ])
        await sql`INSERT INTO content_items(id,request_id,kind,title,body,status,captured_at,created_at,updated_at) VALUES (${id},${randomUUID()},'Note','Reference','Reference',${status},now(),now(),now())`;
      await sql`INSERT INTO quests(id,request_id,project_id,title,notes,status,source_item_id,created_at,updated_at) VALUES (${task},${randomUUID()},${child},'Task','','ready',${note},now(),now())`;
      await sql`INSERT INTO quest_groups(id,request_id,project_id,title,created_at,updated_at) VALUES (${group},${randomUUID()},${child},'Quest',now(),now())`;
      await sql`INSERT INTO project_library_items(project_id,item_id) VALUES (${child},${note}),(${child},${archived})`;
      const jiti = createJiti(import.meta.url, {
        alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
      });
      const { getWeeklyWorkContext } = await jiti.import(
        "../lib/db/weekly-context.ts",
      );
      const result = await getWeeklyWorkContext("task", task);
      assert.deepEqual(result.area, { id: area, name: "Design" });
      assert.deepEqual(
        result.projects.map((p) => p.id),
        [parent, child],
      );
      assert.deepEqual(result.notes, [
        { id: note, title: "Reference", source: true },
      ]);
      assert.deepEqual((await getWeeklyWorkContext("quest", group)).notes, [
        { id: note, title: "Reference", source: false },
      ]);
      assert.equal(await getWeeklyWorkContext("task", randomUUID()), null);
    } finally {
      if (original === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = original;
      await db.close();
    }
  },
);
