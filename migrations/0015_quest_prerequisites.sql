CREATE TABLE IF NOT EXISTS quest_prerequisites (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  request_id UUID NOT NULL UNIQUE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  quest_id UUID NOT NULL REFERENCES quests(id) ON DELETE RESTRICT,
  prerequisite_quest_id UUID NOT NULL REFERENCES quests(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TIMESTAMPTZ NOT NULL,
  removed_at TIMESTAMPTZ,
  remove_request_id UUID UNIQUE,
  CHECK (quest_id <> prerequisite_quest_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS quest_prerequisites_active_pair_idx
  ON quest_prerequisites (quest_id, prerequisite_quest_id)
  WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS quest_prerequisites_project_idx
  ON quest_prerequisites (project_id, quest_id, prerequisite_quest_id)
  WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS quest_prerequisites_incoming_idx
  ON quest_prerequisites (prerequisite_quest_id, quest_id)
  WHERE removed_at IS NULL;
