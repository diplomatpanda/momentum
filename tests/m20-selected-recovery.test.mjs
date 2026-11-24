import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
  readdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  exportSelectedBundle,
  recoveryProfileContract,
  recoveryRegistry,
  restoreSelectedBundle,
  validateSelectedBundle,
} from "../scripts/m20-selection.mjs";
import {
  digestRecovery,
  makeRecoveryRegistry,
  normalizeRecoverySelection,
  readRecoveryGraph,
} from "../scripts/m20-selection-contract.mjs";
import { withDisposableDatabase } from "./disposable-database.mjs";
import { dryRunRestore } from "../scripts/m20-restore.mjs";

test("selected recovery binds a stable profile registry identity and hash", async () => {
  const first = await recoveryProfileContract();
  const second = await recoveryProfileContract();
  assert.equal(first.id, "momentum.selected-recovery");
  assert.equal(first.version, 1);
  assert.match(first.hash, /^[a-f0-9]{64}$/);
  assert.equal(first.hash, second.hash);
});

test("selected recovery normalizes only explicit canonical roots", () => {
  const first = "10000000-0000-4000-8000-000000000001";
  const last = "10000000-0000-4000-8000-000000000002";
  assert.deepEqual(
    normalizeRecoverySelection({ version: 1, projectIds: [last, first] }),
    { version: 1, projectIds: [first, last] },
  );
  assert.throws(
    () => normalizeRecoverySelection({ version: 1 }),
    /select between/,
  );
  assert.throws(
    () =>
      normalizeRecoverySelection({ version: 1, projectIds: [first, first] }),
    /invalid recovery selection/,
  );
  assert.throws(
    () =>
      normalizeRecoverySelection({ version: 1, weekStarts: ["2026-02-30"] }),
    /invalid recovery selection/,
  );
  assert.throws(
    () => normalizeRecoverySelection({ version: 1, table: "agent_grants" }),
    /unsupported recovery selection/,
  );
});

test("selected recovery rejects credentials and runtime details inside structured fields", async () => {
  const id = randomUUID();
  const registry = makeRecoveryRegistry([
    {
      table: "content_items",
      key: ["id"],
      fields: { id: "uuid", data: "json" },
    },
  ]);
  const selection = { version: 1, itemIds: [id] };
  for (const data of [
    { metadata: [{ "api-key": "fixture" }] },
    { metadata: { machinePath: "fixture" } },
    { metadata: { mounts: ["fixture"] } },
    { metadata: [`Authorization: Bearer ${randomUUID()}`] },
  ]) {
    const tx = { unsafe: async () => [{ data: { id, data } }] };
    await assert.rejects(
      readRecoveryGraph(tx, registry, selection),
      /invalid recovery field/,
    );
  }
  const data = { facilities: { mounts: [], sockets: [], secrets: [] } };
  const tx = { unsafe: async () => [{ data: { id, data } }] };
  assert.equal((await readRecoveryGraph(tx, registry, selection)).length, 1);
});

test(
  "every checked-in recovery field is present in the migrated database",
  {
    skip: !process.env.TEST_DATABASE_URL,
    timeout: 60_000,
  },
  async () => {
    await withDisposableDatabase("m20_profile_schema", async ({ sql }) => {
      const profiles = await recoveryRegistry();
      const available = await sql`
      SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema='public'
    `;
      const fields = new Set(
        available.map((column) => column.table_name + "." + column.column_name),
      );
      for (const [name, profile] of profiles) {
        for (const field of Object.keys(profile.fields))
          assert(
            fields.has(name + "." + field),
            "profile refers to missing column " + name + "." + field,
          );
        for (const { table, columns, target } of profile.refs ?? []) {
          for (const column of columns)
            assert(
              Object.hasOwn(profile.fields, column),
              "unknown foreign key column",
            );
          for (const column of target)
            assert(
              Object.hasOwn(profiles.get(table)?.fields ?? {}, column),
              "unknown foreign key target " +
                name +
                " to " +
                table +
                "." +
                column,
            );
        }
        for (const { table, columns, source } of profile.children ?? []) {
          assert.equal(columns.length, source.length, name + " to " + table);
          for (const column of columns)
            assert(Object.hasOwn(profiles.get(table)?.fields ?? {}, column));
          for (const column of source)
            assert(Object.hasOwn(profile.fields, column));
        }
      }
    });
  },
);

test(
  "selected export, disposable restore, conflict denial and replay share one asset",
  {
    skip: process.platform !== "linux" || !process.env.TEST_DATABASE_URL,
    timeout: 120_000,
  },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "m20-selected-test-"));
    const sourceAssets = join(root, "source-assets");
    const targetAssets = join(root, "target-assets");
    const output = join(root, "bundle");
    const selectionFile = join(root, "selection.json");
    const projectId = randomUUID();
    const notes = [randomUUID(), randomUUID()];
    const binary = Buffer.from("synthetic binary");
    const checksum = digestRecovery(binary);
    const shard = checksum.slice(0, 2);
    try {
      await mkdir(sourceAssets, { mode: 0o700 });
      await mkdir(targetAssets, { mode: 0o700 });
      await mkdir(join(sourceAssets, shard), { mode: 0o700 });
      await writeFile(join(sourceAssets, shard, checksum), binary);
      await writeFile(
        selectionFile,
        JSON.stringify({ version: 1, projectIds: [projectId] }),
      );
      await withDisposableDatabase(
        "m20_selected_source",
        async ({ sql, url }) => {
          await sql`INSERT INTO projects (id,request_id,name,created_at,updated_at) VALUES (${projectId},${randomUUID()},'Recovery sample',now(),now())`;
          await sql`INSERT INTO quests(id,request_id,project_id,title,created_at,updated_at) VALUES (${randomUUID()},${randomUUID()},${projectId},'Recovery quest',now(),now())`;
          await sql`INSERT INTO content_asset_blobs (checksum_sha256,byte_size,state,published_at)
        VALUES (${checksum},${binary.length},'published',now())`;
          for (const [position, id] of notes.entries()) {
            await sql`INSERT INTO content_items(id,request_id,kind,title,body,captured_at,created_at,updated_at)
          VALUES (${id},${randomUUID()},'Note','Recovery note','Synthetic material',now(),now(),now())`;
            await sql`INSERT INTO project_library_items(project_id,item_id) VALUES (${projectId},${id})`;
            await sql`INSERT INTO content_item_attachments
          (id,content_item_id,source_key,original_reference,detected_media_type,checksum_sha256,byte_size,position,caption)
          VALUES (${randomUUID()},${id},'fixture','media.png','image/png',${checksum},${binary.length},0,
            ${"Caption " + position})`;
          }
          const options = {
            selectionFile,
            exportRoot: root,
            output,
            assetRoot: sourceAssets,
            databaseUrl: url,
          };
          const exported = await exportSelectedBundle(options);
          const plan = await validateSelectedBundle(output);
          assert.deepEqual(await dryRunRestore(output), {
            ...exported,
            mode: "dry_run",
          });
          const profile = await recoveryProfileContract();
          assert.equal(plan.manifest.profileId, profile.id);
          assert.equal(plan.manifest.profileVersion, profile.version);
          assert.equal(plan.manifest.profileHash, profile.hash);
          const manifestPath = join(output, "manifest.json");
          const originalManifest = await readFile(manifestPath);
          await writeFile(
            manifestPath,
            JSON.stringify(
              { ...plan.manifest, profileHash: "0".repeat(64) },
              null,
              2,
            ) + "\n",
          );
          await assert.rejects(
            validateSelectedBundle(output),
            /recovery profile registry mismatch/,
          );
          await writeFile(manifestPath, originalManifest);
          assert.equal(exported.recordCounts.content_item_attachments, 2);
          assert.equal(exported.recordCounts.content_asset_blobs, 1);
          assert.equal(plan.manifest.attachments.length, 1);
          const bundledAsset = join(output, "attachments", checksum);
          await writeFile(bundledAsset, Buffer.from("altered artifact"));
          await assert.rejects(
            validateSelectedBundle(output),
            /recovery file exceeds|integrity check/,
          );
          await writeFile(bundledAsset, binary);
          assert.equal(
            (await validateSelectedBundle(output)).recordsSha256,
            exported.recordsSha256,
          );
          await assert.rejects(exportSelectedBundle(options), /already exists/);
          const registry = await recoveryRegistry();
          const graph = await sql.begin((tx) =>
            readRecoveryGraph(tx, registry, {
              version: 1,
              projectIds: [projectId],
            }),
          );
          assert.equal(graph.length, plan.records.length);
          await withDisposableDatabase(
            "momentum_m20_selection",
            async ({ restoreSandbox, sql: target }) => {
              const restore = () =>
                restoreSelectedBundle({
                  sandbox: restoreSandbox,
                  bundleDirectory: output,
                  assetRoot: targetAssets,
                });
              await target`INSERT INTO projects (id,request_id,name,created_at,updated_at)
                VALUES (${randomUUID()},${randomUUID()},'Unrelated fixture',now(),now())`;
              await assert.rejects(restore(), /differs/);
              assert.deepEqual(await readdir(targetAssets), []);
              await target`DELETE FROM projects WHERE name='Unrelated fixture'`;
              await mkdir(join(targetAssets, shard), { mode: 0o700 });
              await writeFile(
                join(
                  targetAssets,
                  shard,
                  ".m20-" + exported.recordsSha256 + "-" + checksum,
                ),
                binary.subarray(0, 2),
                { mode: 0o600 },
              );
              const replayPair = await Promise.all([restore(), restore()]);
              assert.deepEqual(replayPair.map((value) => value.mode).sort(), [
                "replay",
                "restored",
              ]);
              assert.equal((await restore()).mode, "replay");
              assert.deepEqual(
                await readFile(join(targetAssets, shard, checksum)),
                binary,
              );
              const [counts] =
                await target`SELECT count(*)::int AS count FROM content_item_attachments`;
              assert.equal(counts.count, 2);
              await target`UPDATE content_items SET title='Changed' WHERE id=${notes[0]}`;
              await assert.rejects(restore(), /differs/);
              assert.deepEqual(await readdir(join(targetAssets, shard)), [
                checksum,
              ]);
            },
          );
        },
      );
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  },
);
