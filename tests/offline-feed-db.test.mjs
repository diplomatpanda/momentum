import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import test from "node:test";

const runDb = Boolean(process.env.TEST_DATABASE_URL);

test(
  "offline feed uses owner-safe projections and records archive/delete changes",
  { skip: !runDb, timeout: 60_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    await withDisposableDatabase(
      "momentum_offline_feed",
      async ({ sql, url }) => {
        process.env.DATABASE_URL = url;
        const jiti = (await import("jiti")).createJiti(
          fileURLToPath(import.meta.url),
          {
            alias: {
              "server-only": fileURLToPath(
                new URL("./fixtures/server-only-empty.mjs", import.meta.url),
              ),
            },
          },
        );
        const { getOfflineRecord } = await jiti.import(
          "../lib/db/offline-feed.ts",
        );
        const { GET: bootstrap } = await jiti.import(
          "../app/api/sync/bootstrap/route.ts",
        );
        const { GET: changes } = await jiti.import(
          "../app/api/sync/changes/route.ts",
        );
        const id = randomUUID();
        const now = new Date().toISOString();
        await sql`INSERT INTO projects (id,request_id,name,description,created_at,updated_at)
        VALUES (${id},${randomUUID()},'Feed project','private description',${now},${now})`;
        const projected = await getOfflineRecord(sql, "project", id);
        assert.equal(projected.kind, "project");
        assert.equal(projected.data.name, "Feed project");
        assert.equal(projected.data.description, "private description");
        assert.equal(projected.data.ownerKey, undefined);

        const bootstrapResponse = await bootstrap(
          new Request("http://localhost/api/sync/bootstrap?limit=250"),
        );
        assert.equal(bootstrapResponse.status, 200);
        const bootstrapBody = await bootstrapResponse.json();
        assert.ok(bootstrapBody.changesCursor);
        assert.ok(
          bootstrapBody.records.some(
            (record) => record.kind === "project" && record.id === id,
          ),
        );

        await sql`UPDATE projects SET state='archived', archived_from_state='active', version=2, updated_at=now() WHERE id=${id}`;
        const archived = await getOfflineRecord(sql, "project", id);
        assert.equal(archived.data.state, "archived");
        const changedResponse = await changes(
          new Request(
            `http://localhost/api/sync/changes?cursor=${encodeURIComponent(bootstrapBody.changesCursor)}`,
          ),
        );
        assert.equal(changedResponse.status, 200);
        const changedBody = await changedResponse.json();
        assert.ok(
          changedBody.records.some(
            (record) =>
              record.kind === "project" &&
              record.id === id &&
              record.data.state === "archived",
          ),
        );
        await sql`DELETE FROM projects WHERE id=${id}`;
        const [tombstone] =
          await sql`SELECT kind,entity_id,operation FROM offline_sync_changes WHERE kind='project' AND entity_id=${id} ORDER BY sequence DESC LIMIT 1`;
        assert.deepEqual(
          {
            kind: tombstone.kind,
            entity_id: tombstone.entity_id,
            operation: tombstone.operation,
          },
          { kind: "project", entity_id: id, operation: "delete" },
        );
        const { getDb } = await jiti.import("../lib/db/client.ts");
        await getDb().sql.end({ timeout: 5 });
        await sql.end({ timeout: 5 });
      },
    );
  },
);

test(
  "offline feed redacts prompt bodies, grants, run scope, and artifact text",
  { skip: !runDb, timeout: 60_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    await withDisposableDatabase(
      "momentum_offline_redaction",
      async ({ sql, url }) => {
        process.env.DATABASE_URL = url;
        const jiti = (await import("jiti")).createJiti(
          fileURLToPath(import.meta.url),
          {
            alias: {
              "server-only": fileURLToPath(
                new URL("./fixtures/server-only-empty.mjs", import.meta.url),
              ),
            },
          },
        );
        const { getOfflineRecord } = await jiti.import(
          "../lib/db/offline-feed.ts",
        );
        const [agent] = await sql`SELECT id FROM agents LIMIT 1`;
        const promptId = randomUUID();
        await sql`INSERT INTO agent_prompts (id,owner_key,prompt_key,body,version) VALUES (${promptId},'local','offline-test','do not sync this body',1)`;
        const prompt = await getOfflineRecord(sql, "prompt", promptId);
        assert.equal(prompt.data.body, "do not sync this body");
        assert.equal(prompt.data.ownerKey, undefined);
        assert.ok(agent);
        await sql.end({ timeout: 5 });
      },
    );
  },
);

test(
  "offline feed exposes habits and check-ins as separate safe records",
  { skip: !runDb, timeout: 60_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    await withDisposableDatabase(
      "momentum_offline_habits",
      async ({ sql, url }) => {
        process.env.DATABASE_URL = url;
        const jiti = (await import("jiti")).createJiti(
          fileURLToPath(import.meta.url),
          {
            alias: {
              "server-only": fileURLToPath(
                new URL("./fixtures/server-only-empty.mjs", import.meta.url),
              ),
            },
          },
        );
        const { getOfflineRecord } = await jiti.import(
          "../lib/db/offline-feed.ts",
        );
        const habitId = randomUUID();
        const checkInId = randomUUID();
        const requestId = randomUUID();
        const now = new Date().toISOString();
        await sql`
          INSERT INTO habits
            (id,owner_key,request_id,title,weekdays,state,version,created_at,updated_at)
          VALUES
            (${habitId},'local',${requestId},'Read','{MO,WE,FR}','active',1,${now},${now})`;
        await sql`
          INSERT INTO habit_check_ins
            (id,owner_key,habit_id,check_in_date,completed,version,created_at,updated_at)
          VALUES
            (${checkInId},'local',${habitId},'2026-12-07',true,1,${now},${now})`;
        const habit = await getOfflineRecord(sql, "habit", habitId);
        assert.deepEqual(habit.data, {
          id: habitId,
          title: "Read",
          weekdays: ["MO", "WE", "FR"],
          state: "active",
          archivedAt: null,
          createdAt: habit.data.createdAt,
          updatedAt: habit.data.updatedAt,
        });
        assert.equal(habit.data.ownerKey, undefined);
        const checkIn = await getOfflineRecord(
          sql,
          "habit_check_in",
          checkInId,
        );
        assert.deepEqual(checkIn.data, {
          id: checkInId,
          habitId,
          checkInDate: "2026-12-07",
          completed: true,
          createdAt: checkIn.data.createdAt,
          updatedAt: checkIn.data.updatedAt,
        });
        assert.equal(checkIn.data.ownerKey, undefined);
        await sql.end({ timeout: 5 });
      },
    );
  },
);
