import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const root = new URL("../", import.meta.url);
const text = async (path) => readFile(new URL(path, root), "utf8");

test("reviewed outcomes still influence assignment matching without a workflow writer", async () => {
  const runs = await text("lib/db/runs.ts");
  const matching = await text("lib/assignment-matching.ts");
  const workflows = await text("lib/db/product-workflows.ts");
  const route = await text("app/api/product-workflows/[kind]/route.ts");
  assert.match(runs, /workflow_kind='outcomes'/);
  assert.match(runs, /workflow_kind='outcomes' AND status='recorded'/);
  assert.match(runs, /review_state='accepted'/);
  assert.match(runs, /bestCompanion\(candidates, context, outcomeScores\)/);
  assert.match(matching, /outcomeScore/);
  assert.match(workflows, /listWorkflows/);
  assert.doesNotMatch(
    workflows,
    /saveWorkflow|collectDigest|pg_advisory_xact_lock/,
  );
  assert.doesNotMatch(route, /collectDigest|recordActivity|saveWorkflow/);
  assert.match(route, /status: 410/);
});
