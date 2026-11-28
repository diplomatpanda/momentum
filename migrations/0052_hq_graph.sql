-- Owner-approved HQ authored graph and gallery migration ledger.
-- The canonical note graph and media tables already carry the durable data;
-- these ledgers make the exact approved scope replayable and reversible.
CREATE TABLE hq_graph_migration_batches (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  source_fingerprint TEXT NOT NULL CHECK (source_fingerprint ~ '^[0-9a-f]{64}$'),
  manifest_checksum TEXT NOT NULL CHECK (manifest_checksum ~ '^[0-9a-f]{64}$'),
  plan_checksum TEXT NOT NULL CHECK (plan_checksum ~ '^[0-9a-f]{64}$'),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','rehearsed','applied','blocked','rolled_back')),
  expected_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
  actual_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  rehearsed_at TIMESTAMPTZ,
  applied_at TIMESTAMPTZ,
  rolled_back_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_key, source_fingerprint, manifest_checksum, plan_checksum)
);

CREATE TABLE hq_graph_migration_entries (
  id UUID PRIMARY KEY,
  batch_id UUID NOT NULL REFERENCES hq_graph_migration_batches(id) ON DELETE RESTRICT,
  sequence INTEGER NOT NULL CHECK (sequence > 0),
  source_key TEXT NOT NULL CHECK (char_length(source_key) BETWEEN 1 AND 500),
  source_path TEXT NOT NULL CHECK (char_length(source_path) BETWEEN 1 AND 2048),
  source_checksum TEXT NOT NULL CHECK (source_checksum ~ '^[0-9a-f]{64}$'),
  entry_kind TEXT NOT NULL CHECK (entry_kind IN ('relation','gallery','attachment')),
  destination_id UUID,
  decision TEXT NOT NULL CHECK (decision IN ('create','unresolved','skip')),
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','committed','unchanged','unresolved','rolled_back')),
  mapping JSONB NOT NULL DEFAULT '{}'::jsonb,
  before_snapshot JSONB,
  after_snapshot JSONB,
  reason_code TEXT,
  receipt_checksum TEXT CHECK (receipt_checksum IS NULL OR receipt_checksum ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (batch_id, source_key, entry_kind),
  UNIQUE (batch_id, sequence)
);

CREATE INDEX hq_graph_migration_entries_destination_idx
  ON hq_graph_migration_entries (destination_id)
  WHERE destination_id IS NOT NULL;

CREATE FUNCTION hq_graph_migration_entries_immutable_identity()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.batch_id IS DISTINCT FROM NEW.batch_id
    OR OLD.source_key IS DISTINCT FROM NEW.source_key
    OR OLD.source_path IS DISTINCT FROM NEW.source_path
    OR OLD.source_checksum IS DISTINCT FROM NEW.source_checksum
    OR OLD.entry_kind IS DISTINCT FROM NEW.entry_kind
  THEN
    RAISE EXCEPTION 'HQ graph migration entry identity is immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER hq_graph_migration_entries_identity_guard
BEFORE UPDATE ON hq_graph_migration_entries
FOR EACH ROW EXECUTE FUNCTION hq_graph_migration_entries_immutable_identity();
