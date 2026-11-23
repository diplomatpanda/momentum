-- M25-02: owner-scoped interactions, field provenance, and durable relationships.
-- This migration is additive. M25-04 owns portable export/restore projection.
CREATE TABLE IF NOT EXISTS person_interactions (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  request_id UUID NOT NULL UNIQUE,
  request_payload_hash TEXT NOT NULL CHECK (request_payload_hash ~ '^[a-f0-9]{64}$'),
  person_id UUID NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  occurred_at TIMESTAMPTZ NOT NULL,
  summary TEXT NOT NULL CHECK (length(btrim(summary)) > 0),
  channel TEXT NOT NULL CHECK (length(btrim(channel)) BETWEEN 1 AND 80),
  follow_up_on DATE,
  source_item_id UUID REFERENCES content_items(id) ON DELETE RESTRICT,
  source_item_version INTEGER CHECK (source_item_version IS NULL OR source_item_version > 0),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  CONSTRAINT person_interactions_source_pair_ck
    CHECK ((source_item_id IS NULL) = (source_item_version IS NULL))
);

CREATE INDEX IF NOT EXISTS person_interactions_owner_person_occurred_idx
  ON person_interactions (owner_key, person_id, occurred_at DESC, id);
CREATE INDEX IF NOT EXISTS person_interactions_owner_follow_up_idx
  ON person_interactions (owner_key, follow_up_on, id);
CREATE INDEX IF NOT EXISTS person_interactions_owner_source_idx
  ON person_interactions (owner_key, source_item_id, id);

CREATE TABLE IF NOT EXISTS person_interaction_versions (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  interaction_id UUID NOT NULL REFERENCES person_interactions(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version > 0),
  occurred_at TIMESTAMPTZ NOT NULL,
  summary TEXT NOT NULL CHECK (length(btrim(summary)) > 0),
  channel TEXT NOT NULL CHECK (length(btrim(channel)) BETWEEN 1 AND 80),
  follow_up_on DATE,
  source_item_id UUID REFERENCES content_items(id) ON DELETE RESTRICT,
  source_item_version INTEGER CHECK (source_item_version IS NULL OR source_item_version > 0),
  recorded_at TIMESTAMPTZ NOT NULL,
  CONSTRAINT person_interaction_versions_source_pair_ck
    CHECK ((source_item_id IS NULL) = (source_item_version IS NULL)),
  UNIQUE (interaction_id, version)
);

CREATE TABLE IF NOT EXISTS person_interaction_sources (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  interaction_id UUID NOT NULL REFERENCES person_interactions(id) ON DELETE CASCADE,
  field_name TEXT NOT NULL CHECK (
    field_name IN ('occurred_at', 'summary', 'channel', 'follow_up_on', 'source_item_id')
  ),
  field_key TEXT NOT NULL DEFAULT '',
  source_item_id UUID NOT NULL REFERENCES content_items(id) ON DELETE RESTRICT,
  source_item_version INTEGER NOT NULL CHECK (source_item_version > 0),
  source_locator TEXT NOT NULL DEFAULT '',
  import_batch_key TEXT,
  recorded_at TIMESTAMPTZ NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS person_interaction_sources_dedupe_uq
  ON person_interaction_sources (
    owner_key,
    interaction_id,
    field_name,
    field_key,
    source_item_id,
    source_item_version,
    source_locator,
    coalesce(import_batch_key, '')
  );
CREATE INDEX IF NOT EXISTS person_interaction_sources_interaction_idx
  ON person_interaction_sources (owner_key, interaction_id, recorded_at, id);

CREATE TABLE IF NOT EXISTS person_relationships (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  request_id UUID NOT NULL UNIQUE,
  person_id UUID NOT NULL REFERENCES people(id) ON DELETE RESTRICT,
  library_item_id UUID REFERENCES content_items(id) ON DELETE RESTRICT,
  project_id UUID REFERENCES projects(id) ON DELETE RESTRICT,
  quest_id UUID REFERENCES quests(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  removed_at TIMESTAMPTZ,
  removed_request_id UUID,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  CONSTRAINT person_relationships_target_ck
    CHECK (num_nonnulls(library_item_id, project_id, quest_id) = 1),
  CONSTRAINT person_relationships_removal_pair_ck
    CHECK ((removed_at IS NULL) = (removed_request_id IS NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS person_relationships_owner_library_active_uq
  ON person_relationships (owner_key, person_id, library_item_id)
  WHERE library_item_id IS NOT NULL AND removed_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS person_relationships_owner_project_active_uq
  ON person_relationships (owner_key, person_id, project_id)
  WHERE project_id IS NOT NULL AND removed_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS person_relationships_owner_quest_active_uq
  ON person_relationships (owner_key, person_id, quest_id)
  WHERE quest_id IS NOT NULL AND removed_at IS NULL;
CREATE INDEX IF NOT EXISTS person_relationships_owner_person_idx
  ON person_relationships (owner_key, person_id, removed_at, id);

CREATE TABLE IF NOT EXISTS person_relationship_removals (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  relationship_id UUID NOT NULL REFERENCES person_relationships(id) ON DELETE RESTRICT,
  relationship_version INTEGER NOT NULL CHECK (relationship_version > 0),
  request_id UUID NOT NULL UNIQUE,
  removed_at TIMESTAMPTZ NOT NULL,
  UNIQUE (relationship_id, relationship_version)
);

CREATE INDEX IF NOT EXISTS person_relationship_removals_relationship_idx
  ON person_relationship_removals (owner_key, relationship_id, relationship_version, id);
