-- Native source retirement.  The source copy is no longer a runtime
-- dependency for native records, but its exact identity remains auditable.
ALTER TABLE movement_review_sources
  ADD COLUMN IF NOT EXISTS native_source_item_id UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'movement_review_sources_native_source_fk'
  ) THEN
    ALTER TABLE movement_review_sources
      ADD CONSTRAINT movement_review_sources_native_source_fk
      FOREIGN KEY (owner_key, native_source_item_id)
      REFERENCES content_items(owner_key, id) ON DELETE RESTRICT;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS native_source_provenance (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  content_item_id UUID NOT NULL,
  source_path TEXT NOT NULL CHECK (char_length(source_path) BETWEEN 1 AND 2048),
  source_checksum TEXT NOT NULL CHECK (source_checksum ~ '^[0-9a-f]{64}$'),
  occurrence_locator TEXT,
  evidence_kind TEXT NOT NULL CHECK (evidence_kind IN ('source', 'attachment', 'unresolved')),
  original_reference TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (owner_key, content_item_id)
    REFERENCES content_items(owner_key, id) ON DELETE RESTRICT,
  UNIQUE (owner_key, content_item_id, source_path, source_checksum, occurrence_locator)
);

CREATE INDEX IF NOT EXISTS native_source_provenance_item_idx
  ON native_source_provenance (owner_key, content_item_id);
CREATE INDEX IF NOT EXISTS native_source_provenance_checksum_idx
  ON native_source_provenance (owner_key, source_checksum);
