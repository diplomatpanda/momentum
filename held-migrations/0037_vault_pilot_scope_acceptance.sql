-- M20/M26: reviewed snapshot boundary for the first owner-approved vault pilot.
--
-- This is deliberately separate from the synthetic-only 0026 ledger. It
-- records a reviewed, immutable scope without persisting an absolute source
-- path or granting a writer permission by itself. A writer must revalidate all
-- fingerprints and the approval receipt at admission time.
CREATE TABLE import_scope_reviews (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  scope_kind TEXT NOT NULL CHECK (scope_kind = 'vault-pilot'),
  source_kind TEXT NOT NULL CHECK (source_kind = 'vault-snapshot'),
  snapshot_fingerprint TEXT NOT NULL CHECK (snapshot_fingerprint ~ '^[0-9a-f]{64}$'),
  manifest_checksum TEXT NOT NULL CHECK (manifest_checksum ~ '^[0-9a-f]{64}$'),
  selection_fingerprint TEXT NOT NULL CHECK (selection_fingerprint ~ '^[0-9a-f]{64}$'),
  selected_roots JSONB NOT NULL,
  selected_source_keys JSONB NOT NULL,
  permission_snapshot JSONB NOT NULL,
  permission_snapshot_checksum TEXT NOT NULL CHECK (permission_snapshot_checksum ~ '^[0-9a-f]{64}$'),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','consumed','revoked','blocked')),
  review_version INTEGER NOT NULL DEFAULT 1 CHECK (review_version > 0),
  approval_request_id UUID,
  approval_receipt_checksum TEXT CHECK (approval_receipt_checksum IS NULL OR approval_receipt_checksum ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_at TIMESTAMPTZ,
  consumed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT import_scope_roots_array CHECK (jsonb_typeof(selected_roots) = 'array'),
  CONSTRAINT import_scope_keys_array CHECK (jsonb_typeof(selected_source_keys) = 'array'),
  CONSTRAINT import_scope_permission_object CHECK (jsonb_typeof(permission_snapshot) = 'object'),
  CONSTRAINT import_scope_approval_shape CHECK (
    (state IN ('pending','blocked') AND approval_receipt_checksum IS NULL)
    OR (state IN ('approved','consumed','revoked') AND approval_receipt_checksum IS NOT NULL)
  )
);

CREATE UNIQUE INDEX import_scope_reviews_identity_idx ON import_scope_reviews (
  owner_key, source_kind, snapshot_fingerprint, manifest_checksum,
  selection_fingerprint, review_version
);

-- The acceptance is append-only evidence binding a reviewed scope to the
-- resulting import identity. batch_id remains nullable until a writer has
-- materialized the batch; it is never a permission grant or a source path.
CREATE TABLE import_scope_acceptances (
  id UUID PRIMARY KEY,
  scope_review_id UUID NOT NULL REFERENCES import_scope_reviews(id) ON DELETE RESTRICT,
  batch_id UUID REFERENCES import_batches(id) ON DELETE RESTRICT,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  state TEXT NOT NULL DEFAULT 'accepted' CHECK (state = 'accepted'),
  review_version INTEGER NOT NULL CHECK (review_version > 0),
  snapshot_fingerprint TEXT NOT NULL CHECK (snapshot_fingerprint ~ '^[0-9a-f]{64}$'),
  manifest_checksum TEXT NOT NULL CHECK (manifest_checksum ~ '^[0-9a-f]{64}$'),
  selection_fingerprint TEXT NOT NULL CHECK (selection_fingerprint ~ '^[0-9a-f]{64}$'),
  approval_receipt_checksum TEXT NOT NULL CHECK (approval_receipt_checksum ~ '^[0-9a-f]{64}$'),
  result_checksum TEXT CHECK (result_checksum IS NULL OR result_checksum ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT import_scope_acceptance_result_initial CHECK (result_checksum IS NULL)
);

CREATE UNIQUE INDEX import_scope_acceptances_review_idx
  ON import_scope_acceptances (scope_review_id, review_version);
CREATE UNIQUE INDEX import_scope_acceptances_batch_idx
  ON import_scope_acceptances (batch_id) WHERE batch_id IS NOT NULL;

CREATE FUNCTION prevent_import_scope_acceptance_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'import scope acceptances are append-only';
END;
$$;

CREATE TRIGGER import_scope_acceptances_append_only
BEFORE UPDATE OR DELETE ON import_scope_acceptances
FOR EACH ROW EXECUTE FUNCTION prevent_import_scope_acceptance_mutation();
