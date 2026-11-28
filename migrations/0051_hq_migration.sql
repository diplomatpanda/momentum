-- Reversible owner-reviewed HQ vault migrations.
-- This ledger is separate from the bounded M26 pilot ledger so a broad HQ
-- reconciliation can be retried without changing accepted pilot evidence.
CREATE TABLE hq_migration_batches (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  source_fingerprint TEXT NOT NULL CHECK (source_fingerprint ~ '^[0-9a-f]{64}$'),
  manifest_checksum TEXT NOT NULL CHECK (manifest_checksum ~ '^[0-9a-f]{64}$'),
  plan_checksum TEXT NOT NULL CHECK (plan_checksum ~ '^[0-9a-f]{64}$'),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','applied','blocked','rolled_back')),
  expected_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
  actual_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  applied_at TIMESTAMPTZ,
  rolled_back_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_key, source_fingerprint, manifest_checksum, plan_checksum)
);

CREATE TABLE hq_migration_entries (
  id UUID PRIMARY KEY,
  batch_id UUID NOT NULL REFERENCES hq_migration_batches(id) ON DELETE RESTRICT,
  sequence INTEGER NOT NULL CHECK (sequence > 0),
  source_key TEXT NOT NULL CHECK (char_length(source_key) BETWEEN 1 AND 500),
  source_path TEXT NOT NULL CHECK (char_length(source_path) BETWEEN 1 AND 2048),
  source_checksum TEXT NOT NULL CHECK (source_checksum ~ '^[0-9a-f]{64}$'),
  entry_kind TEXT NOT NULL CHECK (entry_kind IN ('project-area','project','quest-group','quest','note','link','review','weekly')),
  destination_id UUID,
  decision TEXT NOT NULL CHECK (decision IN ('create','reuse','link','unresolved','skip')),
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','committed','unchanged','unresolved','rolled_back')),
  mapping JSONB NOT NULL DEFAULT '{}'::jsonb,
  before_snapshot JSONB,
  after_snapshot JSONB,
  reason_code TEXT,
  receipt_checksum TEXT CHECK (receipt_checksum IS NULL OR receipt_checksum ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (batch_id, source_key),
  UNIQUE (batch_id, sequence)
);

CREATE INDEX hq_migration_entries_destination_idx
  ON hq_migration_entries (destination_id)
  WHERE destination_id IS NOT NULL;

CREATE FUNCTION hq_migration_entries_immutable_identity()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.batch_id IS DISTINCT FROM NEW.batch_id
    OR OLD.source_key IS DISTINCT FROM NEW.source_key
    OR OLD.source_path IS DISTINCT FROM NEW.source_path
    OR OLD.source_checksum IS DISTINCT FROM NEW.source_checksum
    OR OLD.entry_kind IS DISTINCT FROM NEW.entry_kind
    OR OLD.destination_id IS DISTINCT FROM NEW.destination_id
    OR OLD.decision IS DISTINCT FROM NEW.decision
  THEN
    RAISE EXCEPTION 'HQ migration entry identity is immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER hq_migration_entries_identity_guard
BEFORE UPDATE ON hq_migration_entries
FOR EACH ROW EXECUTE FUNCTION hq_migration_entries_immutable_identity();

ALTER TABLE hq_migration_entries
  ADD COLUMN IF NOT EXISTS created_by_batch BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS mutated_by_batch BOOLEAN NOT NULL DEFAULT false;

-- Relationship rows are tracked separately from entity snapshots. This keeps
-- rollback exact when later batches add independent links to shared records.
CREATE TABLE IF NOT EXISTS hq_migration_effects (
  id UUID PRIMARY KEY,
  batch_id UUID NOT NULL REFERENCES hq_migration_batches(id) ON DELETE RESTRICT,
  source_key TEXT NOT NULL,
  effect_kind TEXT NOT NULL,
  effect_key JSONB NOT NULL,
  before_snapshot JSONB,
  after_snapshot JSONB,
  created_by_batch BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','rolled_back')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (batch_id, effect_kind, effect_key)
);
CREATE INDEX IF NOT EXISTS hq_migration_effects_batch_idx
  ON hq_migration_effects (batch_id, status, created_by_batch);

CREATE FUNCTION hq_migration_effects_identity()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.batch_id IS DISTINCT FROM NEW.batch_id
    OR OLD.source_key IS DISTINCT FROM NEW.source_key
    OR OLD.effect_kind IS DISTINCT FROM NEW.effect_kind
    OR OLD.effect_key IS DISTINCT FROM NEW.effect_key
  THEN
    RAISE EXCEPTION 'HQ migration effect identity is immutable';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS hq_migration_effects_identity_guard ON hq_migration_effects;
CREATE TRIGGER hq_migration_effects_identity_guard
BEFORE UPDATE ON hq_migration_effects
FOR EACH ROW EXECUTE FUNCTION hq_migration_effects_identity();
