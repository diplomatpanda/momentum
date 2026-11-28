import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import postgres from "postgres";
import {
  HQ_MIGRATION_FORMAT,
  applyHqMigration,
  approveHqMigrationPlan,
  rollbackHqMigration,
} from "../scripts/vault/hq-apply.mjs";
import { assertDisposableDestination } from "../scripts/m20-restore.mjs";
import { destinationId } from "../scripts/vault/pilot-destinations.mjs";

const rootUrl =
  process.env.HQ_TEST_DATABASE_URL ?? process.env.TEST_DATABASE_URL;
const connectionAvailable = Boolean(rootUrl);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function migrate(sql) {
  await sql`CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
  const files = await readdir(path.resolve("migrations"));
  for (const file of files.filter((name) => name.endsWith(".sql")).sort()) {
    const id = file.slice(0, -4);
    if ((await sql`SELECT 1 FROM schema_migrations WHERE id=${id}`).length)
      continue;
    await sql.begin(async (tx) => {
      await tx.unsafe(await readFile(path.resolve("migrations", file), "utf8"));
      await tx`INSERT INTO schema_migrations (id) VALUES (${id})`;
    });
  }
}

function planFor(snapshot, checksums, { grouped = true } = {}) {
  const batchId = randomUUID();
  const entries = [
    {
      sourceKey: "area:design",
      sourcePath: "area.md",
      sourceChecksum: checksums.area,
      entryKind: "project-area",
      mapping: { name: "Design" },
    },
    {
      sourceKey: "project:parent",
      sourcePath: "parent.md",
      sourceChecksum: checksums.parent,
      entryKind: "project",
      mapping: {
        name: "Parent",
        state: "idea",
        areaSourceKey: "area:design",
        sourceNoteKey: "note:brief",
      },
    },
    {
      sourceKey: "project:child",
      sourcePath: "child.md",
      sourceChecksum: checksums.child,
      entryKind: "project",
      mapping: {
        name: "Child",
        state: "active",
        parentSourceKey: "project:parent",
        areaSourceKey: "area:design",
        sourceNoteKey: "note:brief",
      },
    },
    {
      sourceKey: "group:launch",
      sourcePath: "group.md",
      sourceChecksum: checksums.group,
      entryKind: "quest-group",
      mapping: { title: "Launch", projectSourceKey: "project:child" },
    },
    {
      sourceKey: "note:brief",
      sourcePath: "brief.md",
      sourceChecksum: checksums.note,
      entryKind: "note",
      mapping: { title: "Brief", tags: ["subtype:resource"] },
    },
    {
      sourceKey: "task:prep",
      sourcePath: "task.md",
      sourceChecksum: checksums.task,
      entryKind: "quest",
      mapping: {
        title: "Prepare",
        status: "done",
        projectSourceKey: "project:child",
        groupSourceKey: "group:launch",
        sourceNoteKey: "note:brief",
      },
    },
    {
      sourceKey: "task:ship",
      sourcePath: "task.md",
      sourceChecksum: checksums.task,
      entryKind: "quest",
      mapping: {
        title: "Ship",
        status: "ready",
        projectSourceKey: "project:child",
        groupSourceKey: "group:launch",
        sourceNoteKey: "note:brief",
        prerequisiteSourceKeys: ["task:prep"],
      },
    },
    {
      sourceKey: "review:tool",
      sourcePath: "group.md",
      sourceChecksum: checksums.group,
      entryKind: "review",
      mapping: { title: "Review tool", body: "Review tool" },
    },
  ];
  const selected = grouped
    ? entries
    : entries
        .filter((entry) => entry.entryKind !== "quest-group")
        .map((entry) => {
          if (entry.entryKind !== "quest") return entry;
          const mapping = { ...entry.mapping };
          delete mapping.groupSourceKey;
          return { ...entry, mapping };
        });
  return approveHqMigrationPlan({
    format: HQ_MIGRATION_FORMAT,
    version: 1,
    status: "preview",
    writerAuthorized: false,
    batchId,
    contract: {
      sourceFingerprint: "a".repeat(64),
      manifestChecksum: "b".repeat(64),
      planChecksum: "0".repeat(64),
      batchId,
    },
    entries: selected,
  });
}

function laterGroupingPlan(checksums) {
  const base = planFor(null, checksums, { grouped: false });
  const grouped = planFor(null, checksums);
  const byKey = new Map(
    grouped.entries.map((entry) => [entry.sourceKey, entry]),
  );
  const selected = [
    "project:parent",
    "project:child",
    "task:prep",
    "task:ship",
    "group:launch",
  ].map((key) => {
    const source = (
      key === "group:launch"
        ? byKey
        : new Map(base.entries.map((entry) => [entry.sourceKey, entry]))
    ).get(key);
    return {
      ...source,
      decision: key === "group:launch" ? "reuse" : "reuse",
      mapping: key.startsWith("task:")
        ? { ...source.mapping, groupSourceKey: "group:launch" }
        : source.mapping,
    };
  });
  const batchId = randomUUID();
  return approveHqMigrationPlan({
    ...base,
    batchId,
    entries: selected,
    contract: { ...base.contract, batchId, planChecksum: "0".repeat(64) },
  });
}

test(
  "HQ writer applies, replays, and protects owner edits",
  { skip: !connectionAvailable },
  async (t) => {
    const admin = postgres(rootUrl, { max: 1, prepare: false });
    const database = `momentum_m20_hq_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
    await admin.unsafe(`CREATE DATABASE "${database}"`);
    const targetUrl = new URL(rootUrl);
    targetUrl.pathname = `/${database}`;
    const sql = postgres(String(targetUrl), { max: 1, prepare: false });
    const snapshot = path.join(
      tmpdir(),
      `momentum-hq-migration-${randomUUID()}`,
    );
    await mkdir(snapshot, { recursive: true });
    t.after(async () => {
      await sql.end({ timeout: 5 });
      await admin.unsafe(`DROP DATABASE "${database}" WITH (FORCE)`);
      await admin.end({ timeout: 5 });
      await rm(snapshot, { recursive: true, force: true });
    });
    await migrate(sql);
    const nonce = randomUUID();
    await sql.begin(async (tx) => {
      await tx`CREATE TEMP TABLE momentum_restore_attestation (nonce UUID PRIMARY KEY)`;
      await tx`INSERT INTO momentum_restore_attestation (nonce) VALUES (${nonce})`;
      const destination = await assertDisposableDestination(
        tx,
        { name: database, nonce },
        undefined,
      );
      assert.equal(destination.hasMovementSchema, true);
    });
    const contents = {
      area: "area",
      parent: "parent",
      child: "child",
      group: "group",
      brief: "# Brief\nResource",
      task: "task",
    };
    const checksums = {};
    for (const [key, body] of Object.entries(contents)) {
      const bytes = Buffer.from(body);
      await writeFile(path.join(snapshot, `${key}.md`), bytes);
      checksums[key] = sha(bytes);
    }
    assert.equal(
      (await (await import("node:fs/promises")).readdir(snapshot)).length,
      6,
    );
    checksums.note = checksums.brief;
    const plan = planFor(snapshot, checksums);
    const applied = await applyHqMigration(sql, plan, { snapshot });
    assert.equal(applied.mode, "applied");
    assert.equal(applied.counts.project, 2);
    assert.equal((await sql`SELECT count(*)::int AS n FROM projects`)[0].n, 2);
    assert.equal((await sql`SELECT count(*)::int AS n FROM quests`)[0].n, 2);
    assert.equal(
      (await sql`SELECT count(*)::int AS n FROM content_items`)[0].n,
      2,
    );
    assert.equal(
      (
        await sql`SELECT count(*)::int AS n FROM projects WHERE parent_project_id IS NOT NULL AND area_id IS NOT NULL`
      )[0].n,
      1,
    );
    assert.equal(
      (
        await sql`SELECT count(*)::int AS n FROM quests WHERE quest_group_id IS NOT NULL`
      )[0].n,
      2,
    );
    assert.equal(
      (await sql`SELECT count(*)::int AS n FROM quest_library_items`)[0].n,
      2,
    );
    assert.equal(
      (await sql`SELECT count(*)::int AS n FROM quest_prerequisites`)[0].n,
      1,
    );
    assert.equal(
      (
        await sql`SELECT count(*)::int AS n FROM movement_review_items WHERE state='pending'`
      )[0].n,
      1,
    );
    assert.equal(
      (
        await sql`SELECT count(*)::int AS n FROM review_collection_members WHERE decision='pending'`
      )[0].n,
      1,
    );
    const replay = await applyHqMigration(sql, plan, { snapshot });
    assert.equal(replay.mode, "replay");
    assert.equal((await sql`SELECT count(*)::int AS n FROM projects`)[0].n, 2);
    const [child] = await sql`SELECT id FROM projects WHERE name='Child'`;
    await sql`UPDATE projects SET description='owner edit' WHERE id=${child.id}`;
    const blocked = await rollbackHqMigration(sql, plan.batchId);
    assert.equal(blocked.mode, "needs-review");
    await sql`UPDATE projects SET description='' WHERE id=${child.id}`;
    const rolledBack = await rollbackHqMigration(sql, plan.batchId);
    assert.equal(rolledBack.mode, "rolled-back");
    assert.equal((await sql`SELECT count(*)::int AS n FROM projects`)[0].n, 0);
    assert.equal((await sql`SELECT count(*)::int AS n FROM quests`)[0].n, 0);
    assert.equal(
      (await sql`SELECT count(*)::int AS n FROM content_items`)[0].n,
      0,
    );
    assert.equal(
      (await sql`SELECT count(*)::int AS n FROM movement_review_items`)[0].n,
      0,
    );
  },
);

test(
  "later approved Quest grouping fills only null memberships and rolls back safely",
  { skip: !connectionAvailable },
  async (t) => {
    const admin = postgres(rootUrl, { max: 1, prepare: false });
    const database = `momentum_m20_hq_group_${randomUUID().replaceAll("-", "").slice(0, 18)}`;
    await admin.unsafe(`CREATE DATABASE "${database}"`);
    const targetUrl = new URL(rootUrl);
    targetUrl.pathname = `/${database}`;
    const sql = postgres(String(targetUrl), { max: 1, prepare: false });
    const snapshot = path.join(tmpdir(), `momentum-hq-group-${randomUUID()}`);
    await mkdir(snapshot, { recursive: true });
    t.after(async () => {
      await sql.end({ timeout: 5 });
      await admin.unsafe(`DROP DATABASE "${database}" WITH (FORCE)`);
      await admin.end({ timeout: 5 });
      await rm(snapshot, { recursive: true, force: true });
    });
    await migrate(sql);
    const contents = {
      area: "area",
      parent: "parent",
      child: "child",
      group: "group",
      brief: "brief",
      task: "task",
    };
    const checksums = {};
    for (const [key, body] of Object.entries(contents)) {
      const bytes = Buffer.from(body);
      await writeFile(path.join(snapshot, `${key}.md`), bytes);
      checksums[key] = sha(bytes);
    }
    checksums.note = checksums.brief;
    const initial = await applyHqMigration(
      sql,
      planFor(snapshot, checksums, { grouped: false }),
      { snapshot },
    );
    assert.equal(initial.mode, "applied");
    assert.equal(
      (
        await sql`SELECT count(*)::int AS n FROM quests WHERE quest_group_id IS NULL`
      )[0].n,
      2,
    );
    const childId = destinationId("project", "project:child");
    const prepId = destinationId("quest", "task:prep");
    const shipId = destinationId("quest", "task:ship");
    const desiredGroupId = destinationId("quest-group", "group:launch");
    const ownerGroupId = randomUUID();
    await sql.begin(async (tx) => {
      await tx`INSERT INTO quest_groups (id,request_id,project_id,title,created_at,updated_at) VALUES (${desiredGroupId},${randomUUID()},${childId},'Launch',now(),now())`;
      await tx`INSERT INTO quest_groups (id,request_id,project_id,title,created_at,updated_at) VALUES (${ownerGroupId},${randomUUID()},${childId},'Owner assigned',now(),now())`;
      await tx`UPDATE quests SET quest_group_id=${ownerGroupId} WHERE id=${prepId}`;
    });
    const grouping = await applyHqMigration(sql, laterGroupingPlan(checksums), {
      snapshot,
    });
    assert.equal(grouping.mode, "applied");
    assert.equal(grouping.counts.questGroupReview, 1);
    const memberships = await sql`
      SELECT id, quest_group_id FROM quests WHERE id IN (${prepId}, ${shipId}) ORDER BY id
    `;
    assert.deepEqual(
      memberships.map((row) => ({
        id: String(row.id),
        group: String(row.quest_group_id),
      })),
      [
        { id: String(prepId), group: String(ownerGroupId) },
        { id: String(shipId), group: String(desiredGroupId) },
      ].sort((a, b) => a.id.localeCompare(b.id)),
    );
    const [review] = await sql`
      SELECT status, reason_code FROM hq_migration_entries
      WHERE batch_id=${grouping.batchId} AND source_key='task:prep'
    `;
    assert.deepEqual(review, {
      status: "unresolved",
      reason_code: "quest-group-conflict",
    });
    await sql`UPDATE quests SET title='owner edit' WHERE id=${shipId}`;
    assert.equal(
      (await rollbackHqMigration(sql, grouping.batchId)).mode,
      "needs-review",
    );
    await sql`UPDATE quests SET title='Ship' WHERE id=${shipId}`;
    assert.equal(
      (await rollbackHqMigration(sql, grouping.batchId)).mode,
      "rolled-back",
    );
    const [ship] =
      await sql`SELECT quest_group_id FROM quests WHERE id=${shipId}`;
    const [prep] =
      await sql`SELECT quest_group_id FROM quests WHERE id=${prepId}`;
    assert.equal(ship.quest_group_id, null);
    assert.equal(String(prep.quest_group_id), String(ownerGroupId));
  },
);
