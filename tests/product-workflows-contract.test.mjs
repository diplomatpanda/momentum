import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const root = new URL("../", import.meta.url);
const text = async (path) => readFile(new URL(path, root), "utf8");

test("0062 creates durable workflow, activity, and verified receipt stores", async () => {
  const migration = await text("migrations/0062_product_workflows.sql");
  for (const table of ["product_workflows", "product_activity_events", "verified_backup_receipts"]) {
    assert.match(migration, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}`));
  }
  assert.match(migration, /request_id UUID NOT NULL UNIQUE/);
  assert.match(migration, /checksum_sha256 TEXT NOT NULL CHECK/);
  assert.match(migration, /verified = FALSE OR/);
});

test("all ten reviewed workflows have a page and API contract", async () => {
  const paths = [
    "weekly-closeout", "work-session", "activity", "handoff", "source-impact",
    "getting-started", "outcomes", "review-digest", "recovery", "presentation",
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
  assert.match(route, /verified !== true/);
  assert.match(route, /createContentItem/);
  assert.match(route, /createTask/);
});

test("presentation preview keeps structure while masking private values", async () => {
  const component = await text("components/product-workflow.tsx");
  assert.match(component, /Enable private presentation mask/);
  assert.match(component, /Source excerpt hidden in presentation mode/);
  assert.match(component, /Awaiting review/);
});
