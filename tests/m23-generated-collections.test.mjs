import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import {
  assertGeneratedRefreshProof,
  assertGeneratedSourceEvidence,
} from "../scripts/m23-refresh-proof.mjs";
import { withDisposableDatabase } from "./disposable-database.mjs";

const migration = "0038_generated_collection_persistence";
const makeJiti = () =>
  createJiti(fileURLToPath(import.meta.url), {
    moduleCache: false,
    alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
  });

const rule = (stage = " Ready ", direction = "asc") => ({
  version: 1,
  kind: "property-filter",
  clauses: [{ property: "stage", operator: "equals", value: stage }],
  sort: [{ property: "priority", direction }],
  limit: 100,
});

test("M23 normalizes Stage and Priority and rejects unsupported rules", async () => {
  const jiti = makeJiti();
  const filter = await jiti.import("../lib/generated-filter.ts");
  const fields = await jiti.import("../lib/review-properties.ts");
  const normalized = filter.normalizeGeneratedFilter(rule());
  assert.equal(normalized.clauses[0].value, "ready");
  assert.deepEqual(normalized.sort, [
    { property: "priority", direction: "asc" },
    { property: "id", direction: "asc" },
  ]);
  assert.equal(
    filter.generatedFilterFingerprint(rule()),
    filter.generatedFilterFingerprint(normalized),
  );
  assert.throws(
    () =>
      filter.normalizeGeneratedFilter({
        ...rule(),
        clauses: [
          { property: "body", operator: "contains", value: "anything" },
        ],
      }),
    /Stage/,
  );
  assert.throws(
    () => filter.normalizeGeneratedFilter({ ...rule(), limit: 101 }),
    /limit/,
  );
  assert.equal(fields.normalizeReviewStage("   "), null);
  assert.equal(fields.normalizeReviewPriority(999), 999);
  assert.equal(fields.normalizeReviewPriority(null), null);
  for (const priority of ["2", 0, -1, 1.5, 1000])
    assert.throws(
      () => fields.normalizeReviewPriority(priority),
      /whole number/,
    );
});

test("M23 shares strict source evidence validation with portable recovery", () => {
  const queryChecksum = createHash("sha256").update("").digest("hex");
  const native = {
    version: 1,
    status: "resolved",
    queryText: "",
    queryChecksum,
    sourceItemId: null,
    sourceItemVersion: null,
    sourceItemChecksum: null,
    unmappedProperties: [],
  };
  assert.doesNotThrow(() => assertGeneratedSourceEvidence(native));
  assert.doesNotThrow(() =>
    assertGeneratedSourceEvidence({
      ...native,
      sourceItemId: randomUUID(),
      sourceItemVersion: 1,
      sourceItemChecksum: queryChecksum,
    }),
  );
  for (const malformed of [
    { ...native, version: 2 },
    { ...native, sourceItemVersion: 1 },
    { ...native, otherField: "unsupported" },
    {
      ...native,
      unmappedProperties: [
        { name: "Unknown", operator: "equals", value: "ready" },
      ],
    },
  ])
    assert.throws(
      () => assertGeneratedSourceEvidence(malformed),
      /source evidence is invalid/,
    );
});

async function applyHeldSchema(sql) {
  const [row] =
    await sql`SELECT id FROM schema_migrations WHERE id=${migration}`;
  if (row) return;
  const source = await readFile(
    new URL("../held-migrations/" + migration + ".sql", import.meta.url),
    "utf8",
  );
  await sql.begin(async (tx) => {
    await tx.unsafe(source);
    await tx`INSERT INTO schema_migrations(id) VALUES(${migration})`;
  });
}

function reviewed(collectionId, proposed, requestId = randomUUID()) {
  return {
    collectionId,
    requestId,
    collectionVersion: proposed.preview.collectionVersion,
    definition: rule(),
    sourceEvidence: proposed.sourceEvidence,
    filterFingerprint: proposed.filterFingerprint,
    sourceEvidenceChecksum: proposed.preview.sourceEvidenceChecksum,
    candidateFingerprint: proposed.preview.candidateFingerprint,
    previewFingerprint: proposed.preview.previewFingerprint,
    items: proposed.preview.candidates.items,
  };
}

test(
  "M23 saves reviewed rules and refreshes the M8 ordering with durable decisions and proofs",
  {
    skip: !process.env.TEST_DATABASE_URL,
    timeout: 120_000,
  },
  async () => {
    await withDisposableDatabase(
      "m23_generated_rules",
      async ({ sql, url }) => {
        await applyHeldSchema(sql);
        const previous = process.env.DATABASE_URL;
        process.env.DATABASE_URL = url;
        try {
          const jiti = makeJiti();
          const {
            createReviewCollection,
            mutateReviewCollection,
            getReviewCollection,
            listReviewCollections,
          } = await jiti.import("../lib/db/review-collections.ts");
          const { previewGeneratedCollection } = await jiti.import(
            "../lib/db/generated-collection-preview.ts",
          );
          const {
            refreshGeneratedCollection,
            refreshGeneratedCollectionInTransaction,
          } = await jiti.import(
            "../lib/db/generated-collection-persistence.ts",
          );
          async function note(id, stage, priority, status = "active") {
            await sql`INSERT INTO content_items
          (id,request_id,kind,title,body,status,review_stage,review_priority,captured_at,created_at,updated_at)
          VALUES(${id},${randomUUID()},'Note','Synthetic review note','Synthetic source',${status},${stage},${priority},now(),now(),now())`;
          }
          const A = "10000000-0000-4000-8000-000000000001";
          const B = "10000000-0000-4000-8000-000000000002";
          const C = "10000000-0000-4000-8000-000000000003";
          const D = "10000000-0000-4000-8000-000000000004";
          const E = "10000000-0000-4000-8000-000000000005";
          const pin = randomUUID();
          const source = randomUUID();
          await note(A, "ready", 2);
          await note(B, "ready", 1);
          await note(C, "deferred", 3);
          await note(D, "ready", null);
          await note(E, "ready", 1, "archived");
          await note(pin, "ready", 1);
          await note(source, null, null);
          let { collection } = await createReviewCollection({
            requestId: randomUUID(),
            name: "Synthetic generated review",
          });
          const collectionId = collection.id;
          const added = await mutateReviewCollection({
            collectionId,
            requestId: randomUUID(),
            collectionVersion: collection.version,
            action: "add",
            itemId: pin,
            itemVersion: 1,
          });
          collection = added.collection;
          const preview = () =>
            previewGeneratedCollection({
              collectionId,
              definition: rule(),
              sourceNote: { id: source, version: 1 },
            });
          function order(view) {
            return view.members
              .filter((m) => m.memberStatus === "active")
              .map((m) => m.itemId);
          }
          const first = await preview();
          assert.deepEqual(
            first.preview.candidates.items.map((r) => r.itemId),
            [B, A, D],
          );
          assert.match(
            first.preview.candidates.items[0].explanation,
            /Review stage equals.*ready/i,
          );
          assert.equal(first.preview.limited, false);
          assert.deepEqual(order(await getReviewCollection(collectionId)), [
            pin,
          ]);
          await sql`UPDATE content_items SET version=2 WHERE id=${B}`;
          await assert.rejects(
            refreshGeneratedCollection(reviewed(collectionId, first)),
            /stale/,
          );
          const saved = await refreshGeneratedCollection(
            reviewed(collectionId, await preview()),
          );
          collection = saved.collection;
          assert.equal(
            (await listReviewCollections()).find(
              ({ id }) => id === collectionId,
            )?.kind,
            "generated",
          );
          assert.deepEqual(order(collection), [pin, B, A, D]);
          assert.equal(
            collection.generated.sourceEvidence.sourceItemId,
            source,
          );
          const initialA = collection.members.find(
            ({ itemId }) => itemId === A,
          );
          const decided = await mutateReviewCollection({
            collectionId,
            requestId: randomUUID(),
            collectionVersion: collection.version,
            action: "decision",
            itemId: A,
            itemVersion: initialA.itemVersion,
            memberVersion: initialA.version,
            decision: "accepted",
          });
          collection = decided.collection;
          await sql`UPDATE content_items SET review_stage='deferred',version=version+1 WHERE id=${B}`;
          await sql`UPDATE content_items SET review_stage='ready',version=version+1 WHERE id=${C}`;
          const request = {
            collectionId,
            requestId: randomUUID(),
            collectionVersion: collection.version,
            useSavedRule: true,
          };
          const duplicates = await Promise.all([
            refreshGeneratedCollection(request),
            refreshGeneratedCollection(request),
          ]);
          assert.deepEqual(duplicates.map(({ replayed }) => replayed).sort(), [
            false,
            true,
          ]);
          assert.deepEqual(order(duplicates[0].collection), [pin, A, C, D]);
          assert.deepEqual(duplicates[0].preview, duplicates[1].preview);
          await assert.rejects(
            refreshGeneratedCollection({
              ...request,
              collectionVersion: request.collectionVersion + 1,
            }),
            /different/,
          );
          collection = duplicates[0].collection;
          const refresh = async () => {
            const result = await refreshGeneratedCollection({
              collectionId,
              requestId: randomUUID(),
              collectionVersion: collection.version,
              useSavedRule: true,
            });
            collection = result.collection;
          };
          await sql`UPDATE content_items SET review_priority=1,version=version+1 WHERE id=${C}`;
          await refresh();
          assert.deepEqual(order(collection), [pin, C, A, D]);
          await sql`UPDATE content_items SET review_stage='deferred',version=version+1 WHERE id=${A}`;
          await refresh();
          assert.deepEqual(order(collection), [pin, C, D]);
          const removed = collection.members.find(({ itemId }) => itemId === A);
          assert.equal(removed.position, 3);
          assert.equal(removed.decision, "accepted");
          await sql`UPDATE content_items SET review_stage='ready',review_priority=1,version=version+1 WHERE id=${A}`;
          await refresh();
          assert.deepEqual(order(collection), [pin, A, C, D]);
          const returned = collection.members.find(
            ({ itemId }) => itemId === A,
          );
          assert.equal(returned.id, initialA.id);
          assert.equal(returned.decision, "accepted");
          const overlapping = {
            collectionId,
            requestId: randomUUID(),
            collectionVersion: collection.version,
            useSavedRule: true,
          };
          await assert.rejects(
            sql.begin("isolation level serializable", async (tx) => {
              await tx`SELECT version FROM content_items WHERE id=${D}`;
              await sql`UPDATE content_items SET review_priority=5,version=version+1 WHERE id=${D}`;
              await refreshGeneratedCollectionInTransaction(tx, overlapping);
            }),
            (error) => error?.code === "40001",
          );
          assert.equal(
            (await getReviewCollection(collectionId)).version,
            collection.version,
          );
          collection = (await refreshGeneratedCollection(overlapping))
            .collection;
          assert.deepEqual(order(collection), [pin, A, C, D]);
          await sql`UPDATE content_items SET body='Changed source',version=2 WHERE id=${source}`;
          await assert.rejects(refresh(), /saved source changed/);
          const records = await sql`SELECT r.*,p.proof,p.proof_sha256
        FROM review_collection_action_receipts r
        JOIN review_collection_refresh_proofs p USING(owner_key,request_id,collection_id)
        WHERE r.collection_id=${collectionId}`;
          assert.equal(records.length, 6);
          for (const row of records)
            assertGeneratedRefreshProof(row, row, collection);
          await assert.rejects(
            sql`UPDATE review_collection_refresh_proofs SET created_at=now()
        WHERE collection_id=${collectionId}`,
            /immutable/,
          );
        } finally {
          if (previous === undefined) delete process.env.DATABASE_URL;
          else process.env.DATABASE_URL = previous;
        }
      },
    );
  },
);
