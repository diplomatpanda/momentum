import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  appendFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import {
  exportSelectedBundle,
  restoreSelectedBundle,
} from "../scripts/m20-selection.mjs";
import { validateAcceptedImportRecords } from "../scripts/m20-accepted-import-profile.mjs";
import { runVaultImport } from "../scripts/vault/import.mjs";
import {
  createDisposableDatabase,
  withDisposableDatabase,
} from "./disposable-database.mjs";
import { createSplitPilotFixture } from "./split-vault-pilot-fixture.mjs";

const run = promisify(execFile);
const fixture = resolve(import.meta.dirname, "fixtures/vault-inventory");
const vaultPreview = resolve(
  import.meta.dirname,
  "../scripts/vault/pilot-preview.mjs",
);

test(
  "approved split project and media pilots apply, replay, recover and roll back independently",
  {
    skip: !process.env.TEST_DATABASE_URL || process.platform !== "linux",
    timeout: 180_000,
  },
  async (t) => {
    for (const kind of ["project-and-task", "media"]) {
      await t.test(kind, async (scopeTest) => {
        const root = await mkdtemp(join(tmpdir(), `momentum-split-${kind}-`));
        scopeTest.after(() => rm(root, { recursive: true, force: true }));
        const prepared = await createSplitPilotFixture(root, kind);
        const source = [
          ...prepared.source,
          "--acquisition",
          prepared.acquisitionFile,
        ];
        const assetRoot = join(root, "assets");
        const exportRoot = join(root, "exports");
        await mkdir(assetRoot, { mode: 0o700 });
        await mkdir(exportRoot, { mode: 0o700 });
        const formerAssetRoot = process.env.MOMENTUM_ASSET_ROOT;
        process.env.MOMENTUM_ASSET_ROOT = assetRoot;
        scopeTest.after(() => {
          if (formerAssetRoot == null) delete process.env.MOMENTUM_ASSET_ROOT;
          else process.env.MOMENTUM_ASSET_ROOT = formerAssetRoot;
        });

        await withDisposableDatabase(
          "momentum_m26_split",
          async ({ sql, url }) => {
            const command = (verb, ...args) =>
              runVaultImport([verb, ...args], {
                databaseUrl: url,
              });
            const preview = await command("preview", ...source);
            assert.equal(preview.mode, "preview");
            assert.equal(
              preview.counts.projects,
              kind === "project-and-task" ? 1 : 0,
            );
            assert.equal(
              preview.counts.quests,
              kind === "project-and-task" ? 1 : 0,
            );
            assert.equal(preview.counts.attachments, kind === "media" ? 1 : 0);
            assert.equal(preview.counts.notes, kind === "media" ? 1 : 2);
            assert.equal(
              (await command("preview", ...source)).planChecksum,
              preview.planChecksum,
            );
            await assert.rejects(
              command("apply", ...source),
              /approval is missing or stale/,
            );

            await command(
              "approve",
              ...source,
              "--confirm",
              `APPROVE ${preview.planChecksum}`,
            );
            const [first, second] = await Promise.all([
              command("apply", ...source),
              command("apply", ...source),
            ]);
            assert.deepEqual([first.mode, second.mode].sort(), [
              "applied",
              "replay",
            ]);
            assert.equal(
              first.applyReceiptChecksum,
              second.applyReceiptChecksum,
            );

            const reconciled = await command(
              "reconcile",
              "--batch",
              preview.batchId,
            );
            assert.equal(reconciled.mode, "reconciled");
            assert.equal(
              reconciled.unresolved,
              kind === "project-and-task" ? 1 : 0,
            );
            const accepted = await command(
              "accept",
              "--batch",
              preview.batchId,
              "--confirm",
              `ACCEPT ${reconciled.reconciliationChecksum}`,
            );
            assert.equal(accepted.mode, "accepted");

            const records = await readSplitPilotRecords(sql);
            if (kind === "project-and-task") {
              assert.equal(records.quests.length, 1);
              assert.equal(
                records.quests[0].title,
                prepared.approval.selection.quests[0].title,
              );
              assert.equal(records.quests[0].source_title, "Weekly List");
              assert.equal(records.media.length, 0);
            } else {
              assert.equal(records.quests.length, 0);
              assert.equal(records.media.length, 1);
              assert.equal(
                records.media[0].checksum_sha256,
                prepared.approval.selection.attachment.sha256,
              );
              assert.equal(
                records.media[0].display_width_px,
                prepared.approval.selection.attachment.displayWidthPx,
              );
            }
            const selectionFile = join(root, "selection.json");
            await writeFile(
              selectionFile,
              JSON.stringify({
                version: 1,
                acceptedBatchIds: [preview.batchId],
              }),
              { mode: 0o600 },
            );
            const output = join(exportRoot, "accepted");
            const exported = await run(
              process.execPath,
              [
                resolve(import.meta.dirname, "../scripts/m20-export.mjs"),
                "--accepted-vault",
                "--selection",
                selectionFile,
                "--export-root",
                exportRoot,
                "--out",
                output,
                "--asset-root",
                assetRoot,
              ],
              { env: { ...process.env, DATABASE_URL: url } },
            );
            assert.equal(JSON.parse(exported.stdout).mode, "exported");
            const validated = await run(process.execPath, [
              resolve(import.meta.dirname, "../scripts/m20-restore.mjs"),
              "--dry-run",
              "--bundle",
              output,
            ]);
            assert.equal(JSON.parse(validated.stdout).mode, "dry_run");
            if (kind === "media") {
              const rows = (
                await readFile(join(output, "records.jsonl"), "utf8")
              )
                .trimEnd()
                .split("\n")
                .map((line) => JSON.parse(line));
              const gallery = rows.find(
                (row) => row.type === "content_item_gallery_occurrences",
              );
              const selection = {
                version: 1,
                acceptedBatchIds: [preview.batchId],
              };
              assert.throws(
                () =>
                  validateAcceptedImportRecords(
                    rows.filter((row) => row !== gallery),
                    selection,
                  ),
                /gallery coverage/,
              );
              gallery.data.confirmed_width += 1;
              assert.throws(
                () => validateAcceptedImportRecords(rows, selection),
                /gallery differs/,
              );
            }
            const destination = await createDisposableDatabase(
              "momentum_m20_split_restore",
            );
            try {
              const restore = () =>
                restoreSelectedBundle({
                  sandbox: destination.restoreSandbox,
                  bundleDirectory: output,
                  assetRoot: destination.assetRoot,
                });
              assert.equal((await restore()).mode, "restored");
              assert.equal((await restore()).mode, "replay");
              assert.deepEqual(
                await readSplitPilotRecords(destination.sql),
                records,
              );
            } finally {
              await destination.close();
            }

            const rollback = await command(
              "rollback",
              "--batch",
              preview.batchId,
              "--confirm",
              `ROLLBACK ${first.applyReceiptChecksum}`,
            );
            assert.equal(rollback.mode, "rolled-back");
            const rollbackReplay = await command(
              "rollback",
              "--batch",
              preview.batchId,
              "--confirm",
              `ROLLBACK ${first.applyReceiptChecksum}`,
            );
            assert.equal(rollbackReplay.mode, "replay");
            assert.equal(
              (
                await sql`SELECT count(*)::int AS count FROM import_batches WHERE id=${preview.batchId}`
              )[0].count,
              1,
            );
          },
        );
      });
    }
  },
);

async function readSplitPilotRecords(sql) {
  return {
    notes:
      await sql`SELECT id, version, original_body FROM content_items ORDER BY id`,
    quests: await sql`SELECT q.id, q.title, q.status, ci.title AS source_title
      FROM quests q JOIN quest_library_items ql ON ql.quest_id = q.id
      JOIN content_items ci ON ci.id = ql.item_id ORDER BY q.id`,
    media:
      await sql`SELECT a.id, a.checksum_sha256, g.confirmed_width AS display_width_px
      FROM content_item_attachments a JOIN content_item_gallery_occurrences g
      ON g.attachment_id = a.id ORDER BY a.id`,
  };
}

test(
  "reviewed pilot lifecycle applies and recovers real canonical rows on disposable storage",
  {
    skip: !process.env.TEST_DATABASE_URL || process.platform !== "linux",
    timeout: 120_000,
  },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "momentum-reviewed-pilot-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const snapshot = join(root, "snapshot");
    const taskSource = "notes/Shared Source.md";
    const taskTitle = "Fixture reviewed task";
    await cp(fixture, snapshot, { recursive: true });
    await appendFile(
      join(snapshot, taskSource),
      `\n- [ ] ${taskTitle}\n- [ ] Fixture unselected task\n- [x] Fixture finished task\n`,
    );
    const sourceReport = join(root, "source-report.json");
    await run(process.execPath, [
      resolve(import.meta.dirname, "../scripts/vault/dry-run.mjs"),
      "--snapshot",
      snapshot,
      "--pilot",
      resolve(import.meta.dirname, "../docs/vault-audit/pilot.json"),
      "--private-output",
      sourceReport,
      "--portable-output",
      join(root, "source-aggregate.json"),
    ]);
    const { records } = JSON.parse(await readFile(sourceReport));
    const selected = records.find(
      (record) =>
        record.kind === "task" &&
        record.sourcePath === taskSource &&
        record.task.text === taskTitle,
    );
    assert.ok(selected);
    const assetRoot = join(root, "assets");
    const exportRoot = join(root, "exports");
    await mkdir(assetRoot, { mode: 0o700 });
    await mkdir(exportRoot, { mode: 0o700 });
    const formerAssetRoot = process.env.MOMENTUM_ASSET_ROOT;
    process.env.MOMENTUM_ASSET_ROOT = assetRoot;
    t.after(() => {
      if (formerAssetRoot == null) delete process.env.MOMENTUM_ASSET_ROOT;
      else process.env.MOMENTUM_ASSET_ROOT = formerAssetRoot;
    });
    const manifest = join(root, "private.json");
    const { stdout } = await run(process.execPath, [
      vaultPreview,
      "--snapshot",
      snapshot,
      "--project",
      "projects/Project Alpha.md",
      "--task-key",
      selected.key,
      "--source-note",
      taskSource,
      "--source-note",
      "notes/Embed Note.md",
      "--attachment",
      "attachments/tiny.png",
      "--private-output",
      manifest,
      "--portable-output",
      join(root, "aggregate.json"),
    ]);
    const { manifestChecksum } = JSON.parse(stdout);
    const source = [
      "--snapshot",
      snapshot,
      "--manifest",
      manifest,
      "--manifest-checksum",
      manifestChecksum,
    ];

    await withDisposableDatabase("momentum_m26_pilot", async ({ sql, url }) => {
      const command = (verb, ...args) =>
        runVaultImport([verb, ...args], { databaseUrl: url, fixture: true });
      const preview = await command("preview", ...source);
      await assert.rejects(
        runVaultImport(["apply", ...source], { databaseUrl: url }),
        /verified-acquisition-required/,
      );
      assert.deepEqual(await command("preview", ...source), preview);
      assert.equal(preview.counts.projects, 1);
      assert.equal(preview.counts.quests, 1);
      assert.equal(preview.counts.attachments, 1);
      await assert.rejects(
        command("apply", ...source),
        /approval is missing or stale/,
      );
      await assert.rejects(
        command("approve", ...source, "--confirm", "APPROVE wrong"),
        /exact approval confirmation/,
      );
      await command(
        "approve",
        ...source,
        "--confirm",
        `APPROVE ${preview.planChecksum}`,
      );
      const [first, second] = await Promise.all([
        command("apply", ...source),
        command("apply", ...source),
      ]).catch((error) => {
        if (Array.isArray(error.args))
          t.diagnostic(
            `Failed SQL argument positions: ${error.args
              .map((value, index) => (value === undefined ? index : null))
              .filter((value) => value !== null)
              .join(", ")} of ${error.args.length}`,
          );
        throw error;
      });
      assert.deepEqual([first.mode, second.mode].sort(), ["applied", "replay"]);
      assert.equal(first.applyReceiptChecksum, second.applyReceiptChecksum);
      t.diagnostic("Exact duplicate applied once and replayed its receipt.");

      const quests = await sql`SELECT id, version, title FROM quests`;
      assert.equal(quests.length, 1);
      const [quest] = quests;
      assert.equal(quest.title, taskTitle);
      const [note] =
        await sql`SELECT id, original_body FROM content_items WHERE title='Project Alpha'`;
      const [taskNote] =
        await sql`SELECT id, original_body FROM content_items WHERE title='Shared Source'`;
      assert.equal(quest.version, 1);
      assert.deepEqual(
        Buffer.from(note.original_body),
        await readFile(join(snapshot, "projects/Project Alpha.md")),
      );
      assert.deepEqual(
        Buffer.from(taskNote.original_body),
        await readFile(join(snapshot, taskSource)),
      );
      assert.equal(
        (
          await sql`SELECT 1 FROM quest_library_items WHERE quest_id = ${quest.id} AND item_id = ${taskNote.id}`
        ).length,
        1,
      );
      const [attachment] = await sql`
        SELECT a.id, a.checksum_sha256 FROM content_item_attachments a
        JOIN content_item_gallery_occurrences g ON g.attachment_id = a.id
      `;
      assert.equal(
        attachment.checksum_sha256,
        createHash("sha256")
          .update(await readFile(join(snapshot, "attachments/tiny.png")))
          .digest("hex"),
      );

      const batch = ["--batch", preview.batchId];
      const reconciled = await command("reconcile", ...batch);
      assert.equal(reconciled.mode, "reconciled");
      t.diagnostic("Reconciled the actual destinations and managed bytes.");
      await assert.rejects(
        command("accept", ...batch, "--confirm", `ACCEPT ${"0".repeat(64)}`),
        /exact acceptance confirmation/,
      );
      const accepted = await command(
        "accept",
        ...batch,
        "--confirm",
        `ACCEPT ${reconciled.reconciliationChecksum}`,
      );
      assert.equal(accepted.mode, "accepted");
      t.diagnostic("Recorded the exact reviewed acceptance.");
      const selectionFile = join(root, "selection.json");
      await writeFile(
        selectionFile,
        JSON.stringify({ version: 1, acceptedBatchIds: [preview.batchId] }),
        { mode: 0o600 },
      );
      const output = join(exportRoot, "accepted");
      await exportSelectedBundle({
        selectionFile,
        databaseUrl: url,
        exportRoot,
        output,
        assetRoot,
        acceptedImport: true,
      });
      t.diagnostic("Published the accepted portable bundle.");
      const destination = await createDisposableDatabase(
        "momentum_m20_reviewed_pilot",
      );
      try {
        const restore = () =>
          restoreSelectedBundle({
            sandbox: destination.restoreSandbox,
            bundleDirectory: output,
            assetRoot: destination.assetRoot,
          });
        assert.equal((await restore()).mode, "restored");
        assert.equal((await restore()).mode, "replay");
        const [restoredAttachment] =
          await destination.sql`SELECT id, checksum_sha256 FROM content_item_attachments`;
        assert.deepEqual(restoredAttachment, attachment);
      } finally {
        await destination.close();
      }

      // Once the owner edits a source, rollback leaves the work for review.
      await sql`UPDATE content_items SET title = 'Later owner edit', version = version + 1 WHERE id = ${note.id}`;
      const rollback = await command(
        "rollback",
        ...batch,
        "--confirm",
        `ROLLBACK ${first.applyReceiptChecksum}`,
      );
      assert.equal(rollback.mode, "needs-review");
      const [retained] =
        await sql`SELECT title, status FROM content_items WHERE id = ${note.id}`;
      assert.deepEqual(retained, {
        title: "Later owner edit",
        status: "active",
      });

      // Recreate the unchanged fixture state to exercise the other rollback path.
      await sql`UPDATE content_items SET title = 'Project Alpha', version = 1 WHERE id = ${note.id}`;
      const unrelated = randomUUID();
      await sql`INSERT INTO content_items
        (id, request_id, kind, title, body, captured_at, created_at, updated_at)
        VALUES (${unrelated}, ${unrelated}, 'Note', 'Unrelated fixture', 'Keep this', now(), now(), now())`;
      const undo = () =>
        command(
          "rollback",
          ...batch,
          "--confirm",
          `ROLLBACK ${first.applyReceiptChecksum}`,
        );
      const undone = await undo();
      assert.equal(undone.mode, "rolled-back");
      const replayed = await undo();
      assert.equal(replayed.mode, "replay");
      assert.equal(
        replayed.rollbackReceiptChecksum,
        undone.rollbackReceiptChecksum,
      );
      const [kept] =
        await sql`SELECT status FROM content_items WHERE id = ${unrelated}`;
      assert.equal(kept.status, "active");
      const [archived] =
        await sql`SELECT status FROM content_items WHERE id = ${note.id}`;
      assert.equal(archived.status, "archived");
    });
  },
);
