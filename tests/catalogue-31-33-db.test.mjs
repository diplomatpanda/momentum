import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";
import { withDisposableDatabase } from "./disposable-database.mjs";

const canUseDatabase = Boolean(process.env.TEST_DATABASE_URL);
const makeJiti = () =>
  createJiti(fileURLToPath(import.meta.url), {
    moduleCache: false,
    alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
  });

test(
  "31 memories return date years, matching passages, associations, and repairable tags",
  { skip: !canUseDatabase, timeout: 90_000 },
  () =>
    withDisposableDatabase("catalogue_31_memories", async ({ sql, url }) => {
      const previous = process.env.DATABASE_URL;
      process.env.DATABASE_URL = url;
      try {
        const memory = await makeJiti().import("../lib/db/memory.ts");
        const library = await makeJiti().import("../lib/db/library.ts");
        const projectId = randomUUID();
        const personId = randomUUID();
        const datedId = randomUUID();
        const undatedId = randomUUID();
        const now = new Date("2026-05-15T12:00:00Z");
        await sql`INSERT INTO projects
          (id,request_id,name,state,created_at,updated_at)
          VALUES (${projectId},${randomUUID()},'Garden project','active',${now},${now})`;
        await sql`INSERT INTO people
          (id,request_id,display_name,normalized_display_name,created_at,updated_at)
          VALUES (${personId},${randomUUID()},'Ada Garden','ada garden',${now},${now})`;
        const body = `A long garden memory with enough surrounding text to make the matching passage useful. ${"Details about the garden visit and the people there. ".repeat(12)} garden.`;
        await sql`INSERT INTO content_items
          (id,request_id,kind,title,body,tags,captured_at,created_at,updated_at)
          VALUES (${datedId},${randomUUID()},'Note','Garden visit',${body},${sql.array(
            ["memory", "memory/date/2026-05-10"],
          )},${now},${now},${now})`;
        await sql`INSERT INTO content_items
          (id,request_id,kind,title,body,tags,captured_at,created_at,updated_at)
          VALUES (${undatedId},${randomUUID()},'Note','Undated memory','A garden note',${sql.array(
            ["memory"],
          )},${now},${now},${now})`;
        await sql`INSERT INTO project_library_items(project_id,item_id)
          VALUES (${projectId},${datedId})`;
        await sql`INSERT INTO person_relationships
          (id,request_id,person_id,library_item_id,created_at,updated_at)
          VALUES (${randomUUID()},${randomUUID()},${personId},${datedId},${now},${now})`;

        const found = await memory.retrieveMemories({ q: "garden" });
        const dated = found.items.find(({ id }) => id === datedId);
        const undated = found.items.find(({ id }) => id === undatedId);
        assert.ok(dated);
        assert.equal(dated.memoryDate, "2026-05-10");
        assert.match(dated.matchingPassage, /garden/i);
        assert.deepEqual(dated.relatedProjects, [
          { id: projectId, name: "Garden project" },
        ]);
        assert.deepEqual(dated.relatedPeople, [
          { id: personId, name: "Ada Garden" },
        ]);
        assert.equal(undated.memoryDate, null);
        assert.ok(found.years.includes(2026));

        const repaired = await library.updateContentItem(undatedId, {
          version: 1,
          title: "Undated memory",
          body: "A garden note",
          context: null,
          tags: ["memory", "memory/date/2026-05-11"],
        });
        assert.equal(repaired?.conflict, false);
        const afterRepair = await memory.retrieveMemories({});
        assert.equal(
          afterRepair.items.find(({ id }) => id === undatedId)?.memoryDate,
          "2026-05-11",
        );
      } finally {
        if (previous === undefined) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = previous;
      }
    }),
);
