import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { withDisposableDatabase } from "./disposable-database.mjs";

const canUseDatabase = Boolean(process.env.TEST_DATABASE_URL);

test("0027 readiness and held-order markers are exact", async () => {
  const readiness = await readFile(
    new URL("../app/ready/route.ts", import.meta.url),
    "utf8",
  );
  const recovery = await readFile(
    new URL(
      "../docs/planning/m13-03-portfolio-recovery-profile.md",
      import.meta.url,
    ),
    "utf8",
  );
  const migrationFiles = await readdir(
    new URL("../migrations/", import.meta.url),
  );

  const required = readiness.match(
    /const requiredMigrations = \[([\s\S]+?)\];/u,
  );
  assert.ok(required, "Readiness declares a migration ledger");
  const requiredIds = Array.from(
    required[1].matchAll(/["']([^"']+)["']/gu),
    (match) => match[1],
  );
  const activeMigrations = migrationFiles
    .filter((file) => file.endsWith(".sql"))
    .map((file) => file.slice(0, -4));
  assert.deepEqual(requiredIds.sort(), activeMigrations.sort());
  assert.match(readiness, /migration\.length !== requiredMigrations\.length/u);
  for (const field of [
    "priority",
    "target_start_date",
    "target_end_date",
    "portfolio_batch_receipts",
    "quest_events",
    "habits",
    "habit_check_ins",
  ])
    assert.match(readiness, new RegExp(field));
  assert.match(recovery, /0027_portfolio/);
  for (const predecessor of ["0024", "0025", "0026"])
    assert.equal(recovery.includes(`\`${predecessor}\``), true);
  assert.ok(migrationFiles.includes("0027_portfolio.sql"));
});

test(
  "0027 storage lifecycle keeps portfolio fields, receipts and quest history owner-scoped",
  { skip: !canUseDatabase },
  async () => {
    await withDisposableDatabase("momentum_m13_portfolio", async ({ sql }) => {
      const projectId = randomUUID();
      const questId = randomUUID();
      const receiptId = randomUUID();
      const eventId = randomUUID();
      const now = new Date("2026-11-23T12:00:00Z");

      const [migration] = await sql`
        SELECT count(*)::int AS count
        FROM schema_migrations
        WHERE id IN ('0023_workspace_templates', '0027_portfolio')
      `;
      assert.equal(migration.count, 2);

      const columns = await sql`
        SELECT table_name, column_name
        FROM information_schema.columns
        WHERE table_name IN ('projects', 'quests')
          AND column_name IN ('priority', 'target_start_date', 'target_end_date')
        ORDER BY table_name, column_name
      `;
      assert.deepEqual(
        columns.map((row) => `${row.table_name}.${row.column_name}`),
        [
          "projects.priority",
          "projects.target_end_date",
          "projects.target_start_date",
          "quests.priority",
          "quests.target_end_date",
          "quests.target_start_date",
        ],
      );

      const [indexes] = await sql`
        SELECT
          to_regclass('projects_owner_id_uq') IS NOT NULL AS project_owner_id_index,
          to_regclass('quests_owner_id_uq') IS NOT NULL AS quest_owner_id_index
      `;
      assert.equal(indexes.project_owner_id_index, true);
      assert.equal(indexes.quest_owner_id_index, true);

      const redundantConstraints = await sql`
        SELECT conname
        FROM pg_constraint
        WHERE conname IN ('projects_owner_id_key', 'quests_owner_id_key')
      `;
      assert.equal(redundantConstraints.length, 0);

      await sql`
        INSERT INTO projects (id, request_id, name, created_at, updated_at)
        VALUES (${projectId}, ${randomUUID()}, 'Portfolio storage project', ${now}, ${now})
      `;
      await sql`
        INSERT INTO quests (id, request_id, project_id, title, created_at, updated_at)
        VALUES (${questId}, ${randomUUID()}, ${projectId}, 'Portfolio storage quest', ${now}, ${now})
      `;
      await sql`
        INSERT INTO portfolio_batch_receipts
          (owner_key, request_id, fingerprint, http_status, result_json)
        VALUES
          ('local', ${receiptId}, ${"a".repeat(64)}, 200, ${sql.json({ outcome: "applied" })})
      `;
      await sql`
        INSERT INTO quest_events
          (id, owner_key, quest_id, sequence, event_type, payload, request_id)
        VALUES
          (${eventId}, 'local', ${questId}, 1, 'quest_created', ${sql.json({ source: "fixture" })}, ${receiptId})
      `;
      await assert.rejects(
        sql`
          INSERT INTO quest_events
            (id, owner_key, quest_id, sequence, event_type, payload)
          VALUES
            (${randomUUID()}, 'foreign', ${questId}, 2, 'quest_updated', ${sql.json({})})
        `,
        { code: "23514", constraint_name: "quest_events_owner_key_check" },
      );
      const foreignQuestId = randomUUID();
      await sql`
        INSERT INTO quests (id, owner_key, request_id, title, created_at, updated_at)
        VALUES (${foreignQuestId}, 'foreign', ${randomUUID()}, 'Foreign portfolio quest', ${now}, ${now})
      `;
      await assert.rejects(
        sql`
          INSERT INTO quest_events (id, owner_key, quest_id, sequence, event_type, payload)
          VALUES (${randomUUID()}, 'local', ${foreignQuestId}, 1, 'quest_created', '{}'::jsonb)
        `,
        { code: "23503", constraint_name: "quest_events_owner_quest_fk" },
      );
      await assert.rejects(
        sql`
          INSERT INTO portfolio_batch_receipts
            (owner_key, request_id, fingerprint, http_status, result_json)
          VALUES
            ('local', ${receiptId}, ${"b".repeat(64)}, 409, ${sql.json({ outcome: "conflict" })})
        `,
        { code: "23505" },
      );

      await sql`DELETE FROM quests WHERE id=${questId}`;
      const [eventCount] = await sql`
        SELECT count(*)::int AS count FROM quest_events WHERE id=${eventId}
      `;
      assert.equal(eventCount.count, 0);
      const [receipt] = await sql`
        SELECT request_id, http_status FROM portfolio_batch_receipts WHERE request_id=${receiptId}
      `;
      assert.deepEqual(receipt, { request_id: receiptId, http_status: 200 });
      await sql`DELETE FROM projects WHERE id=${projectId}`;
    });
  },
);
