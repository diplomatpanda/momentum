-- Manual Library link resolutions retain an exact, same-owner undo receipt.
-- Keep this separate from note_relations so canonical import proof hashes stay stable.
CREATE TABLE note_relation_resolutions (
  owner_key TEXT NOT NULL DEFAULT 'local',
  relation_id UUID NOT NULL REFERENCES note_relations(id) ON DELETE CASCADE,
  resolved_version INTEGER NOT NULL CHECK (resolved_version > 0),
  source_item_id UUID NOT NULL REFERENCES content_items(id) ON DELETE RESTRICT,
  source_version INTEGER NOT NULL CHECK (source_version > 0),
  source_checksum TEXT NOT NULL CHECK (source_checksum ~ '^[0-9a-fA-F]{64}$'),
  occurrence_locator TEXT NOT NULL CHECK (char_length(occurrence_locator) BETWEEN 1 AND 500),
  raw_target TEXT NOT NULL CHECK (char_length(raw_target) BETWEEN 1 AND 1000),
  prior_target_item_id UUID REFERENCES content_items(id) ON DELETE RESTRICT,
  prior_target_status TEXT NOT NULL CHECK (prior_target_status IN ('resolved', 'ambiguous', 'unresolved')),
  prior_anchor_status TEXT NOT NULL CHECK (prior_anchor_status IN ('none', 'resolved', 'ambiguous', 'missing')),
  prior_target_candidate_ids UUID[] NOT NULL DEFAULT ARRAY[]::uuid[],
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_key, relation_id),
  CONSTRAINT note_relation_resolutions_candidates_bound CHECK (cardinality(prior_target_candidate_ids) <= 20)
);

CREATE INDEX note_relation_resolutions_version_idx
  ON note_relation_resolutions (relation_id, resolved_version);
