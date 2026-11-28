import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import postgres from "postgres";
import test from "node:test";
import {
  HQ_MIGRATION_FORMAT,
  approveHqMigrationPlan,
  applyHqMigration,
  rollbackHqMigration,
} from "../scripts/vault/hq-apply.mjs";
import { destinationId } from "../scripts/vault/pilot-destinations.mjs";

const rootUrl =
  process.env.HQ_TEST_DATABASE_URL ?? process.env.TEST_DATABASE_URL;
const sha = (value) => createHash("sha256").update(value).digest("hex");

async function migrate(sql) {
  await sql`CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
  const files = (await readdir("migrations"))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const file of files) {
    const id = file.slice(0, -4);
    if ((await sql`SELECT 1 FROM schema_migrations WHERE id=${id}`).length)
      continue;
    await sql.begin(async (tx) => {
      await tx.unsafe(await readFile(path.join("migrations", file), "utf8"));
      await tx`INSERT INTO schema_migrations (id) VALUES (${id})`;
    });
  }
}

test(
  "HQ rollback refuses destructive cascade and preserves later owner links",
  { skip: !rootUrl, timeout: 120_000 },
  async (t) => {
    const admin = postgres(rootUrl, { max: 1, prepare: false });
    const database = `hq_safe_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
    await admin.unsafe(`CREATE DATABASE "${database}"`);
    const target = new URL(rootUrl);
    target.pathname = `/${database}`;
    const sql = postgres(String(target), { max: 1, prepare: false });
    const snapshot = path.join(tmpdir(), `momentum-hq-safe-${randomUUID()}`);
    await mkdir(snapshot, { recursive: true });
    t.after(async () => {
      await sql.end({ timeout: 5 });
      await admin.unsafe(`DROP DATABASE "${database}" WITH (FORCE)`);
      await admin.end({ timeout: 5 });
      await rm(snapshot, { recursive: true, force: true });
    });
    await migrate(sql);
    const body = Buffer.from("Owner note");
    await writeFile(path.join(snapshot, "note.md"), body);
    const plan = approveHqMigrationPlan({
      format: HQ_MIGRATION_FORMAT,
      version: 1,
      status: "preview",
      writerAuthorized: false,
      batchId: randomUUID(),
      contract: {
        sourceFingerprint: "a".repeat(64),
        manifestChecksum: "b".repeat(64),
        planChecksum: "0".repeat(64),
        batchId: "00000000-0000-4000-8000-000000000000",
      },
      entries: [
        {
          sourceKey: "project:owner",
          sourcePath: "note.md",
          sourceChecksum: sha(body),
          entryKind: "project",
          mapping: { name: "Owner project", state: "idea" },
        },
        {
          sourceKey: "note:owner",
          sourcePath: "note.md",
          sourceChecksum: sha(body),
          entryKind: "note",
          mapping: { title: "Owner note" },
        },
      ],
    });
    const applied = await applyHqMigration(sql, plan, { snapshot });
    assert.equal(applied.mode, "applied");
    const [project] =
      await sql`SELECT id FROM projects WHERE name='Owner project'`;
    const laterNote = randomUUID();
    await sql`INSERT INTO content_items (id,request_id,kind,title,body,captured_at,created_at,updated_at) VALUES (${laterNote},${randomUUID()},'Note','Later','Later',now(),now(),now())`;
    await sql`INSERT INTO project_library_items (project_id,item_id) VALUES (${project.id},${laterNote})`;
    const blocked = await rollbackHqMigration(sql, applied.batchId);
    assert.equal(blocked.mode, "needs-review");
    assert.equal(
      (
        await sql`SELECT count(*)::int AS n FROM project_library_items WHERE project_id=${project.id} AND item_id=${laterNote}`
      )[0].n,
      1,
    );
  },
);

test(
  "a reused project gains its new parent and area and survives their rollback",
  { skip: !rootUrl, timeout: 120_000 },
  async (t) => {
    const admin = postgres(rootUrl, { max: 1, prepare: false });
    const database = `hq_reuse_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
    await admin.unsafe(`CREATE DATABASE "${database}"`);
    const target = new URL(rootUrl);
    target.pathname = `/${database}`;
    const sql = postgres(String(target), { max: 1, prepare: false });
    t.after(async () => {
      await sql.end({ timeout: 5 });
      await admin.unsafe(`DROP DATABASE "${database}" WITH (FORCE)`);
      await admin.end({ timeout: 5 });
    });
    await migrate(sql);
    const area = randomUUID(),
      parent = randomUUID(),
      project = destinationId("project", "project:shared"),
      note = randomUUID();
    const originalTimestamp = "2026-11-27T07:08:09.123456Z";
    await sql`INSERT INTO projects(id,request_id,name,description,state,created_at,updated_at) VALUES (${project},${randomUUID()},'Shared','','idea',${originalTimestamp}::text::timestamptz,${originalTimestamp}::text::timestamptz)`;
    await sql`INSERT INTO content_items(id,request_id,kind,title,body,status,tags,captured_at,created_at,updated_at) VALUES (${note},${randomUUID()},'Note','Shared','shared','active',ARRAY['owner-tag'],${originalTimestamp}::text::timestamptz,${originalTimestamp}::text::timestamptz,${originalTimestamp}::text::timestamptz)`;
    const [before] = await sql`
      SELECT (SELECT to_jsonb(p) FROM projects p WHERE p.id=${project}) AS project,
             (SELECT to_jsonb(c) FROM content_items c WHERE c.id=${note}) AS note
    `;
    assert.match(before.project.created_at, /\.123456/);
    assert.match(before.note.captured_at, /\.123456/);
    const body = Buffer.from("shared");
    const snapshot = path.join(tmpdir(), `momentum-hq-reuse-${randomUUID()}`);
    await mkdir(snapshot, { recursive: true });
    await writeFile(path.join(snapshot, "shared.md"), body);
    t.after(() => rm(snapshot, { recursive: true, force: true }));
    const plan = approveHqMigrationPlan({
      format: HQ_MIGRATION_FORMAT,
      version: 1,
      status: "preview",
      writerAuthorized: false,
      batchId: randomUUID(),
      contract: {
        sourceFingerprint: "c".repeat(64),
        manifestChecksum: "d".repeat(64),
        planChecksum: "0".repeat(64),
        batchId: "00000000-0000-4000-8000-000000000000",
      },
      entries: [
        {
          sourceKey: "area:other",
          sourcePath: "shared.md",
          sourceChecksum: sha(body),
          entryKind: "project-area",
          decision: "create",
          destinationId: area,
          mapping: { name: "Owner area" },
        },
        {
          sourceKey: "project:other",
          sourcePath: "shared.md",
          sourceChecksum: sha(body),
          entryKind: "project",
          decision: "create",
          destinationId: parent,
          mapping: { name: "Owner parent" },
        },
        {
          sourceKey: "project:shared",
          sourcePath: "shared.md",
          sourceChecksum: sha(body),
          entryKind: "project",
          decision: "reuse",
          mapping: {
            name: "Shared",
            parentSourceKey: "project:other",
            areaSourceKey: "area:other",
          },
        },
        {
          sourceKey: "note:shared",
          sourcePath: "shared.md",
          sourceChecksum: sha(body),
          entryKind: "note",
          decision: "reuse",
          destinationId: note,
          mapping: { tags: ["subtype:tool"] },
        },
      ],
    });
    const result = await applyHqMigration(sql, plan, { snapshot });
    assert.equal(result.mode, "applied");
    const [after] =
      await sql`SELECT parent_project_id,area_id FROM projects WHERE id=${project}`;
    assert.equal(after.parent_project_id, parent);
    assert.equal(after.area_id, area);
    const [ledger] = await sql`
      SELECT status, created_by_batch, mutated_by_batch,
             before_snapshot->>'parent_project_id' AS before_parent,
             before_snapshot->>'area_id' AS before_area,
             after_snapshot->>'parent_project_id' AS after_parent,
             after_snapshot->>'area_id' AS after_area
      FROM hq_migration_entries
      WHERE batch_id=${result.batchId} AND source_key='project:shared'
    `;
    assert.equal(ledger.status, "committed");
    assert.equal(ledger.created_by_batch, false);
    assert.equal(ledger.mutated_by_batch, true);
    assert.equal(ledger.before_parent, null);
    assert.equal(ledger.before_area, null);
    assert.equal(ledger.after_parent, parent);
    assert.equal(ledger.after_area, area);
    assert.equal(
      (await rollbackHqMigration(sql, result.batchId)).mode,
      "rolled-back",
    );
    const [restored] = await sql`
      SELECT (SELECT to_jsonb(p) FROM projects p WHERE p.id=${project}) AS project,
             (SELECT to_jsonb(c) FROM content_items c WHERE c.id=${note}) AS note
    `;
    assert.deepEqual(restored, before);
    assert.equal(
      (await sql`SELECT id FROM projects WHERE id=${parent}`).length,
      0,
    );
    assert.equal(
      (await sql`SELECT id FROM project_areas WHERE id=${area}`).length,
      0,
    );
  },
);
