import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MIGRATIONS = join(ROOT, "migrations");

function databaseUrl(base, database) {
  const parsed = new URL(base);
  parsed.pathname = `/${database}`;
  parsed.search = "";
  return parsed.toString();
}

function quoteIdentifier(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function nativeClient(name) {
  const result = spawnSync(name, ["--version"], {
    encoding: "utf8",
    windowsHide: true,
  });
  return result.status === 0 ? name : null;
}

async function applyMigrations(sql, through) {
  await sql.unsafe(
    "CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())",
  );
  const files = (await readdir(MIGRATIONS))
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .filter((file) => file.slice(0, 4) <= through);
  for (const file of files) {
    const id = file.slice(0, -4);
    const applied = await sql`SELECT 1 FROM schema_migrations WHERE id=${id}`;
    if (applied.length) continue;
    const source = await readFile(join(MIGRATIONS, file), "utf8");
    await sql.begin(async (tx) => {
      await tx.unsafe(source);
      await tx`INSERT INTO schema_migrations (id) VALUES (${id})`;
    });
  }
}

async function seedLegacy(sql) {
  const projectId = randomUUID();
  const otherProjectId = randomUUID();
  const rootId = randomUUID();
  const childId = randomUUID();
  const nestedId = randomUUID();
  const now = new Date().toISOString();
  await sql.begin(async (tx) => {
    await tx`
      INSERT INTO projects
        (id, owner_key, request_id, name, created_at, updated_at)
      VALUES
        (${projectId}, 'local', ${randomUUID()}, 'Legacy task project', ${now}, ${now}),
        (${otherProjectId}, 'local', ${randomUUID()}, 'External task project', ${now}, ${now})
    `;
    await tx`
      INSERT INTO quests
        (id, owner_key, request_id, project_id, title, created_at, updated_at)
      VALUES
        (${rootId}, 'local', ${randomUUID()}, ${projectId}, 'Root task', ${now}, ${now}),
        (${childId}, 'local', ${randomUUID()}, ${projectId}, 'Child task', ${now}, ${now}),
        (${nestedId}, 'local', ${randomUUID()}, ${projectId}, 'Nested task', ${now}, ${now})
    `;
    await tx`
      UPDATE quests
      SET parent_quest_id = ${rootId}
      WHERE id=${childId}
    `;
    await tx`
      UPDATE quests
      SET parent_quest_id = ${childId}
      WHERE id=${nestedId}
    `;
    await tx`
      INSERT INTO quest_prerequisites
        (id, owner_key, request_id, project_id, quest_id, prerequisite_quest_id, created_at)
      VALUES
        (${randomUUID()}, 'local', ${randomUUID()}, ${projectId}, ${childId}, ${rootId}, ${now})
    `;
    await tx`
      INSERT INTO weekly_weeks (owner_key, week_start, version)
      VALUES ('local', '2026-11-23', 1)
    `;
    await tx`
      INSERT INTO weekly_quest_memberships
        (owner_key, week_start, quest_id, position)
      VALUES ('local', '2026-11-23', ${rootId}, 0)
    `;
  });
  return { projectId, otherProjectId, rootId, childId, nestedId };
}

async function snapshot(sql) {
  const [groups, tasks, weekly, prerequisites] = await Promise.all([
    sql`SELECT id, owner_key, project_id, title, legacy_root_task_id, version
        FROM quest_groups WHERE owner_key='local' ORDER BY id`,
    sql`SELECT id, owner_key, project_id, title, parent_quest_id, quest_group_id
        FROM quests WHERE owner_key='local' ORDER BY id`,
    sql`SELECT owner_key, week_start, quest_id, quest_group_id, position
        FROM weekly_quest_memberships WHERE owner_key='local' ORDER BY position`,
    sql`SELECT id, owner_key, project_id, quest_id, prerequisite_quest_id, version,
          removed_at, remove_request_id
        FROM quest_prerequisites WHERE owner_key='local' ORDER BY id`,
  ]);
  return { groups, tasks, weekly, prerequisites };
}

test("0045-0047 preserve legacy tasks and restore mixed task state", async (t) => {
  const baseUrl = process.env.TEST_DATABASE_URL;
  if (!baseUrl) {
    t.skip("TEST_DATABASE_URL is required for migration verification");
    return;
  }
  const control = postgres(baseUrl, {
    max: 1,
    prepare: false,
    connect_timeout: 5,
    onnotice: () => {},
  });
  const database = `momentum_tasks_${Date.now()}_${randomUUID().slice(0, 8)}`;
  let source;
  let destination;
  try {
    await control.unsafe(`CREATE DATABASE ${quoteIdentifier(database)}`);
    source = postgres(databaseUrl(baseUrl, database), {
      max: 1,
      prepare: false,
      connect_timeout: 5,
      onnotice: () => {},
    });
    await applyMigrations(source, "0044");
    const legacy = await seedLegacy(source);
    await applyMigrations(source, "0047");

    const [group] = await source`
      SELECT id, legacy_root_task_id FROM quest_groups
      WHERE owner_key='local' AND legacy_root_task_id=${legacy.rootId}
    `;
    assert.ok(group, "legacy root receives a quest group");
    assert.equal(String(group.legacy_root_task_id), legacy.rootId);
    const grouped = await source`
      SELECT id, quest_group_id FROM quests
      WHERE id = ANY(${source.array(
        [legacy.rootId, legacy.childId, legacy.nestedId],
        2950,
      )}::uuid[])
    `;
    assert.equal(grouped.length, 3);
    assert.ok(
      grouped.every((row) => String(row.quest_group_id) === String(group.id)),
    );

    const externalTaskId = randomUUID();
    const now = new Date().toISOString();
    await source`
      INSERT INTO quests
        (id, owner_key, request_id, project_id, title, created_at, updated_at)
      VALUES
        (${externalTaskId}, 'local', ${randomUUID()}, ${legacy.otherProjectId},
         'Cross-project prerequisite', ${now}, ${now})
    `;
    const edgeId = randomUUID();
    await source`
      INSERT INTO quest_prerequisites
        (id, owner_key, request_id, project_id, quest_id, prerequisite_quest_id, created_at)
      VALUES
        (${edgeId}, 'local', ${randomUUID()}, ${legacy.projectId},
         ${legacy.rootId}, ${externalTaskId}, ${now})
    `;
    await source`
      INSERT INTO weekly_quest_memberships
        (owner_key, week_start, quest_group_id, position)
      VALUES ('local', '2026-11-23', ${group.id}, 1)
    `;
    const before = await snapshot(source);
    assert.equal(before.weekly.length, 2);
    assert.equal(before.prerequisites.length, 2);
    assert.equal(
      String(
        before.prerequisites.find((row) => String(row.id) === edgeId)
          .project_id,
      ),
      legacy.projectId,
    );

    const dumpClient = nativeClient("pg_dump");
    const restoreClient = nativeClient("psql");
    if (!dumpClient || !restoreClient) {
      t.diagnostic(
        "pg_dump/psql are unavailable, so native logical restore was skipped",
      );
      return;
    }
    const dumpPath = join(tmpdir(), `${database}.sql`);
    try {
      const dump = spawnSync(
        dumpClient,
        [
          "--dbname",
          databaseUrl(baseUrl, database),
          "--no-owner",
          "--no-privileges",
          "--file",
          dumpPath,
        ],
        { encoding: "utf8", windowsHide: true },
      );
      assert.equal(dump.status, 0, dump.stderr || "pg_dump failed");
      const destinationName = `${database}_restore`;
      await control.unsafe(
        `CREATE DATABASE ${quoteIdentifier(destinationName)}`,
      );
      destination = postgres(databaseUrl(baseUrl, destinationName), {
        max: 1,
        prepare: false,
        connect_timeout: 5,
        onnotice: () => {},
      });
      const restore = spawnSync(
        restoreClient,
        [
          "--set=ON_ERROR_STOP=1",
          "--dbname",
          databaseUrl(baseUrl, destinationName),
          "--file",
          dumpPath,
        ],
        { encoding: "utf8", windowsHide: true },
      );
      assert.equal(restore.status, 0, restore.stderr || "psql restore failed");
      const after = await snapshot(destination);
      assert.deepEqual(after.groups, before.groups);
      assert.deepEqual(after.tasks, before.tasks);
      assert.deepEqual(after.weekly, before.weekly);
      assert.deepEqual(after.prerequisites, before.prerequisites);
    } finally {
      await rm(dumpPath, { force: true });
    }
  } catch (error) {
    if (error?.code === "ECONNREFUSED" || error?.code === "ENOTFOUND")
      t.skip("disposable PostgreSQL is unavailable");
    else throw error;
  } finally {
    if (destination) await destination.end({ timeout: 5 }).catch(() => {});
    if (source) await source.end({ timeout: 5 }).catch(() => {});
    await control
      .unsafe(
        `DROP DATABASE IF EXISTS ${quoteIdentifier(database + "_restore")}`,
      )
      .catch(() => {});
    await control
      .unsafe(`DROP DATABASE IF EXISTS ${quoteIdentifier(database)}`)
      .catch(() => {});
    await control.end({ timeout: 5 });
  }
});
