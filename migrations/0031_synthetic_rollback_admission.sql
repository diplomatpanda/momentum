-- M26-03 rollback admission. 0030 is reserved by M24; this migration is
-- intentionally additive and stores only the server-derived owner proof.
CREATE TABLE import_rollback_authorizations (
  batch_id UUID PRIMARY KEY REFERENCES import_batches(id) ON DELETE RESTRICT,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  rollback_request_id UUID NOT NULL UNIQUE,
  apply_receipt_checksum TEXT NOT NULL CHECK (apply_receipt_checksum ~ '^[0-9a-f]{64}$'),
  permission_version TEXT NOT NULL CHECK (char_length(permission_version) BETWEEN 1 AND 200),
  permission_snapshot_checksum TEXT NOT NULL CHECK (permission_snapshot_checksum ~ '^[0-9a-f]{64}$'),
  apply_lease_fence BIGINT NOT NULL CHECK (apply_lease_fence > 0),
  ledger_authority_checksum TEXT NOT NULL CHECK (ledger_authority_checksum ~ '^[0-9a-f]{64}$'),
  confirmation_checksum TEXT NOT NULL CHECK (confirmation_checksum ~ '^[0-9a-f]{64}$'),
  confirmed_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT import_rollback_authorization_owner_batch_idx UNIQUE (owner_key, batch_id)
);

CREATE FUNCTION momentum_reject_import_rollback_authorization_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'import rollback authorizations are append-only';
END;
$$;

CREATE TRIGGER import_rollback_authorizations_append_only
  BEFORE UPDATE OR DELETE ON import_rollback_authorizations
  FOR EACH ROW
  EXECUTE FUNCTION momentum_reject_import_rollback_authorization_mutation();
