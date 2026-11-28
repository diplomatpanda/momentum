import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import postgres from "postgres";
import test from "node:test";
import { approveHqMigrationPlan } from "../scripts/vault/hq-apply.mjs";
import { assertHqGraphRecoveryBoundary } from "../scripts/m20-project-export-read.mjs";
import {
  applyHqGraphMigration,
  approveHqGraphMigrationPlan,
  buildHqGraphMigrationPlan,
  rollbackHqGraphMigration,
} from "../scripts/vault/hq-graph.mjs";
import { destinationId } from "../scripts/vault/pilot-destinations.mjs";

const rootUrl = process.env.HQ_GRAPH_TEST_DATABASE_URL;
const digest = (value) => createHash("sha256").update(value).digest("hex");

async function migrate(sql) {
  await sql`CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
  const files = (await readdir(path.resolve("migrations")))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const file of files) {
    const id = file.slice(0, -4);
    if ((await sql`SELECT 1 FROM schema_migrations WHERE id=${id}`).length)
      continue;
    await sql.begin(async (tx) => {
      await tx.unsafe(await readFile(path.resolve("migrations", file), "utf8"));
      await tx`INSERT INTO schema_migrations (id) VALUES (${id})`;
    });
  }
}

test(
  "HQ graph applies, replays, preserves owner edits, and rolls back",
  { skip: !rootUrl, timeout: 120_000 },
  async () => {
    const admin = postgres(rootUrl, { max: 1, prepare: false });
    const database = `hq_graph_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
    await admin.unsafe(`CREATE DATABASE "${database}"`);
    const target = new URL(rootUrl);
    target.pathname = `/${database}`;
    const sql = postgres(String(target), { max: 1, prepare: false });
    const snapshot = path.join(tmpdir(), `momentum-hq-graph-${database}`);
    const assetRoot = path.join(
      tmpdir(),
      `momentum-hq-graph-assets-${database}`,
    );
    const noteBytes = Buffer.from(
      "# Source\n[[Missing]]\n![[img.png]]\n![[img.png]]\n",
    );
    const imageBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const sourceId = destinationId("note", "note:source");
    try {
      await migrate(sql);
      await mkdir(snapshot, { recursive: true });
      await mkdir(assetRoot, { recursive: true });
      await writeFile(path.join(snapshot, "Source.md"), noteBytes);
      await writeFile(path.join(snapshot, "img.png"), imageBytes);
      await sql`INSERT INTO content_items (id, owner_key, request_id, kind, title, body, original_body, status, captured_at, created_at, updated_at, version) VALUES (${sourceId}, 'local', ${randomUUID()}, 'Note', 'Source', ${noteBytes.toString()}, ${noteBytes.toString()}, 'active', now(), now(), now(), 1)`;
      const sourceChecksum = digest(noteBytes);
      const imageChecksum = digest(imageBytes);
      const canonical = approveHqMigrationPlan({
        format: "momentum-hq-migration-v1",
        version: 1,
        status: "preview",
        writerAuthorized: false,
        batchId: "11111111-1111-4111-8111-111111111111",
        contract: {
          sourceFingerprint: "a".repeat(64),
          manifestChecksum: "b".repeat(64),
          planChecksum: "0".repeat(64),
          batchId: "11111111-1111-4111-8111-111111111111",
        },
        entries: [
          {
            sourceKey: "note:source",
            sourcePath: "Source.md",
            sourceChecksum,
            entryKind: "note",
            mapping: { title: "Source" },
            destinationId: sourceId,
          },
        ],
      });
      const preview = {
        format: "momentum-hq-migration-preview-v1",
        source: { fingerprint: "c".repeat(64) },
        sourceFiles: [
          { path: "Source.md", sha256: sourceChecksum, size: noteBytes.length },
          { path: "img.png", sha256: imageChecksum, size: imageBytes.length },
        ],
        notes: [{ key: "note:source", path: "Source.md" }],
        dryRunEvidence: {
          relationships: [
            {
              sourceKey: "note:path:source.md",
              sourceChecksum,
              occurrenceLocator: "line:2:0",
              rawReference: "[[Missing]]",
              rawTarget: "Missing",
              relationType: "link",
              status: "unresolved",
              anchorStatus: "none",
              candidates: ["note:missing"],
            },
          ],
          attachments: [0, 1].map((position) => ({
            sourceKey: "note:path:source.md",
            sourceChecksum,
            occurrenceLocator: `line:${position + 3}:0`,
            rawReference: "![[img.png]]",
            rawTarget: "img.png",
            sourcePath: "img.png",
            position,
            status: "hashed",
            sha256: imageChecksum,
            size: imageBytes.length,
            caption: position ? "second" : "first",
          })),
        },
      };
      const plan = approveHqGraphMigrationPlan(
        buildHqGraphMigrationPlan(preview, {
          batchId: "22222222-2222-4222-8222-222222222222",
          canonicalPlan: canonical,
        }),
      );
      const applied = await applyHqGraphMigration(sql, plan, {
        snapshot,
        assetRoot,
      });
      assert.equal(applied.mode, "applied");
      await assert.rejects(
        () => assertHqGraphRecoveryBoundary(sql),
        (error) =>
          error.code === "unsupported_hq_graph_recovery" &&
          /whole PostgreSQL dump\/restore/.test(error.message),
      );
      assert.equal(
        (await sql`SELECT count(*)::int AS n FROM note_relations`)[0].n,
        1,
      );
      assert.equal(
        (await sql`SELECT count(*)::int AS n FROM content_item_attachments`)[0]
          .n,
        2,
      );
      assert.equal(
        (
          await sql`SELECT count(*)::int AS n FROM content_item_gallery_occurrences`
        )[0].n,
        2,
      );
      assert.equal(
        (await sql`SELECT count(*)::int AS n FROM content_asset_blobs`)[0].n,
        1,
      );
      assert.equal(
        (await applyHqGraphMigration(sql, plan, { snapshot, assetRoot })).mode,
        "replay",
      );
      const [relation] = await sql`SELECT id FROM note_relations`;
      await sql`UPDATE note_relations SET raw_label='owner edit' WHERE id=${relation.id}`;
      assert.equal(
        (await rollbackHqGraphMigration(sql, plan.batchId)).mode,
        "needs-review",
      );
      await sql`UPDATE note_relations SET raw_label=NULL WHERE id=${relation.id}`;
      assert.equal(
        (await rollbackHqGraphMigration(sql, plan.batchId)).mode,
        "rolled-back",
      );
      assert.equal(
        (await sql`SELECT count(*)::int AS n FROM note_relations`)[0].n,
        0,
      );
      assert.equal(
        (await sql`SELECT count(*)::int AS n FROM content_item_attachments`)[0]
          .n,
        0,
      );
      assert.equal(
        (
          await sql`SELECT count(*)::int AS n FROM content_item_gallery_occurrences`
        )[0].n,
        0,
      );
    } finally {
      await sql.end({ timeout: 5 });
      await admin.unsafe(`DROP DATABASE "${database}" WITH (FORCE)`);
      await admin.end({ timeout: 5 });
      await rm(snapshot, { recursive: true, force: true });
      await rm(assetRoot, { recursive: true, force: true });
    }
  },
);
