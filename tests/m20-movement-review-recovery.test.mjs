import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import {
  orderRecoveryRecords,
  validateRecoveryRecords,
} from "../scripts/m20-selection-contract.mjs";
import { canonicalJson } from "../scripts/m20-canonical-json.mjs";
import {
  expectedMigrations,
  assertMovementReviewSelection,
  recoveryProfileContract,
  restoreSelectedBundle,
  supportsBundleMigrations,
} from "../scripts/m20-selection.mjs";
import {
  exportSelectedBundle,
  validateSelectedBundle,
} from "../scripts/m20-selection.mjs";
import { splitReviewedImportMigrations } from "../scripts/vault/reviewed-migrations.mjs";
import {
  createDisposableDatabase,
  withDisposableDatabase,
} from "../scripts/m20-disposable-destination.mjs";

const exec = promisify(execFile);

const at = "2026-11-25T12:00:00.000Z";
const hash = (value) => createHash("sha256").update(value).digest("hex");

function valueFor(type, field) {
  if (type.endsWith("?")) return null;
  switch (type) {
    case "uuid":
      return randomUUID();
    case "owner":
      return "local";
    case "timestamp":
      return at;
    case "int":
      return 1;
    case "bool":
      return false;
    case "json":
      return {};
    case "uuidArray":
    case "textArray":
      return [];
    case "text":
      return field === "source_checksum" ||
        field === "item_checksum" ||
        field === "payload_hash"
        ? hash(field)
        : "fixture";
    default:
      throw new Error(`fixture type missing for ${field}: ${type}`);
  }
}

function row(profile, overrides = {}) {
  const data = Object.fromEntries(
    Object.entries(profile.fields).map(([field, type]) => [
      field,
      valueFor(type, field),
    ]),
  );
  Object.assign(data, overrides);
  return data;
}

function record(profile, data) {
  const body = {
    type: profile.table,
    id: canonicalJson(profile.key.map((key) => data[key])),
    data,
  };
  return { ...body, sha256: hash(canonicalJson(body)) };
}

function sorted(records) {
  return records.sort(
    (left, right) =>
      left.type.localeCompare(right.type) || left.id.localeCompare(right.id),
  );
}

test("Movement Review profile round-trips ordered decisions and assistant history", async () => {
  const { registry } = await recoveryProfileContract({ movementReview: true });
  const content = registry.get("content_items");
  const source = registry.get("movement_review_sources");
  const item = registry.get("movement_review_items");
  const receipt = registry.get("movement_review_action_receipts");
  const conversion = registry.get("movement_review_conversions");
  const turns = registry.get("movement_review_assistant_turns");
  const assistant = registry.get("assistant_requests");
  const run = registry.get("agent_runs");
  const agent = registry.get("agents");

  const sourceId = randomUUID();
  const contentId = randomUUID();
  const reviewId = randomUUID();
  const noteId = randomUUID();
  const assistantId = randomUUID();
  const runId = randomUUID();
  const agentId = randomUUID();
  const sourceChecksum = hash("ordered source");
  const itemChecksum = hash("ordered item");

  const sourceData = row(source, {
    id: sourceId,
    source_id: "obsidian/review.md",
    source_checksum: sourceChecksum,
    source_version: 1,
    source_path: "obsidian/review.md",
    source_name: "review.md",
    format_version: "movement-review-v1",
  });
  const contentData = row(content, {
    id: contentId,
    request_id: randomUUID(),
    kind: "Review",
    title: "second",
    body: "second",
    original_body: "second",
    status: "active",
  });
  const noteData = row(content, {
    id: noteId,
    request_id: randomUUID(),
    kind: "Note",
    title: "Kept note",
    body: "first",
    original_body: "first",
    status: "active",
  });
  const itemData = row(item, {
    id: reviewId,
    content_item_id: contentId,
    source_id: sourceData.source_id,
    source_checksum: sourceChecksum,
    source_version: 1,
    occurrence_key: "line-2",
    position: 2,
    raw_text: "second",
    checked: true,
    state: "kept",
    version: 3,
  });
  const receiptData = row(receipt, {
    request_id: randomUUID(),
    item_id: reviewId,
    action: "keep",
    payload_hash: hash("keep request"),
    result: { state: "kept", position: 2 },
  });
  const conversionData = row(conversion, {
    id: randomUUID(),
    review_item_id: reviewId,
    target_kind: "note",
    target_id: noteId,
    source_content_item_id: contentId,
  });
  const agentData = row(agent, {
    id: agentId,
    template_id: "movement",
    enabled: true,
  });
  const assistantData = row(assistant, {
    id: assistantId,
    request_id: randomUUID(),
    kind: "guide",
    scope: { items: [{ id: contentId }] },
    fingerprint: hash("assistant request"),
    destination: "mock",
  });
  const runData = row(run, {
    id: runId,
    quest_id: null,
    agent_id: agentId,
    request_id: randomUUID(),
    status: "completed",
    review_state: "pending",
    scope: { items: [{ id: contentId }] },
    adapter_id: "mock",
    run_kind: "assistant_guide",
    assistant_request_id: assistantId,
  });
  const turnData = row(turns, {
    id: randomUUID(),
    review_item_id: reviewId,
    assistant_request_id: assistantId,
    run_id: runId,
    request_id: randomUUID(),
    item_version: 3,
    item_checksum: itemChecksum,
  });

  const records = sorted(
    [
      sourceData,
      contentData,
      noteData,
      itemData,
      receiptData,
      conversionData,
      agentData,
      assistantData,
      runData,
      turnData,
    ].map((data) => {
      const profile = registry.get(
        data === sourceData
          ? "movement_review_sources"
          : data === contentData || data === noteData
            ? "content_items"
            : data === itemData
              ? "movement_review_items"
              : data === receiptData
                ? "movement_review_action_receipts"
                : data === conversionData
                  ? "movement_review_conversions"
                  : data === agentData
                    ? "agents"
                    : data === assistantData
                      ? "assistant_requests"
                      : data === runData
                        ? "agent_runs"
                        : "movement_review_assistant_turns",
      );
      return record(profile, data);
    }),
  );
  const selection = { version: 1, reviewItemIds: [reviewId] };
  assert.doesNotThrow(() =>
    validateRecoveryRecords(records, registry, selection),
  );
  const ordered = orderRecoveryRecords(records, registry);
  assert.ok(
    ordered.findIndex(
      (entry) => entry.type === "movement_review_assistant_turns",
    ) > ordered.findIndex((entry) => entry.type === "movement_review_items"),
  );
  assert.equal(
    ordered.find((entry) => entry.type === "movement_review_items").data
      .position,
    2,
  );
  assert.equal(
    ordered.find((entry) => entry.type === "movement_review_action_receipts")
      .data.result.state,
    "kept",
  );
  const corruptedSource = {
    ...sourceData,
    source_checksum: "not-a-checksum",
  };
  const corrupted = records.map((entry) =>
    entry.type === "movement_review_sources"
      ? record(source, corruptedSource)
      : entry,
  );
  assert.throws(
    () => validateRecoveryRecords(sorted(corrupted), registry, selection),
    /failed portable validation|invalid recovery field|incomplete recovery reference|unsupported recovery record state/i,
  );
});

test("legacy M20 profile remains unchanged and Movement Review is opt-in", async () => {
  const legacy = await recoveryProfileContract();
  const review = await recoveryProfileContract({ movementReview: true });
  assert.equal(legacy.version, 1);
  assert.equal(
    legacy.hash,
    "da99691b2ec62ea0209ec4ebb4709d01f4cad7bd7d900fad8452e77b5d9af99e",
  );
  assert.equal(review.version, 2);
  assert.ok(!legacy.registry.has("movement_review_items"));
  assert.ok(review.registry.has("movement_review_items"));
  assert.ok(review.registry.has("movement_review_assistant_turns"));
  assert.ok(review.registry.has("movement_review_tombstones"));
  assert.ok(review.registry.has("review_collection_members"));
  assert.ok(
    review.registry
      .get("content_items")
      .children.some(({ table }) => table === "movement_review_items"),
  );
  const migrations = await expectedMigrations();
  const movementStart = migrations.indexOf("0042_movement_review");
  assert.equal(
    await supportsBundleMigrations(migrations.slice(0, movementStart)),
    true,
  );
  assert.equal(
    await supportsBundleMigrations(
      migrations.filter((id) => id !== "0042_movement_review"),
    ),
    false,
  );
  assert.throws(
    () =>
      assertMovementReviewSelection(
        [{ type: "content_items", data: { kind: "Review" } }],
        { version: 1, itemIds: [randomUUID()] },
      ),
    /reviewItemIds or reviewSourceIds/,
  );
  assert.doesNotThrow(() =>
    assertMovementReviewSelection(
      [{ type: "content_items", data: { kind: "Review" } }],
      { version: 1, reviewItemIds: [randomUUID()] },
    ),
  );
});

test("reviewed migration suffixes fail closed unless complete", () => {
  const prefix = ["0039_people_followups_privacy"];
  assert.throws(
    () => splitReviewedImportMigrations([...prefix, "0042_movement_review"]),
    /incomplete or unavailable/,
  );
  assert.throws(
    () =>
      splitReviewedImportMigrations([
        ...prefix,
        "0040_import_operation_proofs",
        "0041_reviewed_vault_import",
        "0042_movement_review",
        "0043_movement_review_assistant",
        "0044_unknown_suffix",
      ]),
    /incomplete or unavailable/,
  );
});

const pgRoundTripEnabled =
  process.env.MOMENTUM_M20_PG_ROUNDTRIP === "1" &&
  process.env.MOMENTUM_M20_FIXTURE_SERVICE === "1" &&
  Boolean(process.env.TEST_DATABASE_URL);

const databaseRoundTripEnabled =
  process.env.MOMENTUM_M20_FIXTURE_SERVICE === "1" &&
  Boolean(process.env.TEST_DATABASE_URL);

test(
  "selected Movement Review export restores queue order and receipts into disposable PostgreSQL",
  { skip: !databaseRoundTripEnabled },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "momentum-review-bundle-"));
    const selectionFile = join(root, "review.selection.json");
    const exportRoot = join(root, "exports");
    const assetRoot = join(root, "assets");
    const bundle = join(exportRoot, "review");
    await mkdir(exportRoot, { recursive: true, mode: 0o700 });
    await mkdir(assetRoot, { recursive: true, mode: 0o700 });
    const source = await createDisposableDatabase("momentum_m20_review_src");
    let target;
    try {
      const ids = {
        collection: randomUUID(),
        content: randomUUID(),
        source: randomUUID(),
        review: randomUUID(),
        receipt: randomUUID(),
      };
      const checksum = hash("selected review source");
      const now = "2026-11-25T12:00:00Z";
      await source.sql.begin(async (tx) => {
        await tx`INSERT INTO content_items
          (id,request_id,kind,title,body,status,captured_at,created_at,updated_at)
          VALUES(${ids.content},${randomUUID()},'Review','Selected review','- ordered item','active',${now},${now},${now})`;
        await tx`INSERT INTO movement_review_sources
          (id,source_id,source_checksum,source_version,source_path,source_name)
          VALUES(${ids.source},'vault/review.md',${checksum},1,'vault/review.md','review.md')`;
        await tx`INSERT INTO movement_review_items
          (id,content_item_id,source_id,source_checksum,source_version,occurrence_key,position,raw_text,checked,state)
          VALUES(${ids.review},${ids.content},'vault/review.md',${checksum},1,'line-1',1,'ordered item',false,'pending')`;
        await tx`INSERT INTO review_collections
          (id,request_id,name,status,version,created_at,updated_at)
          VALUES(${ids.collection},'a5d4c5cf-c90e-4025-9d1a-ad4194f1aef7','Movement Review','active',1,${now},${now})`;
        await tx`INSERT INTO review_collection_members
          (id,collection_id,item_id,position,item_version,item_status,member_status,origin,decision,version,created_at,updated_at)
          VALUES(${randomUUID()},${ids.collection},${ids.content},1,1,'active','active','generated','pending',1,${now},${now})`;
        await tx`INSERT INTO movement_review_action_receipts
          (request_id,item_id,action,payload_hash,result,created_at)
          VALUES(${ids.receipt},${ids.review},'defer',${hash("defer selected")},${JSON.stringify({ state: "deferred" })}::jsonb,${now})`;
      });
      await writeFile(
        selectionFile,
        JSON.stringify({ version: 1, reviewItemIds: [ids.review] }) + "\n",
        { mode: 0o600, flag: "wx" },
      );
      await exportSelectedBundle({
        selectionFile,
        exportRoot,
        output: bundle,
        assetRoot,
        databaseUrl: source.url,
      });
      const validated = await validateSelectedBundle(bundle);
      const { dryRunRestore } = await import("../scripts/m20-restore.mjs");
      const dryRun = await dryRunRestore(bundle);
      assert.equal(dryRun.mode, "dry_run");
      assert.equal(dryRun.recordsSha256, validated.recordsSha256);
      assert.equal(validated.manifest.profileVersion, 2);
      assert.equal(validated.manifest.selection.reviewItemIds[0], ids.review);
      assert.ok(
        validated.records.some(
          (entry) => entry.type === "movement_review_sources",
        ),
      );
      assert.ok(
        validated.records.some(
          (entry) => entry.type === "movement_review_action_receipts",
        ),
      );

      target = await createDisposableDatabase("momentum_m20_review_dst");
      const first = await restoreSelectedBundle({
        sandbox: target.restoreSandbox,
        bundleDirectory: bundle,
        assetRoot: target.assetRoot,
      });
      const replay = await restoreSelectedBundle({
        sandbox: target.restoreSandbox,
        bundleDirectory: bundle,
        assetRoot: target.assetRoot,
      });
      assert.equal(first.mode, "restored");
      assert.equal(replay.mode, "replay");
      const rows = await target.sql`
        SELECT r.position,r.state,r.raw_text,s.source_name,a.action,
          m.position AS member_position,m.decision AS member_decision
        FROM movement_review_items r
        JOIN movement_review_sources s ON s.source_id=r.source_id
          AND s.source_checksum=r.source_checksum AND s.source_version=r.source_version
        JOIN movement_review_action_receipts a ON a.item_id=r.id
        JOIN review_collection_members m ON m.item_id=r.content_item_id`;
      assert.deepEqual(
        [...rows],
        [
          {
            position: 1,
            state: "pending",
            raw_text: "ordered item",
            source_name: "review.md",
            action: "defer",
            member_position: 1,
            member_decision: "pending",
          },
        ],
      );
    } finally {
      if (target) await target.close();
      await source.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "packaged pg_dump/pg_restore retains the populated Movement Review inbox",
  { skip: !pgRoundTripEnabled },
  async () => {
    await exec("pg_dump", ["--version"]);
    await exec("pg_restore", ["--version"]);
    const root = await mkdtemp(join(tmpdir(), "momentum-review-pg-"));
    const dump = join(root, "momentum.dump");
    try {
      await withDisposableDatabase("momentum_m20_pg_src", async (source) => {
        const sourceId = randomUUID();
        const contentId = randomUUID();
        const reviewId = randomUUID();
        const sourceChecksum = hash("packaged review source");
        const now = "2026-11-25T12:00:00Z";
        await source.sql.begin(async (tx) => {
          await tx`INSERT INTO content_items
            (id,request_id,kind,title,body,status,captured_at,created_at,updated_at)
            VALUES(${contentId},${randomUUID()},'Review','Packaged review','- one','active',${now},${now},${now})`;
          await tx`INSERT INTO movement_review_sources
            (id,source_id,source_checksum,source_version,source_path,source_name)
            VALUES(${sourceId},'vault/review.md',${sourceChecksum},1,'vault/review.md','review.md')`;
          await tx`INSERT INTO movement_review_items
            (id,content_item_id,source_id,source_checksum,source_version,occurrence_key,position,raw_text,checked,state)
            VALUES(${reviewId},${contentId},'vault/review.md',${sourceChecksum},1,'line-1',1,'one',false,'pending')`;
          await tx`INSERT INTO movement_review_action_receipts
            (request_id,item_id,action,payload_hash,result)
            VALUES(${randomUUID()},${reviewId},'defer',${hash("defer")},${JSON.stringify({ state: "deferred" })}::jsonb)`;
        });
        await exec("pg_dump", [
          "--format=custom",
          "--no-owner",
          "--no-acl",
          "--file",
          dump,
          "--dbname",
          source.url,
        ]);
      });

      const target = await createDisposableDatabase("momentum_m20_pg_target", {
        migrate: false,
      });
      try {
        await exec("pg_restore", [
          "--exit-on-error",
          "--no-owner",
          "--no-acl",
          "--dbname",
          target.url,
          dump,
        ]);
        const rows = await target.sql`
          SELECT i.position, i.state, s.source_name, r.action
          FROM movement_review_items i
          JOIN movement_review_sources s ON s.source_id=i.source_id
            AND s.source_checksum=i.source_checksum
            AND s.source_version=i.source_version
          JOIN movement_review_action_receipts r ON r.item_id=i.id`;
        assert.deepEqual(
          [...rows],
          [
            {
              position: 1,
              state: "pending",
              source_name: "review.md",
              action: "defer",
            },
          ],
        );
      } finally {
        await target.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
