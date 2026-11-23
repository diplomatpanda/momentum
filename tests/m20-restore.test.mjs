import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  canonicalJson,
  exportSyntheticFixture,
} from "../scripts/m20-export.mjs";
import {
  buildRestorePlan,
  dryRunRestore,
  restoreToDisposable,
} from "../scripts/m20-restore.mjs";

const digest = (value) => createHash("sha256").update(value).digest("hex");

async function tempDirectory() {
  return mkdtemp(join(tmpdir(), "momentum-m20-restore-"));
}

async function rewriteRecords(bundle, rows, manifestPatch = () => {}) {
  const bytes = Buffer.from(
    rows.map((row) => canonicalJson(row)).join("\n") + "\n",
    "utf8",
  );
  await writeFile(join(bundle, "records.jsonl"), bytes);
  const manifestPath = join(bundle, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.recordsSha256 = digest(bytes);
  manifestPatch(manifest);
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
}

test("dry-run builds the bounded synthetic restore plan without DATABASE_URL or attachment writes", async () => {
  const root = await tempDirectory();
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = "must-not-be-read";
  try {
    const bundle = join(root, "bundle");
    await exportSyntheticFixture(bundle);
    const plan = await buildRestorePlan(bundle);
    assert.equal(
      plan.orderedRows.some((row) => row.type === "attachment"),
      false,
    );
    assert.equal(plan.pendingAttachments.length, 1);
    assert.equal(
      plan.pendingAttachments[0].status,
      "pending_m24_attachment_contract",
    );
    assert.equal(
      plan.orderedRows.some((row) => row.type === "quest_prerequisite"),
      true,
    );
    assert.equal(
      plan.orderedRows.some((row) => row.type === "run_event"),
      true,
    );
    const acceptedArtifact = plan.rows.find(
      (row) => row.type === "artifact" && row.id.endsWith("00b"),
    );
    assert.equal(
      acceptedArtifact.record.provenance.citations[0].marker,
      "[SOURCE 1]",
    );
    assert.equal(
      acceptedArtifact.record.provenance.unknownMarkers[0],
      "[source 9]",
    );
    const dryRun = await dryRunRestore(bundle);
    assert.equal(dryRun.mode, "dry_run");
    assert.deepEqual(dryRun.restoreOrder.slice(0, 4), [
      "content_item",
      "project",
      "milestone",
      "quest",
    ]);
    assert.equal(dryRun.pendingAttachments.length, 1);
    assert.equal(
      (await readFile(join(bundle, "manifest.json"), "utf8")).length > 0,
      true,
    );
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test("dry-run rejects an unsupported schema before any destination work", async () => {
  const root = await tempDirectory();
  try {
    const bundle = join(root, "unsupported");
    await exportSyntheticFixture(bundle);
    const manifestPath = join(bundle, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    manifest.schemaVersion = 999;
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    await assert.rejects(
      () => dryRunRestore(bundle),
      /unsupported manifest contract/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test(
  "disposable restore is transactional, reports pending attachments, and replays equal state",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    try {
      const goodBundle = join(root, "good");
      await exportSyntheticFixture(goodBundle);
      await withDisposableDatabase("momentum_m20_restore", async (database) => {
        const first = await restoreToDisposable({
          sql: database.sql,
          bundleDirectory: goodBundle,
          destinationName: database.name,
          disposable: true,
        });
        assert.equal(first.mode, "restored");
        assert.equal(first.pendingAttachments.length, 1);
        assert.equal(first.restoredRecords, 16);
        const replay = await restoreToDisposable({
          sql: database.sql,
          bundleDirectory: goodBundle,
          destinationName: database.name,
          disposable: true,
        });
        assert.equal(replay.mode, "replay");
        const [counts] = await database.sql`
          SELECT
            (SELECT count(*) FROM projects) AS projects,
            (SELECT count(*) FROM quests) AS quests,
            (SELECT count(*) FROM quest_prerequisites) AS prerequisites,
            (SELECT count(*) FROM run_events) AS run_events,
            (SELECT count(*) FROM run_artifacts) AS artifacts
        `;
        assert.deepEqual(
          Object.fromEntries(
            Object.entries(counts).map(([key, value]) => [key, Number(value)]),
          ),
          {
            projects: 1,
            quests: 2,
            prerequisites: 1,
            run_events: 2,
            artifacts: 2,
          },
        );
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "failed predecessor insert rolls back and a valid retry succeeds",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const root = await tempDirectory();
    try {
      const badBundle = join(root, "bad");
      const goodBundle = join(root, "good");
      await exportSyntheticFixture(badBundle);
      await exportSyntheticFixture(goodBundle);
      const rows = (await readFile(join(badBundle, "records.jsonl"), "utf8"))
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line));
      const milestoneIndex = rows.findIndex((row) => row.type === "milestone");
      const duplicate = structuredClone(rows[milestoneIndex]);
      duplicate.id = "00000000-0000-4000-8000-000000000011";
      duplicate.record.id = duplicate.id;
      duplicate.recordSha256 = digest(
        canonicalJson({
          type: duplicate.type,
          id: duplicate.id,
          record: duplicate.record,
        }),
      );
      rows.splice(milestoneIndex + 1, 0, duplicate);
      await rewriteRecords(badBundle, rows, (manifest) => {
        manifest.recordCounts.milestone += 1;
      });
      await withDisposableDatabase(
        "momentum_m20_rollback",
        async (database) => {
          await assert.rejects(
            () =>
              restoreToDisposable({
                sql: database.sql,
                bundleDirectory: badBundle,
                destinationName: database.name,
                disposable: true,
              }),
            /duplicate key|project_milestones/,
          );
          const [afterFailure] = await database.sql`
          SELECT count(*) AS count FROM projects
        `;
          assert.equal(Number(afterFailure.count), 0);
          const retry = await restoreToDisposable({
            sql: database.sql,
            bundleDirectory: goodBundle,
            destinationName: database.name,
            disposable: true,
          });
          assert.equal(retry.mode, "restored");
        },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
