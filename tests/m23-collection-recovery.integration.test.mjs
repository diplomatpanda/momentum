import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createJiti } from "jiti";
import test from "node:test";
import { withDisposableDatabase } from "./disposable-database.mjs";
import {
  exportSelectedBundle,
  expectedMigrations,
  PEOPLE_FOLLOW_UP_MIGRATION,
  restoreSelectedBundle,
  validateSelectedBundle,
} from "../scripts/m20-selection.mjs";
import { digestRecovery } from "../scripts/m20-selection-contract.mjs";

const migration = "0038_generated_collection_persistence";
const followUpMigration = PEOPLE_FOLLOW_UP_MIGRATION;
const makeJiti = () =>
  createJiti(fileURLToPath(import.meta.url), {
    moduleCache: false,
    alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
  });

const rule = () => ({
  version: 1,
  kind: "property-filter",
  clauses: [{ property: "stage", operator: "equals", value: "ready" }],
  sort: [{ property: "priority", direction: "asc" }],
  limit: 100,
});

async function addNote(sql, id, title, body, stage, priority) {
  await sql`INSERT INTO content_items
    (id,request_id,kind,title,body,tags,status,review_stage,review_priority,
     captured_at,created_at,updated_at,version)
    VALUES(${id},${randomUUID()},'Note',${title},${body},ARRAY['fixture'],
      'active',${stage},${priority},now(),now(),now(),1)`;
}

async function seedWorkspace(sql, asset) {
  const ids = {
    generated: randomUUID(),
    manual: randomUUID(),
    source: randomUUID(),
    newSource: randomUUID(),
    unrelated: randomUUID(),
    attachment: randomUUID(),
    linked: randomUUID(),
    pin: randomUUID(),
    removed: randomUUID(),
    project: randomUUID(),
    quest: randomUUID(),
    person: randomUUID(),
    interaction: randomUUID(),
    interactionVersion: randomUUID(),
  };
  await addNote(
    sql,
    ids.generated,
    "Generated candidate",
    "Generated body",
    "ready",
    1,
  );
  await addNote(sql, ids.source, "Source note", "Source note body", null, null);
  await addNote(
    sql,
    ids.newSource,
    "Updated source",
    "Updated source body",
    null,
    null,
  );
  await addNote(
    sql,
    ids.unrelated,
    "Unrelated project note",
    "Unrelated body",
    null,
    null,
  );
  await addNote(sql, ids.linked, "Linked note", "Linked body", null, null);
  await addNote(sql, ids.pin, "Pinned note", "Pinned body", null, null);
  await addNote(sql, ids.removed, "Removed note", "Removed body", null, null);

  await sql`INSERT INTO projects
    (id,request_id,name,description,created_at,updated_at)
    VALUES(${ids.project},${randomUUID()},'Fixture project','Linked project',now(),now())`;
  await sql`INSERT INTO quests
    (id,request_id,project_id,title,notes,created_at,updated_at)
    VALUES(${ids.quest},${randomUUID()},${ids.project},'Fixture quest','Linked quest',now(),now())`;
  await sql`INSERT INTO project_library_items(project_id,item_id)
    VALUES(${ids.project},${ids.generated}),(${ids.project},${ids.unrelated})`;
  await sql`INSERT INTO quest_library_items(quest_id,item_id)
    VALUES(${ids.quest},${ids.generated})`;
  await sql`INSERT INTO people
    (id,request_id,display_name,normalized_display_name,contact_channels,notes,created_at,updated_at)
    VALUES(${ids.person},${randomUUID()},'Fixture Person','fixture person','[]'::jsonb,'',now(),now())`;
  await sql`INSERT INTO person_relationships
    (id,request_id,person_id,library_item_id,version,created_at,updated_at)
    VALUES(${randomUUID()},${randomUUID()},${ids.person},${ids.generated},1,now(),now())`;
  const [followUpSchema] = await sql`
    SELECT to_regclass('public.person_follow_up_actions') AS name
  `;
  await sql.begin(async (tx) => {
    if (followUpSchema.name)
      await tx`SET LOCAL momentum.follow_up_writer = 'm25'`;
    if (followUpSchema.name) {
      await tx`INSERT INTO person_interactions
        (id,owner_key,request_id,request_payload_hash,person_id,occurred_at,
         summary,channel,follow_up_on,source_item_id,source_item_version,version,
         created_at,updated_at,follow_up_status,follow_up_snoozed_until,
         follow_up_completed_at)
        VALUES(${ids.interaction},'local',${randomUUID()},${digestRecovery("Dated legacy interaction")},
          ${ids.person},'2026-11-20T12:00:00Z','Dated legacy interaction','note',
          '2026-11-30',NULL,NULL,1,now(),now(),'pending',NULL,NULL)`;
      await tx`INSERT INTO person_interaction_versions
        (id,owner_key,interaction_id,version,occurred_at,summary,channel,
         follow_up_on,source_item_id,source_item_version,recorded_at,
         follow_up_status,follow_up_snoozed_until,follow_up_completed_at)
        VALUES(${ids.interactionVersion},'local',${ids.interaction},1,
          '2026-11-20T12:00:00Z','Dated legacy interaction','note','2026-11-30',
          NULL,NULL,now(),'pending',NULL,NULL)`;
    } else {
      await tx`INSERT INTO person_interactions
        (id,owner_key,request_id,request_payload_hash,person_id,occurred_at,
         summary,channel,follow_up_on,source_item_id,source_item_version,version,
         created_at,updated_at)
        VALUES(${ids.interaction},'local',${randomUUID()},${digestRecovery("Dated legacy interaction")},
          ${ids.person},'2026-11-20T12:00:00Z','Dated legacy interaction','note',
          '2026-11-30',NULL,NULL,1,now(),now())`;
      await tx`INSERT INTO person_interaction_versions
        (id,owner_key,interaction_id,version,occurred_at,summary,channel,
         follow_up_on,source_item_id,source_item_version,recorded_at)
        VALUES(${ids.interactionVersion},'local',${ids.interaction},1,
          '2026-11-20T12:00:00Z','Dated legacy interaction','note','2026-11-30',
          NULL,NULL,now())`;
    }
  });
  await sql`INSERT INTO note_relations
    (id,request_id,caller_id,source_item_id,source_version,source_checksum,
     occurrence_locator,raw_target,relation_type,target_item_id,target_status,
     anchor_status,target_candidate_ids,relation_status,created_at,updated_at,version)
    VALUES(${randomUUID()},${randomUUID()},${randomUUID()},${ids.generated},1,
      ${digestRecovery("Generated body")},'body:0','[[Linked note]]','link',
      ${ids.linked},'resolved','none',ARRAY[${ids.linked}]::uuid[],'active',now(),now(),1)`;

  await sql`INSERT INTO content_asset_blobs
    (owner_key,checksum_sha256,byte_size,state,published_at,created_at,updated_at)
    VALUES('local',${asset.checksum},${asset.bytes.length},'published',now(),now(),now())`;
  await sql`INSERT INTO content_item_attachments
    (id,content_item_id,source_key,original_reference,detected_media_type,
     checksum_sha256,byte_size,position,caption,version,created_at,updated_at)
    VALUES(${ids.attachment},${ids.generated},'fixture:gallery:0','fixture.png',
      'image/png',${asset.checksum},${asset.bytes.length},0,'Fixture',1,now(),now())`;

  await sql`INSERT INTO content_item_gallery_occurrences
    (occurrence_key,content_item_id,source_version,source_checksum_sha256,
     occurrence_locator,source_position,raw_reference,status,attachment_id)
    VALUES('fixture:resolved',${ids.generated},1,${digestRecovery("Generated body")},
      'body:0',0,'![[fixture.png]]','resolved',${ids.attachment}),
      ('fixture:unresolved',${ids.generated},1,${digestRecovery("Generated body")},
      'body:1',1,'![[missing.png]]','unresolved',NULL)`;

  const jiti = makeJiti();
  const collections = await jiti.import("../lib/db/review-collections.ts");
  const previewModule = await jiti.import(
    "../lib/db/generated-collection-preview.ts",
  );
  const persistence = await jiti.import(
    "../lib/db/generated-collection-persistence.ts",
  );

  let manual = (
    await collections.createReviewCollection({
      requestId: randomUUID(),
      name: "Manual fixture collection",
    })
  ).collection;
  manual = (
    await collections.mutateReviewCollection({
      collectionId: manual.id,
      requestId: randomUUID(),
      collectionVersion: manual.version,
      action: "add",
      itemId: ids.pin,
      itemVersion: 1,
    })
  ).collection;
  manual = (
    await collections.mutateReviewCollection({
      collectionId: manual.id,
      requestId: randomUUID(),
      collectionVersion: manual.version,
      action: "add",
      itemId: ids.removed,
      itemVersion: 1,
    })
  ).collection;
  const manualMember = manual.members.find(
    (member) => member.itemId === ids.pin,
  );
  manual = (
    await collections.mutateReviewCollection({
      collectionId: manual.id,
      requestId: randomUUID(),
      collectionVersion: manual.version,
      action: "decision",
      itemId: ids.pin,
      itemVersion: manualMember.itemVersion,
      memberVersion: manualMember.version,
      decision: "accepted",
    })
  ).collection;
  const removedMember = manual.members.find(
    (member) => member.itemId === ids.removed,
  );
  manual = (
    await collections.mutateReviewCollection({
      collectionId: manual.id,
      requestId: randomUUID(),
      collectionVersion: manual.version,
      action: "remove",
      itemId: ids.removed,
      itemVersion: removedMember.itemVersion,
      memberVersion: removedMember.version,
    })
  ).collection;

  let generated = (
    await collections.createReviewCollection({
      requestId: randomUUID(),
      name: "Generated fixture collection",
    })
  ).collection;
  for (const sourceId of [ids.source, ids.newSource]) {
    const proposed = await previewModule.previewGeneratedCollection({
      collectionId: generated.id,
      definition: rule(),
      sourceNote: { id: sourceId, version: 1 },
    });
    generated = (
      await persistence.refreshGeneratedCollection({
        collectionId: generated.id,
        requestId: randomUUID(),
        collectionVersion: generated.version,
        definition: rule(),
        sourceEvidence: proposed.sourceEvidence,
        filterFingerprint: proposed.filterFingerprint,
        sourceEvidenceChecksum: proposed.preview.sourceEvidenceChecksum,
        candidateFingerprint: proposed.preview.candidateFingerprint,
        previewFingerprint: proposed.preview.previewFingerprint,
        items: proposed.preview.candidates.items,
      })
    ).collection;
  }
  let unrelated = (
    await collections.createReviewCollection({
      requestId: randomUUID(),
      name: "Unrelated shared-note collection",
    })
  ).collection;
  await collections.mutateReviewCollection({
    collectionId: unrelated.id,
    requestId: randomUUID(),
    collectionVersion: unrelated.version,
    action: "add",
    itemId: ids.generated,
    itemVersion: 1,
  });
  return { ids, manual, generated };
}

async function applyHeldPeopleFollowUpSchema(sql) {
  const [installed] = await sql`
    SELECT 1 FROM schema_migrations WHERE id = ${followUpMigration}
  `;
  if (installed) return;
  const source = await readFile(
    new URL(
      "../held-migrations/0039_people_followups_privacy.sql",
      import.meta.url,
    ),
    "utf8",
  );
  await sql.unsafe(source);
  await sql`
    INSERT INTO schema_migrations (id) VALUES (${followUpMigration})
  `;
}

async function cloneRecoveryBundle(source, destination, patchManifest) {
  const manifest = JSON.parse(
    await readFile(join(source, "manifest.json"), "utf8"),
  );
  await mkdir(join(destination, "attachments"), {
    recursive: true,
    mode: 0o700,
  });
  patchManifest(manifest);
  await writeFile(
    join(destination, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
    { mode: 0o600 },
  );
  await writeFile(
    join(destination, "records.jsonl"),
    await readFile(join(source, "records.jsonl")),
    { mode: 0o600 },
  );
  for (const attachment of manifest.attachments ?? []) {
    const target = join(destination, attachment.path);
    await mkdir(
      join(destination, "attachments", attachment.sha256.slice(0, 2)),
      {
        recursive: true,
        mode: 0o700,
      },
    );
    await writeFile(target, await readFile(join(source, attachment.path)), {
      mode: 0o600,
    });
  }
}

async function exportCollection({ root, source, collection, sourceAssets }) {
  const selectionFile = join(root, collection.id + ".selection.json");
  const output = join(root, collection.id);
  await writeFile(
    selectionFile,
    JSON.stringify({ version: 1, collectionIds: [collection.id] }) + "\n",
    { mode: 0o600 },
  );
  const result = await exportSelectedBundle({
    selectionFile,
    exportRoot: root,
    output,
    assetRoot: sourceAssets,
    databaseUrl: source.url,
  });
  return { output, result };
}

test(
  "M23 selected recovery round-trips generated and manual collection graphs",
  {
    skip: process.platform !== "linux" || !process.env.TEST_DATABASE_URL,
    timeout: 180_000,
  },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "momentum-m23-recovery-"));
    const sourceAssets = join(root, "source-assets");
    const generatedAssets = join(root, "generated-assets");
    const manualAssets = join(root, "manual-assets");
    await mkdir(sourceAssets, { mode: 0o700 });
    await mkdir(generatedAssets, { mode: 0o700 });
    await mkdir(manualAssets, { mode: 0o700 });
    const asset = Buffer.from("synthetic gallery asset");
    const assetChecksum = digestRecovery(asset);
    await mkdir(join(sourceAssets, assetChecksum.slice(0, 2)), { mode: 0o700 });
    await writeFile(
      join(sourceAssets, assetChecksum.slice(0, 2), assetChecksum),
      asset,
      {
        mode: 0o600,
      },
    );
    try {
      await withDisposableDatabase(
        "momentum_m20_m23_source",
        async (source) => {
          const activeMigrations = await expectedMigrations();
          const hasFollowUpMigration =
            activeMigrations.at(-1) === followUpMigration;
          if (hasFollowUpMigration)
            await applyHeldPeopleFollowUpSchema(source.sql);
          assert.equal(
            (
              await source.sql`SELECT 1 FROM schema_migrations WHERE id = ${migration}`
            ).length,
            1,
            "the staged database must include the active M23 migration",
          );
          const previous = process.env.DATABASE_URL;
          process.env.DATABASE_URL = source.url;
          let seeded;
          try {
            seeded = await seedWorkspace(source.sql, {
              bytes: asset,
              checksum: assetChecksum,
            });
          } finally {
            if (previous === undefined) delete process.env.DATABASE_URL;
            else process.env.DATABASE_URL = previous;
          }
          const generatedExport = await exportCollection({
            root,
            source,
            collection: seeded.generated,
            sourceAssets,
          });
          const generatedPlan = await validateSelectedBundle(
            generatedExport.output,
          );
          assert.equal(
            generatedExport.result.recordCounts
              .review_collection_refresh_proofs,
            2,
          );
          assert.equal(
            generatedExport.result.recordCounts.content_item_attachments,
            1,
          );
          assert.equal(
            generatedExport.result.recordCounts.content_asset_blobs,
            1,
          );
          assert.equal(
            generatedExport.result.recordCounts.review_collections,
            1,
          );
          assert.ok(
            generatedPlan.records.some((row) => row.type === "note_relations"),
          );
          assert.ok(generatedPlan.records.some((row) => row.type === "people"));
          assert.ok(
            generatedPlan.records.some((row) => row.type === "projects"),
          );
          assert.ok(generatedPlan.records.some((row) => row.type === "quests"));
          assert.equal(
            generatedPlan.manifest.profileId,
            "momentum.review-collection",
          );
          assert.equal(
            generatedExport.result.recordCounts
              .content_item_gallery_occurrences,
            2,
          );
          const exportedItems = generatedPlan.records
            .filter((row) => row.type === "content_items")
            .map((row) => row.data.id);
          assert.ok(exportedItems.includes(seeded.ids.source));
          assert.ok(exportedItems.includes(seeded.ids.newSource));
          assert.ok(!exportedItems.includes(seeded.ids.unrelated));

          await withDisposableDatabase(
            "momentum_m20_m23_generated",
            async (destination) => {
              assert.equal(
                (
                  await destination.sql`SELECT 1 FROM schema_migrations WHERE id = ${migration}`
                ).length,
                1,
                "the staged destination must include the active M23 migration",
              );
              const restored = await restoreSelectedBundle({
                sandbox: destination.restoreSandbox,
                bundleDirectory: generatedExport.output,
                assetRoot: generatedAssets,
              });
              assert.equal(restored.mode, "restored");
              assert.deepEqual(
                await readFile(
                  join(
                    generatedAssets,
                    assetChecksum.slice(0, 2),
                    assetChecksum,
                  ),
                ),
                asset,
              );
              assert.equal(
                (
                  await destination.sql`SELECT count(*)::int AS count FROM review_collections`
                )[0].count,
                1,
              );
              assert.equal(
                (
                  await restoreSelectedBundle({
                    sandbox: destination.restoreSandbox,
                    bundleDirectory: generatedExport.output,
                    assetRoot: generatedAssets,
                  })
                ).mode,
                "replay",
              );
            },
          );

          if (hasFollowUpMigration) {
            const legacySelectionFile = join(
              root,
              "legacy-person.selection.json",
            );
            const legacyExportRoot = join(root, "legacy-person");
            const legacyAssets = join(root, "legacy-assets");
            await mkdir(legacyAssets, { mode: 0o700 });
            await writeFile(
              legacySelectionFile,
              JSON.stringify({ version: 1, personIds: [seeded.ids.person] }) +
                "\n",
              { mode: 0o600 },
            );
            await exportSelectedBundle({
              selectionFile: legacySelectionFile,
              exportRoot: root,
              output: legacyExportRoot,
              assetRoot: sourceAssets,
              databaseUrl: source.url,
            });
            const legacyPlan = await validateSelectedBundle(legacyExportRoot);
            assert.deepEqual(
              legacyPlan.manifest.sourceMigrations,
              activeMigrations,
            );
            assert.ok(
              legacyPlan.records.some(
                (row) =>
                  row.type === "person_interactions" &&
                  row.data.id === seeded.ids.interaction,
              ),
            );
            assert.ok(
              legacyPlan.records.some(
                (row) =>
                  row.type === "person_interaction_versions" &&
                  row.data.interaction_id === seeded.ids.interaction,
              ),
            );

            const preM25Migrations = activeMigrations.slice(0, -1);
            assert.equal(preM25Migrations.at(-1), migration);
            const legacyBundle = join(root, "legacy-0038");
            await cloneRecoveryBundle(
              legacyExportRoot,
              legacyBundle,
              (manifest) => {
                manifest.sourceMigrations = preM25Migrations;
              },
            );
            const legacyPlanFromPublishedBundle =
              await validateSelectedBundle(legacyBundle);
            assert.deepEqual(
              legacyPlanFromPublishedBundle.manifest.sourceMigrations,
              preM25Migrations,
            );

            const gapBundle = join(root, "legacy-unrelated-gap");
            await cloneRecoveryBundle(
              legacyExportRoot,
              gapBundle,
              (manifest) => {
                manifest.sourceMigrations = preM25Migrations.filter(
                  (id) => id !== "0026_synthetic_import_ledger",
                );
              },
            );
            await assert.rejects(
              () => validateSelectedBundle(gapBundle),
              /unsupported recovery manifest or migration version/,
            );

            await withDisposableDatabase(
              "momentum_m20_m23_legacy_0039",
              async (destination) => {
                await applyHeldPeopleFollowUpSchema(destination.sql);
                assert.equal(
                  (
                    await destination.sql`SELECT 1 FROM schema_migrations WHERE id = ${followUpMigration}`
                  ).length,
                  1,
                );
                assert.equal(
                  (
                    await restoreSelectedBundle({
                      sandbox: destination.restoreSandbox,
                      bundleDirectory: legacyBundle,
                      assetRoot: legacyAssets,
                    })
                  ).mode,
                  "restored",
                );
                const [interaction] = await destination.sql`
                SELECT follow_up_status FROM person_interactions
                WHERE id = ${seeded.ids.interaction}
              `;
                assert.equal(interaction.follow_up_status, "pending");
                const [snapshot] = await destination.sql`
                SELECT follow_up_status FROM person_interaction_versions
                WHERE interaction_id = ${seeded.ids.interaction}
              `;
                assert.equal(snapshot.follow_up_status, "pending");
                assert.equal(
                  (
                    await restoreSelectedBundle({
                      sandbox: destination.restoreSandbox,
                      bundleDirectory: legacyExportRoot,
                      assetRoot: legacyAssets,
                    })
                  ).mode,
                  "replay",
                );
              },
            );
          }

          const manualExport = await exportCollection({
            root,
            source,
            collection: seeded.manual,
            sourceAssets,
          });
          const manualPlan = await validateSelectedBundle(manualExport.output);
          assert.equal(
            manualExport.result.recordCounts.review_collection_members,
            2,
          );
          const manualMembers = manualPlan.records
            .filter((row) => row.type === "review_collection_members")
            .map((row) => row.data);
          assert.ok(
            manualMembers.some((row) => row.member_status === "removed"),
          );
          assert.ok(manualMembers.some((row) => row.decision === "accepted"));

          await withDisposableDatabase(
            "momentum_m20_m23_manual",
            async (destination) => {
              assert.equal(
                (
                  await destination.sql`SELECT 1 FROM schema_migrations WHERE id = ${migration}`
                ).length,
                1,
              );
              const restored = await restoreSelectedBundle({
                sandbox: destination.restoreSandbox,
                bundleDirectory: manualExport.output,
                assetRoot: manualAssets,
              });
              assert.equal(restored.mode, "restored");
              const rows =
                await destination.sql`SELECT member_status,decision FROM review_collection_members ORDER BY id`;
              assert.deepEqual(
                rows.map((row) => [row.member_status, row.decision]).sort(),
                [
                  ["active", "accepted"],
                  ["removed", "pending"],
                ].sort(),
              );
              assert.equal(
                (
                  await restoreSelectedBundle({
                    sandbox: destination.restoreSandbox,
                    bundleDirectory: manualExport.output,
                    assetRoot: manualAssets,
                  })
                ).mode,
                "replay",
              );
            },
          );
        },
      );
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  },
);
