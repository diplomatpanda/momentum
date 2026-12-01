import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const root = new URL("..", import.meta.url);
const read = (path) => fs.readFileSync(new URL(path, root), "utf8");

test("offline route uses the standalone workspace shell", () => {
  const page = read("app/offline/page.tsx");
  assert.match(page, /OfflineWorkspace/);
  assert.doesNotMatch(page, /OfflineReader/);
});

test("offline shell exposes truthful local-work controls", () => {
  const source = read("components/offline-workspace.tsx");
  for (const label of [
    "Queue start",
    "Archive",
    "Add to week",
    "Sync now",
    "Review online",
    "Read-only offline view",
  ]) {
    assert.match(
      source,
      new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
  }
  assert.match(source, /action as OfflineMutationAction/);
  assert.match(source, /kind === "weekly_week"/);
});

test("offline shell has a compact mobile navigation and visible focus-compatible buttons", () => {
  const css = read("components/offline-workspace.module.css");
  assert.match(css, /\.bottomNav/);
  assert.match(css, /max-width: 760px/);
  assert.match(css, /min-height: 44px/);
});
