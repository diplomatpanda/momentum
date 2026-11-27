import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  readSelectedProjectGraph,
  UnsupportedReachableStateError,
} from "../scripts/m20-project-export-read.mjs";
import {
  canonicalJson,
  createSyntheticFixture,
  isWithin,
  makeRecords,
  manifestFor,
  validateCanonicalRows,
} from "../scripts/m20-export.mjs";
import {
  publishCanonicalProjection,
  publishNoReplace,
} from "../scripts/m20-project-export-publish.mjs";

test("owner projection forces the existing v3 envelope without changing fixture auto-versioning", () => {
  const fixture = createSyntheticFixture();
  fixture.noteRelations = [];
  const rows = makeRecords(fixture, { schemaVersion: 3 });
  const records = Buffer.from(
    `${rows.map((row) => canonicalJson(row)).join("\n")}\n`,
  );
  const digest = createHash("sha256").update(records).digest("hex");
  const manifest = manifestFor(fixture, rows, digest, { schemaVersion: 3 });
  assert.equal(manifest.schemaVersion, 3);
  assert.equal(manifest.recordCounts.note_relation, 0);
  validateCanonicalRows(rows, manifest);
});

test("portable project records preserve the intended quest and require its relationship", () => {
  const fixture = createSyntheticFixture();
  fixture.projects[0].resumeQuestId = fixture.quests[0].id;
  const verify = () => {
    const rows = makeRecords(fixture, { schemaVersion: 3 });
    const bytes = rows.map((row) => canonicalJson(row)).join("\n") + "\n";
    const manifest = manifestFor(
      fixture,
      rows,
      createHash("sha256").update(bytes).digest("hex"),
      { schemaVersion: 3 },
    );
    validateCanonicalRows(rows, manifest);
    return rows.find(({ type }) => type === "project").record.resumeQuestId;
  };
  assert.equal(verify(), fixture.quests[0].id);
  fixture.projects[0].resumeQuestId = randomUUID();
  assert.throws(verify, /saved quest must be included/);
});

test("projection boundary rejects non-local or nondeterministic selection inputs", async () => {
  await assert.rejects(
    () =>
      readSelectedProjectGraph(null, "not-a-uuid", {
        generatedAt: "2026-01-06T00:00:00.000Z",
      }),
    (error) => error.code === "invalid_project_id",
  );
  await assert.rejects(
    () =>
      readSelectedProjectGraph(null, "00000000-0000-4000-8000-000000000001", {
        ownerKey: "other",
        generatedAt: "2026-01-06T00:00:00.000Z",
      }),
    (error) => error.code === "unsupported_owner",
  );
  await assert.rejects(
    () =>
      readSelectedProjectGraph(null, "00000000-0000-4000-8000-000000000001", {
        generatedAt: "not-a-timestamp",
      }),
    (error) => error.code === "invalid_generated_at",
  );
});

test(
  "synthetic v3 projection publishes once and refuses a destination clobber on Linux",
  { skip: process.platform !== "linux" },
  async () => {
    const fixture = createSyntheticFixture();
    fixture.noteRelations = [];
    const rows = makeRecords(fixture, { schemaVersion: 3 });
    const records = Buffer.from(
      `${rows.map((row) => canonicalJson(row)).join("\n")}\n`,
    );
    const recordsSha256 = createHash("sha256").update(records).digest("hex");
    const manifest = manifestFor(fixture, rows, recordsSha256, {
      schemaVersion: 3,
    });
    const projection = {
      projectId: fixture.projects[0].id,
      manifest,
      rows,
      recordsSha256,
    };
    const root = await mkdtemp(join(tmpdir(), "m20-export-root-"));
    const assets = await mkdtemp(join(tmpdir(), "m20-export-assets-"));
    const parent = join(root, "nested");
    const out = join(parent, "bundle");
    await mkdir(parent, { mode: 0o700 });
    const firstAttachment = fixture.attachments[0];
    const firstAssetPath = join(
      assets,
      firstAttachment.sha256.slice(0, 2),
      firstAttachment.sha256,
    );
    for (const attachment of fixture.attachments) {
      const assetDirectory = join(assets, attachment.sha256.slice(0, 2));
      await mkdir(assetDirectory, { recursive: true, mode: 0o700 });
      await writeFile(
        join(assetDirectory, attachment.sha256),
        attachment.bytes,
        {
          flag: "wx",
        },
      );
    }
    try {
      await assert.rejects(
        () =>
          publishCanonicalProjection(projection, {
            exportRoot: root,
            out: join(tmpdir(), "outside-m20-bundle"),
            assetRoot: assets,
          }),
        (error) => error.code === "output_outside_root",
      );
      await writeFile(firstAssetPath, Buffer.from("tampered"));
      await assert.rejects(
        () =>
          publishCanonicalProjection(projection, {
            exportRoot: root,
            out: join(parent, "tampered-bundle"),
            assetRoot: assets,
          }),
        (error) => error.code === "asset_integrity_mismatch",
      );
      assert.deepEqual(await readdir(parent), []);
      await writeFile(firstAssetPath, firstAttachment.bytes);
      const result = await publishCanonicalProjection(projection, {
        exportRoot: root,
        out,
        assetRoot: assets,
      });
      assert.equal(result.projectId, projection.projectId);
      assert.equal(Object.hasOwn(result, "destination"), false);
      await assert.rejects(
        () =>
          publishCanonicalProjection(projection, {
            exportRoot: root,
            out,
            assetRoot: assets,
          }),
        (error) => error.code === "output_exists",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(assets, { recursive: true, force: true });
    }
  },
);

test(
  "Windows publish remains fail-closed without a proven no-replace primitive",
  { skip: process.platform !== "win32" },
  async () => {
    await assert.rejects(
      () => publishNoReplace("C:\\stage", "C:\\destination"),
      (error) => error.code === "atomic_no_replace_unavailable",
    );
  },
);

test(
  "linux no-replace primitive proves empty-destination and contender collisions",
  { skip: process.platform !== "linux" },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "m20-rename-root-"));
    const parent = join(root, "private-parent");
    await mkdir(parent, { mode: 0o700 });
    const existingDestination = join(parent, "existing");
    const existingStage = join(parent, "existing-stage");
    await mkdir(existingDestination, { mode: 0o700 });
    await mkdir(existingStage, { mode: 0o700 });
    try {
      await assert.rejects(
        () => publishNoReplace(existingStage, existingDestination),
        (error) => error.code === "destination_exists_race",
      );
      await rm(existingDestination, { recursive: true, force: true });

      const destination = join(parent, "contended");
      const stageOne = join(parent, "stage-one");
      const stageTwo = join(parent, "stage-two");
      await mkdir(stageOne, { mode: 0o700 });
      await mkdir(stageTwo, { mode: 0o700 });
      await writeFile(join(stageOne, "winner"), "one", { flag: "wx" });
      await writeFile(join(stageTwo, "winner"), "two", { flag: "wx" });
      const outcomes = await Promise.allSettled([
        publishNoReplace(stageOne, destination),
        publishNoReplace(stageTwo, destination),
      ]);
      assert.equal(
        outcomes.filter((outcome) => outcome.status === "fulfilled").length,
        1,
      );
      const rejected = outcomes.find(
        (outcome) => outcome.status === "rejected",
      );
      assert.equal(rejected.reason.code, "destination_exists_race");
      assert.equal(isWithin(root, destination), true);
      assert.equal(
        ["one", "two"].includes(
          await readFile(join(destination, "winner"), "utf8"),
        ),
        true,
      );
      const remaining = [];
      for (const stage of [stageOne, stageTwo]) {
        try {
          await lstat(stage);
          remaining.push(stage);
        } catch (error) {
          if (error?.code !== "ENOENT") throw error;
        }
      }
      assert.equal(remaining.length, 1);
      await rm(remaining[0], { recursive: true, force: true });
      await rm(destination, { recursive: true, force: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "read projection is one local-owner snapshot and excludes unrelated rows",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    await withDisposableDatabase(
      "momentum_m20_project_read",
      async ({ sql }) => {
        const projectId = randomUUID();
        const unrelatedProjectId = randomUUID();
        const itemId = randomUUID();
        const unrelatedItemId = randomUUID();
        const milestoneId = randomUUID();
        const questId = randomUUID();
        const now = new Date("2026-01-05T12:00:00Z");
        for (const [id, name] of [
          [projectId, "Selected"],
          [unrelatedProjectId, "Unrelated"],
        ])
          await sql`
          INSERT INTO projects (id, owner_key, request_id, name, description, state, created_at, updated_at)
          VALUES (${id}, 'local', ${randomUUID()}, ${name}, '', 'active', ${now}, ${now})
        `;
        for (const [id, title] of [
          [itemId, "Reachable"],
          [unrelatedItemId, "Unrelated"],
        ])
          await sql`
          INSERT INTO content_items (id, owner_key, request_id, kind, title, body, captured_at, created_at, updated_at)
          VALUES (${id}, 'local', ${randomUUID()}, 'Note', ${title}, 'body', ${now}, ${now}, ${now})
        `;
        await sql`
        INSERT INTO project_milestones (id, owner_key, request_id, project_id, title, position)
        VALUES (${milestoneId}, 'local', ${randomUUID()}, ${projectId}, 'First', 0)
      `;
        await sql`
        INSERT INTO quests (id, owner_key, request_id, project_id, title, notes, status, source_item_id, created_at, updated_at, milestone_id)
        VALUES (${questId}, 'local', ${randomUUID()}, ${projectId}, 'Quest', '', 'ready', ${itemId}, ${now}, ${now}, ${milestoneId})
      `;
        await sql`
        INSERT INTO project_library_items (project_id, item_id, created_at)
        VALUES (${projectId}, ${itemId}, ${now})
      `;
        await sql`
        INSERT INTO project_events (id, owner_key, project_id, event_type, payload, created_at)
        VALUES (${randomUUID()}, 'local', ${projectId}, 'project_created', ${sql.json({ name: "Selected" })}, ${now})
      `;
        const first = await readSelectedProjectGraph(sql, projectId, {
          generatedAt: "2026-01-06T00:00:00.000Z",
        });
        const second = await readSelectedProjectGraph(sql, projectId, {
          generatedAt: "2026-01-06T00:00:00.000Z",
        });
        assert.deepEqual(first, second);
        assert.equal(first.manifest.schemaVersion, 3);
        assert.equal(first.manifest.recordCounts.project, 1);
        assert.equal(first.manifest.recordCounts.content_item, 1);
        assert.equal(first.manifest.recordCounts.note_relation, 0);
        assert.equal(
          first.rows.some((row) => row.id === unrelatedProjectId),
          false,
        );
        assert.equal(
          first.rows.some((row) => row.id === unrelatedItemId),
          false,
        );
      },
    );
  },
);

test(
  "reachable preview state fails closed while unrelated preview state is ignored",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    await withDisposableDatabase(
      "momentum_m20_prj_unsupported",
      async ({ sql }) => {
        const projectId = randomUUID();
        const itemId = randomUUID();
        const unrelatedItemId = randomUUID();
        const now = new Date("2026-01-05T12:00:00Z");
        await sql`
        INSERT INTO projects (id, owner_key, request_id, name, description, state, created_at, updated_at)
        VALUES (${projectId}, 'local', ${randomUUID()}, 'Selected', '', 'active', ${now}, ${now})
      `;
        for (const id of [itemId, unrelatedItemId])
          await sql`
          INSERT INTO content_items (id, owner_key, request_id, kind, title, body, captured_at, created_at, updated_at)
          VALUES (${id}, 'local', ${randomUUID()}, 'Note', 'Note', 'body', ${now}, ${now}, ${now})
        `;
        await sql`INSERT INTO project_library_items (project_id, item_id, created_at) VALUES (${projectId}, ${itemId}, ${now})`;
        await sql`
          INSERT INTO library_item_previews (item_id, request_id, source_url)
          VALUES (${unrelatedItemId}, ${randomUUID()}, 'https://example.test/source')
        `;
        const options = { generatedAt: "2026-01-06T00:00:00.000Z" };
        await readSelectedProjectGraph(sql, projectId, options);
        await sql`
          INSERT INTO library_item_previews (item_id, request_id, source_url)
          VALUES (${itemId}, ${randomUUID()}, 'https://example.test/source')
        `;
        await assert.rejects(
          () => readSelectedProjectGraph(sql, projectId, options),
          (error) => {
            assert.ok(error instanceof UnsupportedReachableStateError);
            assert.equal(error.details.family, "library_item_preview");
            assert.deepEqual(error.details.ids, [itemId]);
            return true;
          },
        );
      },
    );
  },
);

test(
  "note relation traversal does not leak an unrelated inbound backlink",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    await withDisposableDatabase(
      "momentum_m20_project_backlink",
      async ({ sql }) => {
        const projectId = randomUUID();
        const reachableId = randomUUID();
        const unrelatedSourceId = randomUUID();
        const now = new Date("2026-01-05T12:00:00Z");
        await sql`
        INSERT INTO projects (id, owner_key, request_id, name, description, state, created_at, updated_at)
        VALUES (${projectId}, 'local', ${randomUUID()}, 'Selected', '', 'active', ${now}, ${now})
      `;
        for (const [id, title] of [
          [reachableId, "Reachable"],
          [unrelatedSourceId, "Unrelated source"],
        ])
          await sql`
          INSERT INTO content_items (id, owner_key, request_id, kind, title, body, captured_at, created_at, updated_at)
          VALUES (${id}, 'local', ${randomUUID()}, 'Note', ${title}, 'body', ${now}, ${now}, ${now})
        `;
        await sql`INSERT INTO project_library_items (project_id, item_id, created_at) VALUES (${projectId}, ${reachableId}, ${now})`;
        await sql`
        INSERT INTO note_relations
          (id, owner_key, request_id, caller_id, source_item_id, source_version, source_checksum,
           occurrence_locator, raw_target, relation_type, target_item_id, target_status, anchor_status)
        VALUES
          (${randomUUID()}, 'local', ${randomUUID()}, 'unrelated:backlink', ${unrelatedSourceId}, 1,
           ${"a".repeat(64)}, 'line:1:0', 'Reachable', 'link', ${reachableId}, 'resolved', 'none')
      `;
        const projection = await readSelectedProjectGraph(sql, projectId, {
          generatedAt: "2026-01-06T00:00:00.000Z",
        });
        assert.equal(projection.manifest.recordCounts.note_relation, 0);
        assert.equal(projection.manifest.recordCounts.content_item, 1);
        assert.equal(
          projection.rows.some((row) => row.id === unrelatedSourceId),
          false,
        );
      },
    );
  },
);

test(
  "artifact provenance is normalized from its immutable owning run scope",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    await withDisposableDatabase(
      "momentum_m20_prj_provenance",
      async ({ sql }) => {
        const projectId = randomUUID();
        const itemId = randomUUID();
        const questId = randomUUID();
        const runId = randomUUID();
        const artifactId = randomUUID();
        const sourceBody = "Source body preserved by the immutable run scope.";
        const artifactBody = "Accepted claim [source 1].";
        const now = new Date("2026-01-05T12:00:00Z");
        const sourceChecksum = createHash("sha256")
          .update(sourceBody)
          .digest("hex");
        const artifactChecksum = createHash("sha256")
          .update(artifactBody)
          .digest("hex");
        const agentId = "b2d3b6a5-9e68-4f49-8c1d-5c2f3e0d7a04";
        await sql`
        INSERT INTO projects (id, owner_key, request_id, name, description, state, created_at, updated_at)
        VALUES (${projectId}, 'local', ${randomUUID()}, 'Selected', '', 'active', ${now}, ${now})
      `;
        await sql`
        INSERT INTO content_items (id, owner_key, request_id, kind, title, body, version, captured_at, created_at, updated_at)
        VALUES (${itemId}, 'local', ${randomUUID()}, 'Note', 'Source', ${sourceBody}, 1, ${now}, ${now}, ${now})
      `;
        await sql`INSERT INTO project_library_items (project_id, item_id, created_at) VALUES (${projectId}, ${itemId}, ${now})`;
        await sql`
        INSERT INTO quests (id, owner_key, request_id, project_id, title, notes, status, source_item_id, created_at, updated_at)
        VALUES (${questId}, 'local', ${randomUUID()}, ${projectId}, 'Quest', '', 'done', ${itemId}, ${now}, ${now})
      `;
        const scope = {
          kind: "quest",
          items: [
            {
              id: itemId,
              version: 1,
              title: "Source",
              body: sourceBody,
              bodySha256: sourceChecksum,
            },
          ],
        };
        await sql`
        INSERT INTO agent_runs
          (id, owner_key, quest_id, run_kind, agent_id, request_id, scenario, status, review_state,
           scope, version, created_at, updated_at, started_at, finished_at)
        VALUES
          (${runId}, 'local', ${questId}, 'quest', ${agentId}, ${randomUUID()}, 'draft', 'completed', 'accepted',
           ${sql.json(scope)}, 1, ${now}, ${now}, ${now}, ${now})
      `;
        await sql`
        INSERT INTO run_artifacts (id, run_id, body, checksum, created_at)
        VALUES (${artifactId}, ${runId}, ${artifactBody}, ${artifactChecksum}, ${now})
      `;
        const projection = await readSelectedProjectGraph(sql, projectId, {
          generatedAt: "2026-01-06T00:00:00.000Z",
        });
        const artifact = projection.rows.find((row) => row.type === "artifact");
        assert.ok(artifact);
        assert.deepEqual(artifact.record.provenance.sources, [
          {
            id: itemId,
            version: 1,
            title: "Source",
            body: sourceBody,
            checksum: sourceChecksum,
          },
        ]);
        assert.equal(artifact.record.provenance.citations[0].sourceId, itemId);
        assert.equal(
          artifact.record.provenance.citations[0].sourceChecksum,
          sourceChecksum,
        );
      },
    );
  },
);

test(
  "0023 source rejects reachable template provenance and receipts without blocking unrelated templates",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    await withDisposableDatabase("m20_template_source", async ({ sql }) => {
      const projectId = randomUUID();
      const unrelatedId = randomUUID();
      const questId = randomUUID();
      const templateId = randomUUID();
      const questTemplateId = randomUUID();
      const generatedAt = "2026-01-06T00:00:00.000Z";
      const read = () =>
        readSelectedProjectGraph(sql, projectId, { generatedAt });
      for (const project of [projectId, unrelatedId]) {
        await sql`
          INSERT INTO projects (id, request_id, name, created_at, updated_at)
          VALUES (${project}, ${randomUUID()}, 'Synthetic workspace', now(), now())
        `;
      }
      await sql`
        INSERT INTO quests (id, request_id, project_id, title, created_at, updated_at)
        VALUES (${questId}, ${randomUUID()}, ${projectId}, 'Synthetic quest', now(), now())
      `;
      await sql`
        INSERT INTO project_templates (id, request_id, name, created_at, updated_at)
        VALUES (${templateId}, ${randomUUID()}, 'Synthetic template', now(), now())
      `;
      await sql`
        INSERT INTO quest_templates (id, request_id, project_template_id, title, created_at, updated_at)
        VALUES (${questTemplateId}, ${randomUUID()}, ${templateId}, 'Synthetic quest template', now(), now())
      `;
      const receiptId = randomUUID();
      await sql`
        INSERT INTO template_apply_receipts
          (request_id, mode, project_template_id, template_version, payload_hash,
           normalized_payload, project_id, quest_ids, created_at)
        VALUES (${receiptId}, 'project', ${templateId}, 1, repeat('a',64), '{}'::jsonb,
                ${unrelatedId}, '{}'::uuid[], now())
      `;
      assert.equal((await read()).manifest.recordCounts.project, 1);
      const unsupported = (error) =>
        error instanceof UnsupportedReachableStateError &&
        error.details.family === "workspace_template_state";
      await sql`
        UPDATE projects SET source_template_id=${templateId},
          source_template_kind='project', source_template_version=1 WHERE id=${projectId}
      `;
      await assert.rejects(read, unsupported);
      await sql`
        UPDATE projects SET source_template_id=NULL, source_template_kind=NULL,
          source_template_version=NULL WHERE id=${projectId}
      `;
      await sql`
        UPDATE quests SET source_template_id=${questTemplateId},
          source_template_kind='quest', source_template_version=1 WHERE id=${questId}
      `;
      await assert.rejects(read, unsupported);
      await sql`
        UPDATE quests SET source_template_id=NULL, source_template_kind=NULL,
          source_template_version=NULL WHERE id=${questId}
      `;
      await sql`
        UPDATE template_apply_receipts SET quest_ids=ARRAY[${questId}::uuid]
        WHERE request_id=${receiptId}
      `;
      await assert.rejects(read, unsupported);
    });
  },
);

test(
  "0027 selected v3 export keeps default projects usable and refuses linked portfolio state",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    await withDisposableDatabase("m20_pf_export", async ({ sql }) => {
      const projectId = randomUUID();
      const questId = randomUUID();
      const projectEventId = randomUUID();
      const projectUpdateEventId = randomUUID();
      const questEventId = randomUUID();
      const receiptId = randomUUID();
      const generatedAt = "2026-01-06T00:00:00.000Z";
      await sql`
        INSERT INTO projects (id, request_id, name, created_at, updated_at)
        VALUES (${projectId}, ${randomUUID()}, 'Portfolio source project', now(), now())
      `;
      await sql`
        INSERT INTO quests (id, request_id, project_id, title, created_at, updated_at)
        VALUES (${questId}, ${randomUUID()}, ${projectId}, 'Portfolio source quest', now(), now())
      `;
      const read = () =>
        readSelectedProjectGraph(sql, projectId, { generatedAt });
      const rejectFamily = (family, id) =>
        assert.rejects(
          read,
          (error) =>
            error instanceof UnsupportedReachableStateError &&
            error.details.family === family &&
            error.details.ids.includes(id),
        );

      const unaffected = await read();
      assert.equal(unaffected.manifest.schemaVersion, 3);
      const unrelatedReceiptId = randomUUID();
      await sql`
        INSERT INTO portfolio_batch_receipts
          (owner_key, request_id, fingerprint, http_status, result_json)
        VALUES
          ('local', ${unrelatedReceiptId}, ${"b".repeat(64)}, 409, ${sql.json({
            requestId: unrelatedReceiptId,
            outcome: "conflict",
            applied: [],
            conflicts: [
              { kind: "project", id: randomUUID(), reason: "missing" },
            ],
          })})
      `;
      assert.deepEqual(await read(), unaffected);
      await sql`UPDATE portfolio_batch_receipts SET result_json='{}' WHERE request_id=${unrelatedReceiptId}`;
      await rejectFamily("portfolio_batch_receipt", unrelatedReceiptId);
      await sql`DELETE FROM portfolio_batch_receipts WHERE request_id=${unrelatedReceiptId}`;
      await sql`UPDATE projects SET priority=2 WHERE id=${projectId}`;
      await rejectFamily("portfolio_project_fields", projectId);
      await sql`
        UPDATE projects
        SET priority=0, target_start_date=NULL, target_end_date=NULL
        WHERE id=${projectId}
      `;
      await sql`UPDATE quests SET target_start_date='2026-02-01' WHERE id=${questId}`;
      await rejectFamily("portfolio_quest_fields", questId);
      await sql`
        UPDATE quests
        SET priority=0, target_start_date=NULL, target_end_date=NULL
        WHERE id=${questId}
      `;
      await sql`
        INSERT INTO project_events
          (id, owner_key, project_id, event_type, payload, created_at)
        VALUES
          (${projectEventId}, 'local', ${projectId}, 'portfolio_batch_applied', '{}'::jsonb, now())
      `;
      await rejectFamily("portfolio_project_event", projectEventId);
      await sql`DELETE FROM project_events WHERE id=${projectEventId}`;
      await sql`
        INSERT INTO project_events
          (id, owner_key, project_id, event_type, payload, created_at)
        VALUES
          (${projectUpdateEventId}, 'local', ${projectId}, 'project_updated', ${sql.json(
            {
              from: "active",
              to: "active",
              name: {
                from: "Portfolio source project",
                to: "Portfolio source project",
              },
              descriptionChanged: false,
              priority: { from: 0, to: 2 },
              targetWindow: {
                from: { start: null, end: null },
                to: { start: "2026-02-01", end: null },
              },
            },
          )}, now())
      `;
      await rejectFamily("portfolio_project_event", projectUpdateEventId);
      await sql`DELETE FROM project_events WHERE id=${projectUpdateEventId}`;
      await sql`
        INSERT INTO quest_events
          (id, owner_key, quest_id, sequence, event_type, payload, request_id, created_at)
        VALUES
          (${questEventId}, 'local', ${questId}, 1, 'portfolio_batch_applied', '{}', ${randomUUID()}, now())
      `;
      await rejectFamily("portfolio_quest_event", questEventId);
      await sql`DELETE FROM quest_events WHERE id=${questEventId}`;
      await sql`
        INSERT INTO portfolio_batch_receipts
          (owner_key, request_id, fingerprint, http_status, result_json)
        VALUES
          ('local', ${receiptId}, ${"a".repeat(64)}, 200, ${sql.json({
            requestId: receiptId,
            replayed: false,
            outcome: "applied",
            applied: [{ kind: "quest", id: questId, version: 2 }],
            conflicts: [],
          })})
      `;
      await rejectFamily("portfolio_batch_receipt", receiptId);
    });
  },
);

test(
  "0038 project export fails closed for linked review Stage and Priority values",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    await withDisposableDatabase(
      "m20_generated_properties",
      async ({ sql }) => {
        const projectId = randomUUID();
        const itemId = randomUUID();
        await sql`
        INSERT INTO projects (id, request_id, name, created_at, updated_at)
        VALUES (${projectId}, ${randomUUID()}, 'Generated boundary project', now(), now())
      `;
        await sql`
        INSERT INTO content_items
          (id, request_id, kind, title, body, captured_at, created_at, updated_at)
        VALUES
          (${itemId}, ${randomUUID()}, 'Note', 'Boundary note', 'Body', now(), now(), now())
      `;
        await sql`
        INSERT INTO project_library_items (project_id, item_id)
        VALUES (${projectId}, ${itemId})
      `;
        const read = () =>
          readSelectedProjectGraph(sql, projectId, {
            generatedAt: "2026-01-06T00:00:00.000Z",
          });
        await read();
        await sql`
        UPDATE content_items
        SET review_stage = 'ready', review_priority = 1
        WHERE id = ${itemId}
      `;
        await assert.rejects(
          read,
          (error) =>
            error instanceof UnsupportedReachableStateError &&
            error.details.family === "generated_collection_properties" &&
            error.details.ids.includes(itemId),
        );
      },
    );
  },
);
