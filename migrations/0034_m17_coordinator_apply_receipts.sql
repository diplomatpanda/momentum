-- M17 owner-apply receipt draft. Held outside the default migration runner
-- until the 0028-0033 inventory, readiness marker, and typed apply contract
-- are released together. This schema records approval intent only; it does
-- not apply proposal edits, enqueue work, or change run review state.

ALTER TABLE agent_runs
  ADD CONSTRAINT agent_runs_owner_id_kind_key
    UNIQUE (owner_key, id, run_kind);

CREATE TABLE coordinator_apply_receipts (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  request_id UUID NOT NULL UNIQUE,
  run_id UUID NOT NULL,
  run_kind TEXT NOT NULL DEFAULT 'assistant_coordinator'
    CHECK (run_kind = 'assistant_coordinator'),
  proposal_version INTEGER NOT NULL CHECK (proposal_version > 0),
  immutable_artifact_checksum TEXT NOT NULL
    CHECK (immutable_artifact_checksum ~ '^[a-f0-9]{64}$'),
  selection_fingerprint TEXT NOT NULL
    CHECK (selection_fingerprint ~ '^[a-f0-9]{64}$'),
  selected_item_ids JSONB NOT NULL
    CHECK (
      jsonb_typeof(selected_item_ids) = 'array'
      AND jsonb_array_length(selected_item_ids) BETWEEN 1 AND 25
    ),
  result TEXT NOT NULL DEFAULT 'recorded'
    CHECK (result = 'recorded'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT coordinator_apply_receipts_owner_run_kind_fk
    FOREIGN KEY (owner_key, run_id, run_kind)
    REFERENCES agent_runs (owner_key, id, run_kind)
    ON DELETE RESTRICT,
  CONSTRAINT coordinator_apply_receipts_owner_run_unique
    UNIQUE (owner_key, run_id)
);

CREATE INDEX coordinator_apply_receipts_run_created_idx
  ON coordinator_apply_receipts (owner_key, run_id, created_at DESC, id);

-- The apply result is separate from the earlier approval-intent receipt. It
-- is immutable, one-per-run, and carries the exact versioned result needed for
-- replay without rereading mutable workspace projections.
CREATE TABLE coordinator_apply_results (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  request_id UUID NOT NULL UNIQUE,
  run_id UUID NOT NULL,
  run_kind TEXT NOT NULL DEFAULT 'assistant_coordinator'
    CHECK (run_kind = 'assistant_coordinator'),
  accepted_run_version INTEGER NOT NULL CHECK (accepted_run_version > 0),
  proposal_version INTEGER NOT NULL CHECK (proposal_version > 0),
  immutable_artifact_checksum TEXT NOT NULL
    CHECK (immutable_artifact_checksum ~ '^[a-f0-9]{64}$'),
  selection_fingerprint TEXT NOT NULL
    CHECK (selection_fingerprint ~ '^[a-f0-9]{64}$'),
  approval_fingerprint TEXT NOT NULL
    CHECK (approval_fingerprint ~ '^[a-f0-9]{64}$'),
  selected_item_ids JSONB NOT NULL
    CHECK (
      jsonb_typeof(selected_item_ids) = 'array'
      AND jsonb_array_length(selected_item_ids) BETWEEN 1 AND 25
    ),
  expected_items JSONB NOT NULL
    CHECK (
      jsonb_typeof(expected_items) = 'array'
      AND jsonb_array_length(expected_items) BETWEEN 1 AND 25
    ),
  result JSONB NOT NULL CHECK (jsonb_typeof(result) = 'object'),
  result_checksum TEXT NOT NULL CHECK (result_checksum ~ '^[a-f0-9]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT coordinator_apply_results_owner_run_kind_fk
    FOREIGN KEY (owner_key, run_id, run_kind)
    REFERENCES agent_runs (owner_key, id, run_kind)
    ON DELETE RESTRICT,
  CONSTRAINT coordinator_apply_results_owner_run_unique
    UNIQUE (owner_key, run_id)
);

CREATE INDEX coordinator_apply_results_run_created_idx
  ON coordinator_apply_results (owner_key, run_id, created_at DESC, id);

CREATE OR REPLACE FUNCTION m17_coordinator_apply_results_append_only()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'coordinator_apply_results is append-only'
    USING ERRCODE = '55000';
END
$$;

CREATE TRIGGER coordinator_apply_results_no_update
BEFORE UPDATE ON coordinator_apply_results
FOR EACH ROW EXECUTE FUNCTION m17_coordinator_apply_results_append_only();

CREATE TRIGGER coordinator_apply_results_no_delete
BEFORE DELETE ON coordinator_apply_results
FOR EACH ROW EXECUTE FUNCTION m17_coordinator_apply_results_append_only();
