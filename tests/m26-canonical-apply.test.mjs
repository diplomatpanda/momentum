import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createJiti } from "jiti";
import { withDisposableDatabase } from "./disposable-database.mjs";

const jiti = createJiti(fileURLToPath(import.meta.url), {
  interopDefault: false,
  alias: {
    "server-only": path.resolve(
      "node_modules/next/dist/compiled/server-only/empty.js",
    ),
  },
});

const fixtureRoot = path.resolve("tests/fixtures/vault-inventory");
const readFixture = (relativePath) =>
  readFileSync(path.join(fixtureRoot, relativePath), "utf8");
const plainRows = (rows) => Array.from(rows, (row) => ({ ...row }));

test(
  "M26 canonical notes and note links apply exactly once under a fenced lease",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    await withDisposableDatabase("momentum_m26_apply", async (database) => {
      process.env.DATABASE_URL = database.url;
      const synthetic = await jiti.import("../lib/m26-synthetic-import.ts");
      const ledger = await jiti.import("../lib/db/m26-import.ts");
      const canonical = await jiti.import("../lib/db/m26-canonical-apply.ts");
      const scope = {
        ownerKey: "local",
        sourceKind: synthetic.M26_SOURCE_KIND,
        fixtureRevision: synthetic.M26_FIXTURE_REVISION,
        operation: "synthetic-import",
        permissionVersion: synthetic.M26_PERMISSION_VERSION,
        externalNetwork: false,
        providers: [],
        mounts: [],
        sockets: [],
        secrets: [],
        fixtureRoot: synthetic.M26_SYNTHETIC_FIXTURE_ROOT,
        pilotPath: synthetic.M26_SYNTHETIC_PILOT_PATH,
      };
      const plan = synthetic.buildSyntheticImportPlan({
        scope,
        sourceFingerprint: synthetic.M26_SYNTHETIC_SOURCE_FINGERPRINT,
        manifestChecksum: synthetic.M26_SYNTHETIC_MANIFEST_CHECKSUM,
        entries: [
          synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[2],
          synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[3],
          synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[6],
        ],
      });
      const sharedNote = plan.entries.find(
        (entry) => entry.sourceKey === "vault:notes/Shared Source.md",
      );
      const embedNote = plan.entries.find(
        (entry) => entry.sourceKey === "vault:notes/Embed Note.md",
      );
      const sharedLink = plan.entries.find(
        (entry) =>
          entry.sourceKey ===
          "vault:notes/Shared Source.md#link:Embed Note:line:10",
      );
      assert.ok(sharedNote && embedNote && sharedLink);
      const sourceBodies = {
        "vault:notes/Shared Source.md": readFixture("notes/Shared Source.md"),
        "vault:notes/Embed Note.md": readFixture("notes/Embed Note.md"),
      };
      const started = await database.sql.begin((tx) =>
        ledger.beginSyntheticApplyInTransaction(tx, {
          scope,
          plan,
          expectedCounts: { notes: 2, links: 1 },
          leaseOwner: "m26-canonical-test-a",
          leaseMs: 60_000,
        }),
      );
      const lease = {
        plan,
        batchId: plan.batch.id,
        leaseOwner: "m26-canonical-test-a",
        leaseFence: started.batch.leaseFence,
        sourceBodies,
      };

      const forgedPlan = structuredClone(plan);
      forgedPlan.entries[0].mapping.title = "Forged canonical title";
      await assert.rejects(
        database.sql.begin((tx) =>
          canonical.applySyntheticCanonicalNotesInTransaction(tx, {
            ...lease,
            plan: forgedPlan,
          }),
        ),
        (error) => error?.code === "batch-conflict",
      );
      assert.deepEqual(
        plainRows(
          await database.sql`SELECT count(*)::int AS count FROM content_items`,
        ),
        [{ count: 0 }],
      );

      const forgedEntry = {
        ...sharedNote,
        requestId: "00000000-0000-4000-8000-000000000099",
      };
      await assert.rejects(
        database.sql.begin((tx) =>
          canonical.applySyntheticCanonicalEntryInTransaction(tx, {
            ...lease,
            entry: forgedEntry,
          }),
        ),
        (error) => error?.code === "batch-conflict",
      );
      assert.deepEqual(
        plainRows(
          await database.sql`
            SELECT count(*)::int AS count FROM content_items
          `,
        ),
        [{ count: 0 }],
      );

      // Commit one entry, then simulate a process crash while the second
      // transaction is part-way through. The failed transaction must roll
      // back the second note and its relation attempt.
      await database.sql.begin((tx) =>
        canonical.applySyntheticCanonicalEntryInTransaction(tx, {
          ...lease,
          entry: embedNote,
        }),
      );
      await assert.rejects(
        database.sql.begin((tx) =>
          canonical.applySyntheticCanonicalNotesInTransaction(tx, {
            ...lease,
            sourceBodies: {
              "vault:notes/Embed Note.md":
                sourceBodies["vault:notes/Embed Note.md"],
            },
          }),
        ),
        /Synthetic fixture body is missing/,
      );
      assert.deepEqual(
        plainRows(
          await database.sql`
            SELECT count(*)::int AS count FROM content_items
            WHERE owner_key='local' AND id=${embedNote.destinationId}
          `,
        ),
        [{ count: 1 }],
      );
      assert.deepEqual(
        plainRows(
          await database.sql`SELECT count(*)::int AS count FROM note_relations`,
        ),
        [{ count: 0 }],
      );

      const beforeReplay = plainRows(
        await database.sql`
          SELECT after_snapshot FROM import_ledger_entries
          WHERE batch_id=${plan.batch.id} AND sequence=1
        `,
      );

      const first = await database.sql.begin((tx) =>
        canonical.applySyntheticCanonicalNotesInTransaction(tx, lease),
      );
      assert.deepEqual(
        first.map((item) => item.result),
        ["created", "created", "linked"],
      );
      const replay = await database.sql.begin((tx) =>
        canonical.applySyntheticCanonicalNotesInTransaction(tx, lease),
      );
      assert.deepEqual(
        replay.map((item) => item.destinationId),
        first.map((item) => item.destinationId),
      );
      assert.deepEqual(
        plainRows(
          await database.sql`
            SELECT after_snapshot FROM import_ledger_entries
            WHERE batch_id=${plan.batch.id} AND sequence=1
          `,
        ),
        beforeReplay,
      );

      const rows = await database.sql`
        SELECT id, title, body, version FROM content_items
        WHERE id IN (${embedNote.destinationId}, ${sharedNote.destinationId})
        ORDER BY id
      `;
      assert.equal(rows.length, 2);
      assert.equal(new Set(rows.map((row) => row.id)).size, 2);
      const relations = await database.sql`
        SELECT id, source_item_id, target_item_id, raw_target, target_status,
               relation_type, import_id, source_version
        FROM note_relations
      `;
      assert.deepEqual(plainRows(relations), [
        {
          id: sharedLink.destinationId,
          source_item_id: sharedNote.destinationId,
          target_item_id: embedNote.destinationId,
          raw_target: "Embed Note",
          target_status: "resolved",
          relation_type: "link",
          import_id: plan.batch.id,
          source_version: 1,
        },
      ]);
      assert.deepEqual(
        plainRows(
          await database.sql`
          SELECT sequence, status, canonical_relation_id
          FROM import_ledger_entries WHERE batch_id=${plan.batch.id}
          ORDER BY sequence
        `,
        ),
        [
          { sequence: 1, status: "committed", canonical_relation_id: null },
          { sequence: 2, status: "committed", canonical_relation_id: null },
          {
            sequence: 3,
            status: "committed",
            canonical_relation_id: sharedLink.destinationId,
          },
        ],
      );
      assert.deepEqual(
        plainRows(
          await database.sql`
          SELECT count(*)::int AS count FROM import_operation_receipts
          WHERE batch_id=${plan.batch.id} AND operation='apply'
        `,
        ),
        [{ count: 3 }],
      );

      // A stale worker fence cannot mutate canonical rows. A new owner can
      // reclaim the expired lease and replay the exact same destination IDs.
      await database.sql`
        UPDATE import_batches SET lease_expires_at=now()-interval '1 second'
        WHERE id=${plan.batch.id}
      `;
      await assert.rejects(
        database.sql.begin((tx) =>
          canonical.applySyntheticCanonicalNotesInTransaction(tx, lease),
        ),
        (error) => error?.code === "stale-fence",
      );
      const recovered = await database.sql.begin((tx) =>
        ledger.claimSyntheticBatchLeaseInTransaction(tx, {
          batchId: plan.batch.id,
          leaseOwner: "m26-canonical-test-b",
          leaseMs: 60_000,
        }),
      );
      const recoveredResults = await database.sql.begin((tx) =>
        canonical.applySyntheticCanonicalNotesInTransaction(tx, {
          ...lease,
          leaseOwner: "m26-canonical-test-b",
          leaseFence: recovered.leaseFence,
        }),
      );
      assert.deepEqual(
        recoveredResults.map((item) => item.destinationId),
        first.map((item) => item.destinationId),
      );
      const blocked = await database.sql.begin((tx) =>
        ledger.transitionSyntheticBatchInTransaction(tx, {
          batchId: plan.batch.id,
          fromState: "applying",
          toState: "blocked",
          leaseOwner: "m26-canonical-test-b",
          leaseFence: recovered.leaseFence,
        }),
      );
      assert.equal(blocked.state, "blocked");
      await assert.rejects(
        database.sql.begin((tx) =>
          canonical.applySyntheticCanonicalNotesInTransaction(tx, {
            ...lease,
            leaseOwner: "m26-canonical-test-b",
            leaseFence: recovered.leaseFence,
          }),
        ),
        (error) => error?.code === "batch-conflict",
      );
    });
  },
);

test(
  "M26 relation replay rejects owner edits and preserves the receipt",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async () => {
    await withDisposableDatabase(
      "momentum_m26_relation_replay",
      async (database) => {
        process.env.DATABASE_URL = database.url;
        const synthetic = await jiti.import("../lib/m26-synthetic-import.ts");
        const ledger = await jiti.import("../lib/db/m26-import.ts");
        const canonical = await jiti.import("../lib/db/m26-canonical-apply.ts");
        const scope = {
          ownerKey: "local",
          sourceKind: synthetic.M26_SOURCE_KIND,
          fixtureRevision: synthetic.M26_FIXTURE_REVISION,
          operation: "synthetic-import",
          permissionVersion: synthetic.M26_PERMISSION_VERSION,
          externalNetwork: false,
          providers: [],
          mounts: [],
          sockets: [],
          secrets: [],
          fixtureRoot: synthetic.M26_SYNTHETIC_FIXTURE_ROOT,
          pilotPath: synthetic.M26_SYNTHETIC_PILOT_PATH,
        };
        const plan = synthetic.buildSyntheticImportPlan({
          scope,
          sourceFingerprint: synthetic.M26_SYNTHETIC_SOURCE_FINGERPRINT,
          manifestChecksum: synthetic.M26_SYNTHETIC_MANIFEST_CHECKSUM,
          entries: [
            synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[2],
            synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[3],
            synthetic.M26_SYNTHETIC_FIXTURE_DESCRIPTOR[6],
          ],
        });
        const sourceBodies = {
          "vault:notes/Shared Source.md": readFixture("notes/Shared Source.md"),
          "vault:notes/Embed Note.md": readFixture("notes/Embed Note.md"),
        };
        const started = await database.sql.begin((tx) =>
          ledger.beginSyntheticApplyInTransaction(tx, {
            scope,
            plan,
            expectedCounts: { notes: 2, links: 1 },
            leaseOwner: "m26-relation-replay-test",
            leaseMs: 60_000,
          }),
        );
        const lease = {
          plan,
          batchId: plan.batch.id,
          leaseOwner: "m26-relation-replay-test",
          leaseFence: started.batch.leaseFence,
          sourceBodies,
        };
        const first = await database.sql.begin((tx) =>
          canonical.applySyntheticCanonicalNotesInTransaction(tx, lease),
        );
        const sharedLink = plan.entries.find(
          (entry) => entry.entryKind === "link",
        );
        assert.ok(sharedLink);
        const before = plainRows(
          await database.sql`
          SELECT id, version, raw_target
          FROM note_relations WHERE id=${sharedLink.destinationId}
        `,
        )[0];
        assert.equal(before.raw_target, "Embed Note");
        assert.equal(before.version, 1);

        await database.sql`
        UPDATE note_relations
        SET raw_target='Owner edit', version=version+1, updated_at=now()
        WHERE id=${sharedLink.destinationId}
      `;
        await assert.rejects(
          database.sql.begin((tx) =>
            canonical.applySyntheticCanonicalNotesInTransaction(tx, lease),
          ),
          (error) => error?.code === "batch-conflict",
        );
        assert.deepEqual(
          plainRows(
            await database.sql`
            SELECT version, raw_target
            FROM note_relations WHERE id=${sharedLink.destinationId}
          `,
          ),
          [{ version: 2, raw_target: "Owner edit" }],
        );
        assert.deepEqual(
          plainRows(
            await database.sql`
            SELECT count(*)::int AS count
            FROM import_operation_receipts
            WHERE batch_id=${plan.batch.id} AND operation='apply'
          `,
          ),
          [{ count: 3 }],
        );
        assert.equal(
          first.find((item) => item.entryKind === "link")?.result,
          "linked",
        );
      },
    );
  },
);
