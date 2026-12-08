import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("recurring task migration qualifies the quest version update", async () => {
  const migration = await readFile(
    new URL("../migrations/0080_recurring_tasks.sql", import.meta.url),
    "utf8",
  );

  assert.match(migration, /UPDATE quests q[\s\S]*?version=q\.version\+1/u);
  assert.doesNotMatch(migration, /version=version\+1/u);
});
