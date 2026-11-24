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

