-- M26-03 canonical apply/rollback receipt proofs.
-- Consolidated here so no obsolete provisional migration is activated.


-- Source: migrations/0029_synthetic_import_apply_proof.sql
-- Provisional M26-03 apply-proof compatibility boundary.
-- This additive table preserves legacy 0026 receipts without backfilling them.
-- Verify migration numbering against the integration inventory before merge.
CREATE TABLE import_apply_receipt_proofs (
  batch_id UUID NOT NULL REFERENCES import_batches(id) ON DELETE RESTRICT,
  sequence INTEGER NOT NULL CHECK (sequence > 0),
  entry_id UUID NOT NULL,
  request_id UUID NOT NULL,
  lease_fence BIGINT NOT NULL CHECK (lease_fence > 0),
  canonical_apply_hash TEXT NOT NULL CHECK (canonical_apply_hash ~ '^[0-9a-f]{64}$'),
  evidence JSONB NOT NULL CHECK (
    jsonb_typeof(evidence) = 'object'
    AND octet_length(evidence::text) <= 8192
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (batch_id, entry_id),
  UNIQUE (batch_id, sequence),
  UNIQUE (request_id),
  CONSTRAINT import_apply_proofs_entry_sequence_batch_fk
    FOREIGN KEY (batch_id, entry_id, sequence)
    REFERENCES import_ledger_entries (batch_id, id, sequence) ON DELETE RESTRICT
);

CREATE INDEX import_apply_receipt_proofs_batch_sequence_idx
  ON import_apply_receipt_proofs (batch_id, sequence);

CREATE FUNCTION momentum_validate_import_apply_receipt_proof()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  batch RECORD;
  receipt RECORD;
BEGIN
  SELECT lease_fence, lease_owner, lease_expires_at, state
    INTO batch
    FROM import_batches
   WHERE id = NEW.batch_id
     AND owner_key = 'local';

  IF NOT FOUND
     OR batch.state NOT IN ('applying', 'reconciling')
     OR batch.lease_owner IS NULL
     OR batch.lease_expires_at IS NULL
     OR batch.lease_expires_at <= clock_timestamp()
     OR batch.lease_fence <> NEW.lease_fence THEN
    RAISE EXCEPTION 'apply receipt proof fence is not active for its batch';
  END IF;

  SELECT request_id, receipt_checksum
       , before_fingerprint, after_fingerprint, result, reason_code
    INTO receipt
    FROM import_operation_receipts
   WHERE batch_id = NEW.batch_id
     AND operation = 'apply'
     AND entry_id = NEW.entry_id
     AND sequence = NEW.sequence;

  IF NOT FOUND
     OR receipt.request_id <> NEW.request_id
     OR receipt.receipt_checksum <> NEW.canonical_apply_hash THEN
    RAISE EXCEPTION 'apply receipt proof does not match its receipt';
  END IF;

  IF jsonb_typeof(NEW.evidence) IS DISTINCT FROM 'object'
     OR octet_length(NEW.evidence::text) > 8192
     OR NEW.evidence IS DISTINCT FROM jsonb_build_object(
       'kind', 'm26-apply-receipt-v1',
       'batchId', NEW.batch_id::text,
       'sequence', NEW.sequence,
       'entryId', NEW.entry_id::text,
       'requestId', NEW.request_id::text,
       'result', receipt.result,
       'beforeFingerprint', receipt.before_fingerprint,
       'afterFingerprint', receipt.after_fingerprint,
       'reasonCode', receipt.reason_code
     ) THEN
    RAISE EXCEPTION 'apply receipt proof evidence does not match its receipt';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER import_apply_receipt_proofs_validate_receipt
  BEFORE INSERT ON import_apply_receipt_proofs
  FOR EACH ROW
  EXECUTE FUNCTION momentum_validate_import_apply_receipt_proof();

CREATE FUNCTION momentum_reject_import_apply_proof_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'import apply receipt proofs are append-only';
END;
$$;

CREATE TRIGGER import_apply_receipt_proofs_append_only
  BEFORE UPDATE OR DELETE ON import_apply_receipt_proofs
  FOR EACH ROW
  EXECUTE FUNCTION momentum_reject_import_apply_proof_mutation();


-- Source: migrations/0031_synthetic_rollback_admission.sql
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


-- Source: migrations/0032_synthetic_rollback_receipt_proof.sql
-- M26-03b immutable rollback receipt evidence. 0030 remains reserved by M24.
-- Keep the legacy 0026 result vocabulary unchanged for apply and rollback.
-- The only new receipt result is rollback-only `skipped`.
ALTER TABLE import_operation_receipts
  DROP CONSTRAINT import_operation_receipts_result_check,
  ADD CONSTRAINT import_operation_receipts_result_check CHECK (
    result IN ('created','reused','linked','unresolved','unchanged','archived',
               'retired','quarantined','conflict','failed')
    OR (operation = 'rollback' AND result = 'skipped')
  );

CREATE TABLE import_rollback_receipt_proofs (
  batch_id UUID NOT NULL REFERENCES import_batches(id) ON DELETE RESTRICT,
  sequence INTEGER NOT NULL CHECK (sequence > 0),
  entry_id UUID NOT NULL REFERENCES import_ledger_entries(id) ON DELETE RESTRICT,
  request_id UUID NOT NULL,
  lease_fence BIGINT NOT NULL CHECK (lease_fence > 0),
  canonical_rollback_hash TEXT NOT NULL CHECK (canonical_rollback_hash ~ '^[0-9a-f]{64}$'),
  evidence JSONB NOT NULL CHECK (
    jsonb_typeof(evidence) = 'object'
    AND octet_length(evidence::text) <= 8192
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (batch_id, entry_id),
  UNIQUE (batch_id, sequence),
  UNIQUE (request_id)
);

CREATE INDEX import_rollback_receipt_proofs_batch_sequence_idx
  ON import_rollback_receipt_proofs (batch_id, sequence);

CREATE FUNCTION momentum_validate_import_rollback_receipt_proof()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  batch RECORD;
  receipt RECORD;
  database_now TIMESTAMPTZ := now();
  invalid_key TEXT;
BEGIN
  SELECT lease_fence, lease_owner, lease_expires_at, state
    INTO batch
    FROM import_batches
   WHERE id = NEW.batch_id
     AND owner_key = 'local';

  IF NOT FOUND
     OR batch.state <> 'reconciling'
     OR batch.lease_owner IS NULL
     OR batch.lease_expires_at IS NULL
     OR batch.lease_expires_at <= database_now
     OR batch.lease_fence <> NEW.lease_fence THEN
    RAISE EXCEPTION 'rollback receipt proof fence is not active for its batch';
  END IF;

  SELECT request_id, receipt_checksum, result
    INTO receipt
    FROM import_operation_receipts
   WHERE batch_id = NEW.batch_id
     AND operation = 'rollback'
     AND entry_id = NEW.entry_id
     AND sequence = NEW.sequence;

  IF NOT FOUND
     OR receipt.request_id <> NEW.request_id
     OR receipt.receipt_checksum <> NEW.canonical_rollback_hash THEN
    RAISE EXCEPTION 'rollback receipt proof does not match its receipt';
  END IF;

  SELECT candidate.key
    INTO invalid_key
    FROM jsonb_object_keys(NEW.evidence) AS candidate(key)
   WHERE candidate.key NOT IN (
     'kind', 'batchId', 'rollbackRequestId', 'sequence', 'entryId',
     'requestId', 'result', 'reasonCode', 'leaseFence', 'destinationId',
     'expectedVersion', 'observedVersion', 'expectedFingerprint',
     'observedFingerprint', 'ownerKey', 'importId', 'sourceVersion',
     'sourceChecksum', 'relationStatus'
   )
   LIMIT 1;
  IF invalid_key IS NOT NULL
     OR NEW.evidence->>'kind' <> 'm26-rollback-receipt-v1'
     OR NEW.evidence->>'batchId' <> NEW.batch_id::text
     OR NEW.evidence->>'sequence' <> NEW.sequence::text
     OR NEW.evidence->>'entryId' <> NEW.entry_id::text
     OR NEW.evidence->>'requestId' <> NEW.request_id::text
     OR NEW.evidence->>'result' <> receipt.result
     OR (NEW.evidence->>'leaseFence')::bigint <> NEW.lease_fence THEN
    RAISE EXCEPTION 'rollback receipt proof evidence does not match its receipt';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER import_rollback_receipt_proofs_validate_receipt
  BEFORE INSERT ON import_rollback_receipt_proofs
  FOR EACH ROW
  EXECUTE FUNCTION momentum_validate_import_rollback_receipt_proof();

CREATE FUNCTION momentum_reject_import_rollback_receipt_proof_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'import rollback receipt proofs are append-only';
END;
$$;

CREATE TRIGGER import_rollback_receipt_proofs_append_only
  BEFORE UPDATE OR DELETE ON import_rollback_receipt_proofs
  FOR EACH ROW
  EXECUTE FUNCTION momentum_reject_import_rollback_receipt_proof_mutation();
