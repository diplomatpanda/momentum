-- M23-01: canonical note graph metadata.  This table is intentionally
-- additive: source Markdown remains in content_items and relation rows keep
-- stable IDs even when either item is archived or renamed.
CREATE TABLE note_relations (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  request_id UUID NOT NULL UNIQUE,
  caller_id TEXT NOT NULL,
  import_id TEXT,
  source_item_id UUID NOT NULL REFERENCES content_items(id) ON DELETE RESTRICT,
  source_version INTEGER NOT NULL CHECK (source_version > 0),
  source_checksum TEXT NOT NULL CHECK (source_checksum ~ '^[0-9a-fA-F]{64}$'),
  occurrence_locator TEXT NOT NULL CHECK (char_length(occurrence_locator) BETWEEN 1 AND 500),
  raw_target TEXT NOT NULL CHECK (char_length(raw_target) BETWEEN 1 AND 1000),
  raw_fragment TEXT CHECK (raw_fragment IS NULL OR char_length(raw_fragment) BETWEEN 1 AND 1000),
  raw_label TEXT CHECK (raw_label IS NULL OR char_length(raw_label) <= 1000),
  relation_type TEXT NOT NULL CHECK (relation_type IN ('link', 'embed')),
  target_item_id UUID REFERENCES content_items(id) ON DELETE RESTRICT,
  target_status TEXT NOT NULL CHECK (target_status IN ('resolved', 'ambiguous', 'unresolved')),
  anchor_status TEXT NOT NULL CHECK (anchor_status IN ('none', 'resolved', 'ambiguous', 'missing')),
  target_candidate_ids UUID[] NOT NULL DEFAULT ARRAY[]::uuid[],
  relation_status TEXT NOT NULL DEFAULT 'active' CHECK (relation_status IN ('active', 'retired')),
  retired_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  CONSTRAINT note_relations_caller_id_length CHECK (char_length(caller_id) BETWEEN 1 AND 500),
  CONSTRAINT note_relations_import_id_length CHECK (import_id IS NULL OR char_length(import_id) BETWEEN 1 AND 500),
  CONSTRAINT note_relations_candidate_bound CHECK (cardinality(target_candidate_ids) <= 20),
  CONSTRAINT note_relations_target_state CHECK (
    (target_status = 'resolved' AND target_item_id IS NOT NULL AND cardinality(target_candidate_ids) <= 1)
    OR (target_status IN ('ambiguous', 'unresolved') AND target_item_id IS NULL)
  ),
  CONSTRAINT note_relations_anchor_state CHECK (
    (anchor_status = 'none' AND raw_fragment IS NULL)
    OR (anchor_status <> 'none' AND raw_fragment IS NOT NULL)
  )
);

CREATE UNIQUE INDEX note_relations_owner_caller_idx
  ON note_relations (owner_key, caller_id);
CREATE INDEX note_relations_owner_source_order_idx
  ON note_relations (owner_key, source_item_id, occurrence_locator, id);
CREATE INDEX note_relations_owner_target_order_idx
  ON note_relations (owner_key, target_item_id, occurrence_locator, id)
  WHERE target_item_id IS NOT NULL;
