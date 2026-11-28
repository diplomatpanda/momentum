import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (file) =>
  fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("weekly review membership keeps one ordered membership stream and history", () => {
  const migration = read("migrations/0050_weekly_note_reviews.sql");
  assert.match(migration, /review_item_id UUID/);
  assert.match(migration, /weekly_quest_memberships_one_item_ck/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS note_review_outcomes/);
  assert.match(
    migration,
    /outcome IN \('complete', 'defer', 'skip', 'requeue'\)/,
  );
});

test("weekly API preserves legacy quest IDs while accepting reviews", () => {
  const route = read("app/api/weekly-shortlist/route.ts");
  assert.match(route, /payload\?\.questIds/);
  assert.match(route, /kind === "review"/);
  assert.match(route, /payload\?\.action === "outcome"/);
});

test("detail surfaces expose the atomic add-week control", () => {
  const button = read("components/weekly-add-button.tsx");
  assert.match(button, /export function WeeklyAddButton/);
  assert.match(button, /method: "POST"/);
  assert.match(button, /action: "add"/);
});
