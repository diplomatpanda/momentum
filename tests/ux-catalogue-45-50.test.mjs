import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const root = new URL("../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");

test("Movement guide/briefing exposes exact snapshots, editable drafts, and output detail", async () => {
  const source = await read("components/movement-workspace.tsx");
  assert.match(source, /execution snapshot/);
  assert.match(source, /Reopen as editable draft/);
  assert.match(source, /Briefing detail/);
  assert.match(source, /outputDetail/);
});

test("Coordinator review exposes grouped-impact cues and post-apply task jump", async () => {
  const source = await read("components/movement-workspace.tsx");
  assert.match(source, /proposed change/);
  assert.match(source, /possible duplicates/);
  assert.match(source, /Before → after/);
  assert.match(source, /Open Tasks filtered to new work/);
});

test("Review queue shortcuts are optional and visible", async () => {
  const source = await read("components/movement-review.tsx");
  assert.match(source, /Shortcuts: N \/ → next/);
  assert.match(source, /event\.key\.toLowerCase\(\) === "d"/);
});

test("Movement run distinguishes execution snapshots and supports follow-up reading", async () => {
  const source = await read("components/movement-run.tsx");
  assert.match(source, /Compact reading view/);
  assert.match(source, /execution snapshot v/);
  assert.match(source, /Ask a follow-up from this evidence/);
  assert.match(source, /Evidence unavailable in this retained snapshot/);
});

test("Enrichment run leads with proposed metadata and actionable recovery", async () => {
  const source = await read("components/library-enrichment-run.tsx");
  const dal = await read("lib/db/enrichment-runs.ts");
  assert.match(source, /Proposed metadata changes/);
  assert.match(source, /Retry from Library item/);
  assert.match(dal, /suggestion_json/);
  assert.match(dal, /project_candidates/);
});
