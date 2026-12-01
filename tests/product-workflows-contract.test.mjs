import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const root = new URL("../", import.meta.url);
const text = async (path) => readFile(new URL(path, root), "utf8");

test("0062 creates durable workflow, activity, and verified receipt stores", async () => {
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

test("all ten reviewed workflows have a page and API contract", async () => {
  const paths = [
    "weekly-closeout",
    "work-session",
    "activity",
    "handoff",
    "source-impact",
    "getting-started",
    "outcomes",
    "review-digest",
    "recovery",
    "presentation",
  ];
  const component = await text("components/product-workflow.tsx");
  const activity = await text("components/activity-ledger.tsx");
  for (const path of paths) {
    const page = await text(`app/${path}/page.tsx`);
    assert.match(page, /export default/);
    if (path === "activity") assert.match(activity, /Activity ledger/);
    else assert.match(component, new RegExp(path));
  }
  const route = await text("app/api/product-workflows/[kind]/route.ts");
  assert.match(route, /rejectCrossOriginWrite/);
  assert.match(
    route,
    /Backup receipts are recorded by the local bundle verifier/,
  );
  assert.match(route, /createContentItem/);
  assert.match(route, /convertScratchItem/);
});

test("presentation preview keeps structure while masking private values", async () => {
  const component = await text("components/product-workflow.tsx");
  const db = await text("lib/db/product-workflows.ts");
  assert.match(component, /Exit presentation/);
  assert.match(component, /Presentation workspace navigation/);
  assert.match(component, /This preview is built from live workspace counts/);
  assert.doesNotMatch(component, /Alex's workspace|Prepare the launch notes/);
  assert.match(db, /presentationData/);
  assert.match(db, /allowed = new Set/);
});

test("57g-j recovery and digest stay on verified/local evidence", async () => {
  const component = await text("components/product-workflow.tsx");
  const db = await text("lib/db/product-workflows.ts");
  assert.match(component, /listCaptureOutbox/);
  assert.match(component, /momentum:review-digest-schedule/);
  assert.match(component, /Refresh device state/);
  assert.match(db, /verified_backup_receipts/);
  assert.match(db, /autoOptIn/);
});
