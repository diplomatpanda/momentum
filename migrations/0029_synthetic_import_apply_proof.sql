-- Provisional M26-03 apply-proof compatibility boundary.
-- This additive table preserves legacy 0026 receipts without backfilling them.
-- Verify migration numbering against the integration inventory before merge.
CREATE TABLE import_apply_receipt_proofs (
  batch_id UUID NOT NULL REFERENCES import_batches(id) ON DELETE RESTRICT,
  sequence INTEGER NOT NULL CHECK (sequence > 0),
  entry_id UUID NOT NULL REFERENCES import_ledger_entries(id) ON DELETE RESTRICT,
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
  UNIQUE (request_id)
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
  database_now TIMESTAMPTZ := now();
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
     OR batch.lease_expires_at <= database_now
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

  IF NEW.evidence - ARRAY[
       'kind', 'batchId', 'sequence', 'entryId', 'requestId', 'result',
       'beforeFingerprint', 'afterFingerprint', 'reasonCode'
     ] <> '{}'::jsonb
     OR NEW.evidence->>'kind' <> 'm26-apply-receipt-v1'
     OR NEW.evidence->>'batchId' <> NEW.batch_id::text
     OR NEW.evidence->>'sequence' <> NEW.sequence::text
     OR NEW.evidence->>'entryId' <> NEW.entry_id::text
     OR NEW.evidence->>'requestId' <> NEW.request_id::text
     OR NEW.evidence->>'result' <> receipt.result
     OR (NEW.evidence->>'beforeFingerprint') IS DISTINCT FROM receipt.before_fingerprint
     OR (NEW.evidence->>'afterFingerprint') IS DISTINCT FROM receipt.after_fingerprint
     OR (NEW.evidence->>'reasonCode') IS DISTINCT FROM receipt.reason_code THEN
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
