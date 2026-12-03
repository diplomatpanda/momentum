import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const root = new URL("../", import.meta.url);
const text = async (path) => readFile(new URL(path, root), "utf8");

test("0062 keeps durable workflow, activity, and verified receipt stores", async () => {
  const migration = await text("migrations/0062_product_workflows.sql");
  for (const table of [
    "product_workflows",
    "product_activity_events",
    "verified_backup_receipts",
  ]) {
    assert.match(migration, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}`));
  }
  assert.match(migration, /request_id UUID NOT NULL UNIQUE/);
  assert.match(migration, /checksum_sha256 TEXT NOT NULL CHECK/);
  assert.match(migration, /verified = FALSE OR/);
});

test("retired workflow pages stay absent while history remains readable", async () => {
  const route = await text("app/api/product-workflows/[kind]/route.ts");
  const db = await text("lib/db/product-workflows.ts");
  for (const path of [
    "weekly-closeout",
    "work-session",
    "handoff",
    "source-impact",
    "getting-started",
    "outcomes",
    "review-digest",
    "presentation",
  ]) {
    await assert.rejects(readFile(new URL(`app/${path}/page.tsx`, root)), {
      code: "ENOENT",
    });
    assert.match(db, new RegExp(`"${path}"`));
  }
  assert.match(route, /listWorkflows/);
  assert.match(route, /RETIRED_WORKFLOW_MESSAGE/);
  assert.match(route, /status: 410/);
  assert.match(route, /Allow: "GET"/);
  assert.doesNotMatch(route, /saveWorkflow|collectDigest|createContentItem/);
  assert.doesNotMatch(
    db,
    /saveWorkflow|collectDigest|presentationData|digestData/,
  );
});

test("private activity and backup reads remain available without write paths", async () => {
  const route = await text("app/api/product-workflows/[kind]/route.ts");
  const db = await text("lib/db/product-workflows.ts");
  assert.match(route, /listActivity/);
  assert.match(route, /verifiedBackups/);
  assert.match(db, /product_activity_events/);
  assert.match(db, /verified_backup_receipts/);
  assert.doesNotMatch(route, /recordActivity|readBoundedJson/);
});
