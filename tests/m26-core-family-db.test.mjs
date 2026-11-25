import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  exportSelectedBundle,
  restoreSelectedBundle,
} from "../scripts/m20-selection.mjs";
import { buildVaultDryRun } from "../scripts/vault/dry-run.mjs";
import { runVaultImport } from "../scripts/vault/import.mjs";
import { readPilotDestination } from "../scripts/vault/pilot-records.mjs";
import { reviewedImportDigest } from "../scripts/vault/reviewed-authority.mjs";
import {
  createDisposableDatabase,
  withDisposableDatabase,
} from "./disposable-database.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function reviewedSources(directory, files, choose) {
  const snapshot = join(directory, "snapshot");
  await mkdir(snapshot, { recursive: true });
  const sources = [];
  for (const [path, markdown] of Object.entries(files)) {
    await writeFile(join(snapshot, path), markdown);
    sources.push({
      path,
      size: Buffer.byteLength(markdown),
      sha256: sha(markdown),
    });
  }
  const fingerprint = sha(JSON.stringify(sources));
  const acquisition = join(directory, "acquisition.json");
  await writeFile(
    acquisition,
    JSON.stringify({ version: 1, files: sources, fingerprint }),
  );
  const report = await buildVaultDryRun(
    snapshot,
    Buffer.from(
      JSON.stringify({
        formatVersion: 1,
        scope: "core family fixture",
        projectSources: [],
        quests: [],
      }),
    ),
  );
  const notes = report.records
    .filter(({ kind }) => kind === "note")
    .map(({ key: sourceKey, sourcePath }) => ({ sourceKey, sourcePath }));
  const chosen = choose(notes, report);
  const manifest = join(directory, "review.json");
  const contents = JSON.stringify({
    format: "momentum-vault-family-manifest-v1",
    family: "core",
    acquisitionFingerprint: fingerprint,
    sources,
    selection: { notes, projects: [], quests: [], links: [], ...chosen },
  });
  await writeFile(manifest, contents);
  return [
    "--snapshot",
    snapshot,
    "--acquisition",
    acquisition,
    "--manifest",
    manifest,
    "--manifest-checksum",
    sha(contents),
  ];
}

test(
  "core family apply and recovery preserve multiple reviewed tasks and an existing note dependency",
  {
    skip: !process.env.TEST_DATABASE_URL || process.platform !== "linux",
    timeout: 150_000,
  },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "momentum-m26-core-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const sharedText = "# Fixture area\n\nOriginal shared area context.\n";
    const projectText = "# Core fixture project\n\nReviewed last decision.\n";
    const taskText =
      "# Core task source\n\n- [ ] Reviewed next task\n- [x] Reviewed finished task\n- [ ] Excluded task\n";
    await withDisposableDatabase(
      "momentum_m26_core_family",
      async ({ sql, url, assetRoot }) => {
        const command = (...args) => runVaultImport(args, { databaseUrl: url });
        const apply = async (source, preview) => {
          await command(
            "approve",
            ...source,
            "--confirm",
            `APPROVE ${preview.planChecksum}`,
          );
          return command("apply", ...source);
        };
        const original = await reviewedSources(
          join(root, "original"),
          { "Area.md": sharedText },
          () => ({}),
        );
        const originalPreview = await command("preview", ...original);
        const originalApply = await apply(original, originalPreview);
        const acceptedOrigin = await command(
          "reconcile",
          "--batch",
          originalPreview.batchId,
        );
        await command(
          "accept",
          "--batch",
          originalPreview.batchId,
          "--confirm",
          `ACCEPT ${acceptedOrigin.reconciliationChecksum}`,
        );
        const [id] = await sql`SELECT id FROM content_items`;
        const shared = await sql.begin((tx) =>
          readPilotDestination(tx, "note", id.id),
        );
        const expected = {
          version: shared.version,
          fingerprint: reviewedImportDigest(shared),
        };
        const source = await reviewedSources(
          join(root, "core"),
          {
            "Area.md": sharedText,
            "Project.md": projectText,
            "Tasks.md": taskText,
          },
          (notes, report) => {
            const area = notes.find(
              ({ sourcePath }) => sourcePath === "Area.md",
            );
            const project = notes.find(
              ({ sourcePath }) => sourcePath === "Project.md",
            );
            area.reuse = expected;
            const tasks = report.records.filter(
              ({ kind, task }) =>
                kind === "task" && task.text.startsWith("Reviewed"),
            );
            return {
              projects: [
                {
                  ...project,
                  state: "paused",
                  lastDecision: "Reviewed last decision.",
                  nextAction: "Reviewed next task",
                  checkpointAt: "2026-03-14T09:00:00.000Z",
                  sourceLinkKeys: [area.sourceKey],
                },
              ],
              quests: tasks.map(({ key: sourceKey, sourcePath, task }) => ({
                sourceKey,
                sourcePath,
                projectSourceKey: project.sourceKey,
                ...(task.toggle === " "
                  ? {
                      blockedReason: "Fixture review pending",
                      targetStartDate: "2026-03-15",
                    }
                  : {}),
              })),
            };
          },
        );

        const preview = await command("preview", ...source);
        assert.deepEqual(await command("preview", ...source), preview);
        assert.deepEqual(preview.counts, {
          projects: 1,
          quests: 2,
          notes: 3,
          links: 0,
          attachments: 0,
        });
        await assert.rejects(
          command("apply", ...source),
          /approval is missing or stale/,
        );
        const first = await apply(source, preview);
        const replay = await command("apply", ...source);
        assert.equal(first.mode, "applied");
        assert.equal(replay.mode, "replay");
        assert.equal(replay.applyReceiptChecksum, first.applyReceiptChecksum);
        const inspect = await command("inspect", "--batch", preview.batchId);
        assert.equal(inspect.mode, "inspected");
        assert.equal(
          inspect.entries.filter(({ status }) => status === "unchanged").length,
          1,
        );

        const quests =
          await sql`SELECT title, status, blocked_reason, target_start_date::text FROM quests ORDER BY title`;
        assert.deepEqual(Array.from(quests), [
          {
            title: "Reviewed finished task",
            status: "done",
            blocked_reason: null,
            target_start_date: null,
          },
          {
            title: "Reviewed next task",
            status: "ready",
            blocked_reason: "Fixture review pending",
            target_start_date: "2026-03-15",
          },
        ]);
        const [project] =
          await sql`SELECT id, state, last_decision, next_action FROM projects`;
        assert.equal(project.state, "paused");
        assert.equal(project.last_decision, "Reviewed last decision.");
        assert.equal(project.next_action, "Reviewed next task");
        assert.equal(
          (
            await sql`SELECT item_id FROM project_library_items WHERE project_id=${project.id} AND item_id=${id.id}`
          ).length,
          1,
        );
        assert.equal(
          (
            await sql`SELECT ql.item_id FROM quest_library_items ql JOIN content_items ci ON ci.id=ql.item_id WHERE ci.original_body=${taskText}`
          ).length,
          2,
        );

        const reconciled = await command(
          "reconcile",
          "--batch",
          preview.batchId,
        );
        assert.equal(
          (
            await command(
              "accept",
              "--batch",
              preview.batchId,
              "--confirm",
              `ACCEPT ${reconciled.reconciliationChecksum}`,
            )
          ).mode,
          "accepted",
        );
        const selectionFile = join(root, "selection.json");
        await writeFile(
          selectionFile,
          JSON.stringify({ version: 1, acceptedBatchIds: [preview.batchId] }),
        );
        const output = join(root, "accepted");
        const exported = await exportSelectedBundle({
          selectionFile,
          databaseUrl: url,
          assetRoot,
          exportRoot: root,
          output,
          acceptedImport: true,
        });
        assert.equal(exported.recordCounts.content_items, 3);
        assert.equal(exported.recordCounts.quests, 2);
        assert.equal(exported.recordCounts.import_batches, 1);
        const target = await createDisposableDatabase(
          "momentum_m20_core_family",
        );
        try {
          const restore = () =>
            restoreSelectedBundle({
              sandbox: target.restoreSandbox,
              bundleDirectory: output,
              assetRoot: target.assetRoot,
            });
          assert.equal((await restore()).mode, "restored");
          assert.equal((await restore()).mode, "replay");
          const [canonical] =
            await target.sql`SELECT id, original_body, version FROM content_items WHERE id=${id.id}`;
          assert.deepEqual(canonical, {
            id: id.id,
            original_body: sharedText,
            version: shared.version,
          });
        } finally {
          await target.close();
        }

        const newRelation = randomUUID();
        await sql`INSERT INTO note_relations (
        id, request_id, caller_id, source_item_id, source_version,
        source_checksum, occurrence_locator, raw_target,
        relation_type, target_status, anchor_status
      ) VALUES (
        ${newRelation}, ${newRelation}, ${newRelation}, ${id.id}, ${shared.version},
        ${sha(sharedText)}, 'line:1:0', 'Later fixture link', 'link', 'unresolved', 'none'
      )`;
        const widerGraph = await command("inspect", "--batch", preview.batchId);
        assert.equal(
          widerGraph.entries.filter(
            ({ reason }) => reason === "destination-changed",
          ).length,
          1,
        );
        await assert.rejects(
          exportSelectedBundle({
            selectionFile,
            databaseUrl: url,
            assetRoot,
            exportRoot: root,
            output: join(root, "unreviewed-graph"),
            acceptedImport: true,
          }),
          /existing note has an unreviewed dependency/,
        );
        await sql`DELETE FROM note_relations WHERE id=${newRelation}`;

        await sql`UPDATE content_items SET version=version+1 WHERE original_body=${taskText}`;
        const changed = await command("inspect", "--batch", preview.batchId);
        assert.equal(
          changed.entries.filter(
            ({ reason }) => reason === "destination-changed",
          ).length,
          1,
        );
        const undo = () =>
          command(
            "rollback",
            "--batch",
            preview.batchId,
            "--confirm",
            `ROLLBACK ${first.applyReceiptChecksum}`,
          );
        assert.equal((await undo()).mode, "needs-review");
        await sql`UPDATE content_items SET version=version-1 WHERE original_body=${taskText}`;
        const earlier = await command(
          "rollback",
          "--batch",
          originalPreview.batchId,
          "--confirm",
          `ROLLBACK ${originalApply.applyReceiptChecksum}`,
        );
        assert.equal(earlier.mode, "needs-review");
        assert.equal((await undo()).mode, "rolled-back");
        const [retained] =
          await sql`SELECT status, original_body, version FROM content_items WHERE id=${id.id}`;
        assert.deepEqual(retained, {
          status: "active",
          original_body: sharedText,
          version: shared.version,
        });
        assert.deepEqual(
          await readFile(join(root, "core/snapshot/Tasks.md")),
          Buffer.from(taskText),
        );
      },
    );
  },
);
