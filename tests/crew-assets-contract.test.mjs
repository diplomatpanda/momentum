import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const root = new URL("..", import.meta.url);
const read = (path) => fs.readFileSync(new URL(path, root), "utf8");

test("crew asset migration pins immutable bindings and preserves built-in ids", () => {
  const migration = read("migrations/0073_crew_profiles_assets.sql");
  assert.doesNotMatch(
    migration,
    /DROP CONSTRAINT IF EXISTS agents_template_id_key/,
  );
  assert.match(migration, /asset_version INTEGER NOT NULL/);
  assert.match(migration, /asset_body TEXT/);
  assert.match(migration, /profile_kind TEXT NOT NULL DEFAULT 'built_in'/);
});

test("crew resolver returns the pinned binding snapshot", () => {
  const resolver = read("lib/db/crew-assets.ts");
  assert.match(resolver, /getCrewAssetSnapshots/);
  assert.match(resolver, /aa\.asset_version AS version/);
  assert.match(resolver, /aa\.asset_body AS body/);
  assert.match(resolver, /WHERE aa\.agent_id=\$\{agentId\}/);
});
