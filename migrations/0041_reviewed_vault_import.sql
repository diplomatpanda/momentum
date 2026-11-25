-- Owner-local approval and acceptance for an exact reviewed snapshot batch.
-- The synthetic admission path remains separate. The review holds digests,
-- with source-relative evidence on the ledger and no workstation paths.
CREATE TABLE import_scope_reviews (
  id UUID PRIMARY KEY,
  batch_id UUID NOT NULL UNIQUE,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  snapshot_fingerprint TEXT NOT NULL CHECK (snapshot_fingerprint ~ '^[0-9a-f]{64}$'),
  manifest_checksum TEXT NOT NULL CHECK (manifest_checksum ~ '^[0-9a-f]{64}$'),
  selection_fingerprint TEXT NOT NULL CHECK (selection_fingerprint ~ '^[0-9a-f]{64}$'),
  plan_checksum TEXT NOT NULL CHECK (plan_checksum ~ '^[0-9a-f]{64}$'),
  acquisition_fingerprint TEXT CHECK (acquisition_fingerprint ~ '^[0-9a-f]{64}$'),
  permission_snapshot_checksum TEXT NOT NULL CHECK (permission_snapshot_checksum ~ '^[0-9a-f]{64}$'),
  approval_checksum TEXT NOT NULL CHECK (approval_checksum ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, batch_id)
);

CREATE TABLE import_scope_revocations (
  scope_review_id UUID PRIMARY KEY REFERENCES import_scope_reviews(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE import_scope_acceptances (
  batch_id UUID PRIMARY KEY REFERENCES import_batches(id) ON DELETE RESTRICT,
  scope_review_id UUID NOT NULL UNIQUE,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  reconciliation_checksum TEXT NOT NULL CHECK (reconciliation_checksum ~ '^[0-9a-f]{64}$'),
  acceptance_checksum TEXT NOT NULL CHECK (acceptance_checksum ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (scope_review_id, batch_id) REFERENCES import_scope_reviews(id, batch_id)
    ON DELETE RESTRICT
);

CREATE FUNCTION prevent_import_scope_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'reviewed import evidence is immutable';
END;
$$;

CREATE TRIGGER import_scope_reviews_immutable
BEFORE UPDATE OR DELETE ON import_scope_reviews
FOR EACH ROW EXECUTE FUNCTION prevent_import_scope_mutation();
CREATE TRIGGER import_scope_revocations_immutable
BEFORE UPDATE OR DELETE ON import_scope_revocations
FOR EACH ROW EXECUTE FUNCTION prevent_import_scope_mutation();
CREATE TRIGGER import_scope_acceptances_immutable
BEFORE UPDATE OR DELETE ON import_scope_acceptances
FOR EACH ROW EXECUTE FUNCTION prevent_import_scope_mutation();

ALTER TABLE import_batches DROP CONSTRAINT import_batches_source_kind_check;
ALTER TABLE import_batches ADD CONSTRAINT import_batches_source_kind_check
  CHECK (source_kind IN ('synthetic-vault-fixture', 'vault-snapshot'));

CREATE FUNCTION require_reviewed_import_scope()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  review import_scope_reviews%ROWTYPE;
  expected_revision TEXT;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.source_kind IS DISTINCT FROM NEW.source_kind THEN
    RAISE EXCEPTION 'import source kind is immutable';
  END IF;
  IF NEW.source_kind <> 'vault-snapshot' THEN
    RETURN NEW;
  END IF;
  SELECT r.* INTO review
  FROM import_scope_reviews r
  WHERE r.batch_id = NEW.id AND r.owner_key = NEW.owner_key
    AND r.snapshot_fingerprint = NEW.source_fingerprint
    AND r.manifest_checksum = NEW.manifest_checksum
    AND r.selection_fingerprint = NEW.mapping_fingerprint
    AND r.permission_snapshot_checksum = NEW.permission_snapshot_checksum
  FOR UPDATE;
  expected_revision := CASE WHEN review.acquisition_fingerprint IS NULL
    THEN 'reviewed-vault-fixture-v1' ELSE 'reviewed-vault-pilot-v1' END;
  IF review.id IS NULL OR (
    review.acquisition_fingerprint IS NULL
    AND current_database() !~ '^momentum_m(20|26)_[a-z0-9_]+_[0-9a-f]{32}$'
  ) OR NEW.fixture_revision IS DISTINCT FROM expected_revision
  OR NEW.permission_snapshot IS DISTINCT FROM jsonb_build_object(
    'version', 1, 'operation', 'reviewed-vault-pilot', 'ownerKey', review.owner_key,
    'scopeReviewId', review.id::text, 'batchId', review.batch_id::text,
    'snapshotFingerprint', review.snapshot_fingerprint, 'manifestChecksum', review.manifest_checksum,
    'selectionFingerprint', review.selection_fingerprint, 'planChecksum', review.plan_checksum,
    'acquisitionFingerprint', review.acquisition_fingerprint, 'maxEntries', 64, 'maxAttachments', 1,
    'destinationKinds', jsonb_build_array('project', 'quest', 'note', 'note-relation', 'content-item-attachment')
  ) OR (
    NEW.state IN ('pending', 'applying', 'applied') AND EXISTS (
      SELECT 1 FROM import_scope_revocations WHERE scope_review_id = review.id
    )
  ) THEN
    RAISE EXCEPTION 'reviewed import requires a current matching approval';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER import_batches_reviewed_scope
BEFORE INSERT OR UPDATE ON import_batches
FOR EACH ROW EXECUTE FUNCTION require_reviewed_import_scope();

CREATE FUNCTION require_reconcilable_import_scope()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  batch import_batches%ROWTYPE;
BEGIN
  SELECT b.* INTO batch FROM import_batches b WHERE b.id = NEW.batch_id FOR UPDATE;
  PERFORM 1 FROM import_scope_reviews WHERE id = NEW.scope_review_id FOR UPDATE;
  IF batch.source_kind IS DISTINCT FROM 'vault-snapshot'
    OR batch.owner_key IS DISTINCT FROM NEW.owner_key
    OR batch.state IS DISTINCT FROM 'applied'
    OR batch.apply_receipt_checksum IS NULL
    OR batch.reconciled_at IS NULL
    OR batch.lease_owner IS NOT NULL
    OR batch.rollback_receipt_checksum IS NOT NULL
    OR EXISTS (SELECT 1 FROM import_scope_revocations WHERE scope_review_id = NEW.scope_review_id)
  THEN
    RAISE EXCEPTION 'import acceptance requires a reconciled batch and current approval';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER import_scope_acceptances_reconciled
BEFORE INSERT ON import_scope_acceptances
FOR EACH ROW EXECUTE FUNCTION require_reconcilable_import_scope();

CREATE FUNCTION lock_import_scope_for_revocation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM import_scope_reviews WHERE id = NEW.scope_review_id FOR UPDATE;
  RETURN NEW;
END;
$$;

CREATE TRIGGER import_scope_revocations_lock
BEFORE INSERT ON import_scope_revocations
FOR EACH ROW EXECUTE FUNCTION lock_import_scope_for_revocation();
