-- Durable, version-safe receipts for reversible Scratch conversions.
CREATE TABLE IF NOT EXISTS scratch_conversions (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  source_item_id UUID NOT NULL REFERENCES content_items(id) ON DELETE RESTRICT,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('Note', 'Link', 'Review')),
  source_version INTEGER NOT NULL CHECK (source_version > 1),
  target_kind TEXT NOT NULL CHECK (target_kind IN ('task', 'note', 'review')),
  target_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_key, source_item_id, source_version)
);
CREATE INDEX IF NOT EXISTS scratch_conversions_source_idx
  ON scratch_conversions (owner_key, source_item_id, created_at DESC);
