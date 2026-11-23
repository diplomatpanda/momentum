-- M25-01: private, owner-scoped people records and identity review.
-- People are intentionally not part of the Library/search tables.  A future
-- relationship migration can add links without changing these stable IDs.
CREATE TABLE IF NOT EXISTS people (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  request_id UUID NOT NULL UNIQUE,
  display_name TEXT NOT NULL CHECK (length(btrim(display_name)) > 0),
  normalized_display_name TEXT NOT NULL CHECK (length(normalized_display_name) > 0),
  organization TEXT,
  contact_channels JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS people_owner_updated_idx
  ON people (owner_key, updated_at DESC, id);
CREATE INDEX IF NOT EXISTS people_owner_normalized_name_idx
  ON people (owner_key, normalized_display_name, id);

CREATE TABLE IF NOT EXISTS person_aliases (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  person_id UUID NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  alias TEXT NOT NULL CHECK (length(btrim(alias)) > 0),
  normalized_alias TEXT NOT NULL CHECK (length(normalized_alias) > 0),
  source_item_id UUID REFERENCES content_items(id) ON DELETE RESTRICT,
  source_item_version INTEGER CHECK (source_item_version IS NULL OR source_item_version > 0),
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (person_id, normalized_alias)
);

CREATE INDEX IF NOT EXISTS person_aliases_owner_normalized_idx
  ON person_aliases (owner_key, normalized_alias, person_id);

-- One canonical Library source may explain one field at a time.  This is
-- optional by design and leaves room for M26 batch provenance later.
CREATE TABLE IF NOT EXISTS person_field_sources (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  person_id UUID NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  field_name TEXT NOT NULL CHECK (field_name IN ('display_name', 'alias', 'organization', 'contact_channels', 'notes')),
  field_key TEXT,
  source_item_id UUID NOT NULL REFERENCES content_items(id) ON DELETE RESTRICT,
  source_item_version INTEGER CHECK (source_item_version IS NULL OR source_item_version > 0),
  source_locator TEXT,
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (person_id, field_name, field_key, source_item_id)
);

CREATE INDEX IF NOT EXISTS person_field_sources_person_idx
  ON person_field_sources (person_id, field_name, created_at, id);

-- Full snapshots make edits auditable without rewriting person IDs or links.
CREATE TABLE IF NOT EXISTS person_versions (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  person_id UUID NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version > 0),
  display_name TEXT NOT NULL,
  normalized_display_name TEXT NOT NULL,
  organization TEXT,
  contact_channels JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT NOT NULL DEFAULT '',
  aliases JSONB NOT NULL DEFAULT '[]'::jsonb,
  recorded_at TIMESTAMPTZ NOT NULL,
  UNIQUE (person_id, version)
);

CREATE TABLE IF NOT EXISTS person_merge_candidates (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  left_person_id UUID NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  right_person_id UUID NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  evidence JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'keep_separate', 'approval_for_later_merge')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  CHECK (left_person_id < right_person_id),
  UNIQUE (owner_key, left_person_id, right_person_id)
);

CREATE INDEX IF NOT EXISTS person_merge_candidates_owner_order_idx
  ON person_merge_candidates (owner_key, left_person_id, right_person_id);

-- Decisions are append-only history; the candidate's current status is only a
-- convenient projection for review and never causes an automatic merge.
CREATE TABLE IF NOT EXISTS person_identity_decisions (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  candidate_id UUID NOT NULL REFERENCES person_merge_candidates(id) ON DELETE CASCADE,
  request_id UUID NOT NULL UNIQUE,
  from_status TEXT NOT NULL CHECK (from_status IN ('pending', 'keep_separate', 'approval_for_later_merge')),
  to_status TEXT NOT NULL CHECK (to_status IN ('keep_separate', 'approval_for_later_merge')),
  candidate_version INTEGER NOT NULL CHECK (candidate_version > 0),
  decided_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS person_identity_decisions_candidate_idx
  ON person_identity_decisions (candidate_id, decided_at, id);
