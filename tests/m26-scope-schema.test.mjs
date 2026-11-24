import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

const migration = join(
  process.cwd(),
  "held-migrations",
  "0037_vault_pilot_scope_acceptance.sql",
);

test("0037 keeps reviewed vault scope separate and path-free", async () => {
  const sql = await readFile(migration, "utf8");
  assert.match(sql, /CREATE TABLE import_scope_reviews/);
  assert.match(
    sql,
    /scope_kind TEXT NOT NULL CHECK \(scope_kind = 'vault-pilot'\)/,
  );
  assert.match(
    sql,
    /source_kind TEXT NOT NULL CHECK \(source_kind = 'vault-snapshot'\)/,
  );
  assert.match(sql, /snapshot_fingerprint TEXT NOT NULL/);
  assert.match(sql, /selected_roots JSONB NOT NULL/);
  assert.match(sql, /selected_source_keys JSONB NOT NULL/);
  assert.match(
    sql,
    /state TEXT NOT NULL DEFAULT 'pending'.*'approved'.*'consumed'/s,
  );
  assert.doesNotMatch(
    sql,
    /source_path TEXT|snapshot_path TEXT|absolute_path TEXT/,
  );
  assert.match(sql, /CREATE TABLE import_scope_acceptances/);
  assert.match(
    sql,
    /scope_review_id UUID NOT NULL REFERENCES import_scope_reviews/,
  );
  assert.match(sql, /batch_id UUID REFERENCES import_batches/);
  assert.match(sql, /approval_receipt_checksum TEXT NOT NULL/);
  assert.match(sql, /import_scope_acceptances_append_only/);
});
