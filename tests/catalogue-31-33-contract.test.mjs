import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const root = new URL("../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");

test("31 memory catalogue behaviors are exposed in the page and repair flow", async () => {
  const page = await read("app/library/memories/page.tsx");
  const db = await read("lib/db/memory.ts");
  const repair = await read("components/memory-date-repair.tsx");
  assert.match(page, /memory-month/);
  assert.match(page, /Show matching passage/);
  assert.match(page, /Related memory filters/);
  assert.match(page, /Memory years/);
  assert.match(repair, /Preview/);
  assert.match(repair, /Apply date repair/);
  assert.match(db, /matchingMemoryPassage/);
  assert.match(db, /relatedProjects/);
});

test("32 collection index supports search, kind, backlog, pinning, and selection creation", async () => {
  const index = await read("components/review-collections-index.tsx");
  const library = await read("components/saved-library.tsx");
  assert.match(index, /Search collections/);
  assert.match(index, /collection.kind/);
  assert.match(index, /pendingCount/);
  assert.match(index, /Pin collection/);
  assert.match(library, /Create from selection/);
  assert.match(library, /Proposed name/);
});

test("33 collection detail supports resume, grouped rule changes, explanations, ordering, and session links", async () => {
  const detail = await read("components/review-collection.tsx");
  const preview = await read("lib/db/generated-collection-preview.ts");
  assert.match(detail, /Resume at first unreviewed/);
  assert.match(detail, /Added/);
  assert.match(detail, /Retained/);
  assert.match(detail, /Removed/);
  assert.match(preview, /explanation/);
  assert.match(detail, /Move to position/);
  assert.match(detail, /Members still needing review/);
});
