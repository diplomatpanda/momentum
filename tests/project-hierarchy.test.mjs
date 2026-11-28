import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { createJiti } from "jiti";
import { createDisposableDatabase } from "./disposable-database.mjs";

const root = new URL("../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");

test("project hierarchy migration defines owner-scoped areas and cycle guard", async () => {
  const sql = await read("migrations/0048_project_hierarchy.sql");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS project_areas/);
  assert.match(sql, /parent_project_id UUID/);
  assert.match(sql, /area_id UUID/);
  assert.match(sql, /WITH RECURSIVE ancestors/);
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /CREATE TRIGGER projects_no_cycle/);
});

test("HQ importer owns hierarchy writes outside the reviewed pilot ledger", async () => {
  const source = await read("scripts/vault/hq-apply.mjs");
  assert.match(source, /project_areas/);
  assert.match(source, /parent_project_id/);
  assert.match(source, /area_id/);
});

test("weekly add button exposes the shared work kinds", async () => {
  const source = await read("components/weekly-add-button.tsx");
  assert.match(source, /kind: "task" \| "quest" \| "review"/);
  assert.match(source, /export function WeeklyAddButton/);
});

test(
  "database hierarchy resolves inherited areas and project subtree work",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const database = await createDisposableDatabase(
      "momentum_project_hierarchy",
    );
    const original = process.env.DATABASE_URL;
    process.env.DATABASE_URL = database.url;
    const ids = Array.from({ length: 7 }, () => randomUUID());
    const [area, root, child, leaf, task, group, secondTask] = ids;
    try {
      await database.sql`INSERT INTO project_areas (id,request_id,name,created_at,updated_at) VALUES (${area},${randomUUID()},'Studio',now(),now())`;
      await database.sql`INSERT INTO projects (id,request_id,name,description,state,area_id,created_at,updated_at) VALUES (${root},${randomUUID()},'Root','','active',${area},now(),now())`;
      await database.sql`INSERT INTO projects (id,request_id,name,description,state,parent_project_id,created_at,updated_at) VALUES (${child},${randomUUID()},'Child','','active',${root},now(),now())`;
      await database.sql`INSERT INTO projects (id,request_id,name,description,state,parent_project_id,created_at,updated_at) VALUES (${leaf},${randomUUID()},'Leaf','','active',${child},now(),now())`;
      await database.sql`INSERT INTO quests (id,request_id,project_id,title,created_at,updated_at) VALUES (${task},${randomUUID()},${leaf},'Task',now(),now()),(${secondTask},${randomUUID()},${child},'Second task',now(),now())`;
      await database.sql`INSERT INTO quest_groups (id,request_id,project_id,title,created_at,updated_at) VALUES (${group},${randomUUID()},${leaf},'Quest group',now(),now())`;

      const jiti = createJiti(import.meta.url, {
        alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
      });
      const workspace = await jiti.import("../lib/db/workspace.ts");
      const childProject = (await workspace.getProjectOverview(child)).project;
      assert.equal(childProject.areaId, area);
      assert.equal(childProject.directAreaId, null);
      assert.equal(childProject.inheritedArea, true);
      assert.deepEqual(
        childProject.breadcrumbs.map((item) => item.id),
        [root],
      );
      const rootView = await workspace.getProjectOverview(root);
      assert.deepEqual(
        rootView.subtreeQuests.map((item) => item.id).sort(),
        [task, secondTask].sort(),
      );
      assert.deepEqual(
        rootView.subtreeGroups.map((item) => item.id),
        [group],
      );
      const areaView = await workspace.getProjectArea(area);
      assert.deepEqual(
        areaView.subtreeQuests.map((item) => item.id).sort(),
        [task, secondTask].sort(),
      );
      assert.deepEqual(
        areaView.subtreeGroups.map((item) => item.id),
        [group],
      );
    } finally {
      if (original === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = original;
      await database.close();
    }
  },
);

test(
  "database hierarchy rejects self, ancestor and competing cycle moves",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const database = await createDisposableDatabase("momentum_project_cycles");
    const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
    try {
      for (const [id, name, parent] of [
        [a, "A", null],
        [b, "B", a],
        [c, "C", b],
      ]) {
        await database.sql`INSERT INTO projects (id,request_id,name,description,state,parent_project_id,created_at,updated_at) VALUES (${id},${randomUUID()},${name},'','idea',${parent},now(),now())`;
      }
      await assert.rejects(
        () =>
          database.sql`UPDATE projects SET parent_project_id=${c} WHERE id=${a}`,
        /cycle|parent/i,
      );
      await assert.rejects(
        () =>
          database.sql`UPDATE projects SET parent_project_id=${b} WHERE id=${b}`,
        /own parent|cycle|parent/i,
      );

      const outcomes = await Promise.allSettled([
        database.sql.begin(
          async (tx) =>
            tx`UPDATE projects SET parent_project_id=${c} WHERE id=${a}`,
        ),
        database.sql.begin(
          async (tx) =>
            tx`UPDATE projects SET parent_project_id=${a} WHERE id=${c}`,
        ),
      ]);
      assert.ok(outcomes.some((result) => result.status === "rejected"));
      const rows =
        await database.sql`WITH RECURSIVE walk(id, parent_project_id, visited) AS (SELECT id,parent_project_id,ARRAY[id] FROM projects WHERE id=${a} UNION ALL SELECT p.id,p.parent_project_id,w.visited||p.id FROM projects p JOIN walk w ON p.id=w.parent_project_id WHERE NOT p.id=ANY(w.visited)) SELECT id FROM walk`;
      assert.ok(rows.length <= 3);
    } finally {
      await database.close();
    }
  },
);
