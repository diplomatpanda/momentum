-- M26-02 durable synthetic import ledger. This migration is deliberately
-- limited to the local synthetic-vault-fixture boundary; no production
-- importer or source-path capability is implied by these tables.
CREATE TABLE import_batches (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  schema_version INTEGER NOT NULL CHECK (schema_version > 0),
  source_kind TEXT NOT NULL CHECK (source_kind = 'synthetic-vault-fixture'),
  fixture_revision TEXT NOT NULL CHECK (char_length(fixture_revision) BETWEEN 1 AND 200),
  source_fingerprint TEXT NOT NULL CHECK (source_fingerprint ~ '^[0-9a-f]{64}$'),
  manifest_checksum TEXT NOT NULL CHECK (manifest_checksum ~ '^[0-9a-f]{64}$'),
  mapping_fingerprint TEXT NOT NULL CHECK (mapping_fingerprint ~ '^[0-9a-f]{64}$'),
  permission_snapshot JSONB NOT NULL,
  permission_snapshot_checksum TEXT NOT NULL CHECK (permission_snapshot_checksum ~ '^[0-9a-f]{64}$'),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','applying','applied','reconciling','rolled_back','blocked')),
  expected_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
  actual_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
  lease_owner TEXT,
  lease_fence BIGINT NOT NULL DEFAULT 0 CHECK (lease_fence >= 0),
  lease_expires_at TIMESTAMPTZ,
  apply_receipt_checksum TEXT CHECK (apply_receipt_checksum IS NULL OR apply_receipt_checksum ~ '^[0-9a-f]{64}$'),
  rollback_receipt_checksum TEXT CHECK (rollback_receipt_checksum IS NULL OR rollback_receipt_checksum ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  applied_at TIMESTAMPTZ,
  reconciled_at TIMESTAMPTZ,
  rolled_back_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT import_batches_lease_state CHECK (
    (lease_owner IS NULL AND lease_expires_at IS NULL)
    OR (lease_owner IS NOT NULL AND char_length(lease_owner) BETWEEN 1 AND 200 AND lease_expires_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX import_batches_identity_idx ON import_batches (
  owner_key, source_kind, source_fingerprint, manifest_checksum, mapping_fingerprint
);

CREATE TABLE import_ledger_entries (
  id UUID PRIMARY KEY,
  batch_id UUID NOT NULL REFERENCES import_batches(id) ON DELETE RESTRICT,
  sequence INTEGER NOT NULL CHECK (sequence > 0),
  source_key TEXT NOT NULL CHECK (char_length(source_key) BETWEEN 1 AND 500),
  entry_kind TEXT NOT NULL CHECK (entry_kind IN ('project','quest','note','attachment','link')),
  source_path TEXT NOT NULL CHECK (char_length(source_path) BETWEEN 1 AND 2048),
  source_checksum TEXT NOT NULL CHECK (source_checksum ~ '^[0-9a-f]{64}$'),
  occurrence_locator TEXT,
  destination_kind TEXT,
  destination_id UUID,
  canonical_relation_id UUID REFERENCES note_relations(id) ON DELETE RESTRICT,
  planned_fingerprint TEXT NOT NULL CHECK (planned_fingerprint ~ '^[0-9a-f]{64}$'),
  observed_version INTEGER CHECK (observed_version IS NULL OR observed_version > 0),
  decision TEXT NOT NULL CHECK (decision IN ('create','reuse','link','unresolved','skip','conflict')),
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','staged','committed','unchanged','conflict','unresolved','rolled_back')),
  candidate_destinations JSONB NOT NULL DEFAULT '[]'::jsonb,
  provenance JSONB NOT NULL DEFAULT '{}'::jsonb,
  before_snapshot JSONB,
  after_snapshot JSONB,
  reason_code TEXT,
  reason_evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
  retry_class TEXT CHECK (retry_class IS NULL OR retry_class IN ('safe-retry','new-review','manual-review')),
  operation_receipt_checksum TEXT CHECK (operation_receipt_checksum IS NULL OR operation_receipt_checksum ~ '^[0-9a-f]{64}$'),
  blob_checksum_sha256 TEXT CHECK (blob_checksum_sha256 IS NULL OR blob_checksum_sha256 ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (batch_id, source_key),
  UNIQUE (batch_id, sequence),
  CONSTRAINT import_ledger_occurrence_length CHECK (occurrence_locator IS NULL OR char_length(occurrence_locator) BETWEEN 1 AND 500),
  CONSTRAINT import_ledger_reason_state CHECK (
    (reason_code IS NULL AND retry_class IS NULL)
    OR (reason_code IS NOT NULL AND retry_class IS NOT NULL)
  ),
  CONSTRAINT import_ledger_relation_shape CHECK (
    canonical_relation_id IS NULL OR entry_kind = 'link'
  ),
  UNIQUE (batch_id, id)
);

CREATE INDEX import_ledger_batch_status_idx
  ON import_ledger_entries (batch_id, status, sequence);
CREATE INDEX import_ledger_blob_checksum_idx
  ON import_ledger_entries (blob_checksum_sha256)
  WHERE blob_checksum_sha256 IS NOT NULL;

CREATE TABLE import_blob_leases (
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  batch_id UUID NOT NULL REFERENCES import_batches(id) ON DELETE RESTRICT,
  checksum_sha256 TEXT NOT NULL CHECK (checksum_sha256 ~ '^[0-9a-f]{64}$'),
  lease_owner TEXT NOT NULL CHECK (char_length(lease_owner) BETWEEN 1 AND 200),
  lease_fence BIGINT NOT NULL CHECK (lease_fence > 0),
  state TEXT NOT NULL CHECK (state IN ('pending','published','released','quarantined','reclaimable')),
  expires_at TIMESTAMPTZ NOT NULL,
  renewed_at TIMESTAMPTZ NOT NULL,
  byte_size BIGINT NOT NULL CHECK (byte_size >= 0 AND byte_size <= 536870912),
  source_checksum TEXT NOT NULL CHECK (source_checksum ~ '^[0-9a-f]{64}$'),
  source_key TEXT NOT NULL CHECK (char_length(source_key) BETWEEN 1 AND 500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_key, batch_id, checksum_sha256)
);

CREATE INDEX import_blob_leases_checksum_state_idx
  ON import_blob_leases (owner_key, checksum_sha256, state, expires_at);

CREATE TABLE import_operation_receipts (
  id UUID PRIMARY KEY,
  batch_id UUID NOT NULL REFERENCES import_batches(id) ON DELETE RESTRICT,
  sequence INTEGER NOT NULL CHECK (sequence > 0),
  entry_id UUID NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('apply','rollback')),
  request_id UUID NOT NULL,
  before_fingerprint TEXT CHECK (before_fingerprint IS NULL OR before_fingerprint ~ '^[0-9a-f]{64}$'),
  after_fingerprint TEXT CHECK (after_fingerprint IS NULL OR after_fingerprint ~ '^[0-9a-f]{64}$'),
  result TEXT NOT NULL CHECK (result IN ('created','reused','linked','unresolved','unchanged','archived','retired','quarantined','conflict','failed')),
  reason_code TEXT,
  receipt_checksum TEXT NOT NULL CHECK (receipt_checksum ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (batch_id, operation, entry_id),
  UNIQUE (batch_id, operation, sequence),
  UNIQUE (request_id),
  CONSTRAINT import_receipts_entry_batch_fk
    FOREIGN KEY (batch_id, entry_id)
    REFERENCES import_ledger_entries(batch_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT import_receipts_sequence_batch_fk
    FOREIGN KEY (batch_id, sequence)
    REFERENCES import_ledger_entries(batch_id, sequence)
    ON DELETE RESTRICT
);

CREATE INDEX import_operation_receipts_batch_sequence_idx
  ON import_operation_receipts (batch_id, sequence, operation);

CREATE FUNCTION prevent_import_operation_receipt_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'import operation receipts are append-only';
END;
$$;

CREATE TRIGGER import_operation_receipts_append_only
BEFORE UPDATE OR DELETE ON import_operation_receipts
FOR EACH ROW EXECUTE FUNCTION prevent_import_operation_receipt_mutation();
