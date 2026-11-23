ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS source_template_id UUID,
  ADD COLUMN IF NOT EXISTS source_template_kind TEXT,
  ADD COLUMN IF NOT EXISTS source_template_version INTEGER;

ALTER TABLE quests
  ADD COLUMN IF NOT EXISTS source_template_id UUID,
  ADD COLUMN IF NOT EXISTS source_template_kind TEXT,
  ADD COLUMN IF NOT EXISTS source_template_version INTEGER;

CREATE UNIQUE INDEX IF NOT EXISTS projects_owner_id_uq
  ON projects (owner_key, id);
CREATE UNIQUE INDEX IF NOT EXISTS quests_owner_id_uq
  ON quests (owner_key, id);

CREATE TABLE IF NOT EXISTS project_templates (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  request_id UUID NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE (owner_key, request_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS project_templates_owner_id_uq
  ON project_templates (owner_key, id);

CREATE TABLE IF NOT EXISTS quest_templates (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  request_id UUID NOT NULL,
  project_template_id UUID,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  estimate_minutes INTEGER CHECK (estimate_minutes IS NULL OR estimate_minutes > 0),
  blocked_reason TEXT,
  position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE (owner_key, request_id),
  CONSTRAINT quest_templates_owner_project_fk
    FOREIGN KEY (owner_key, project_template_id)
    REFERENCES project_templates (owner_key, id)
    ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS quest_templates_owner_id_uq
  ON quest_templates (owner_key, id);
CREATE UNIQUE INDEX IF NOT EXISTS quest_templates_project_position_uq
  ON quest_templates (owner_key, project_template_id, position)
  WHERE project_template_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS template_apply_receipts (
  owner_key TEXT NOT NULL DEFAULT 'local',
  request_id UUID NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('project', 'quest')),
  project_template_id UUID,
  quest_template_id UUID,
  template_version INTEGER NOT NULL CHECK (template_version > 0),
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  normalized_payload JSONB NOT NULL,
  target_project_id UUID,
  target_project_version INTEGER,
  project_id UUID,
  quest_ids UUID[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (owner_key, request_id),
  CONSTRAINT template_apply_receipts_source_ck CHECK (
    (mode = 'project' AND project_template_id IS NOT NULL AND quest_template_id IS NULL)
    OR
    (mode = 'quest' AND project_template_id IS NULL AND quest_template_id IS NOT NULL)
  ),
  CONSTRAINT template_apply_receipts_target_pair_ck CHECK (
    (target_project_id IS NULL AND target_project_version IS NULL)
    OR
    (target_project_id IS NOT NULL AND target_project_version IS NOT NULL AND target_project_version > 0)
  ),
  CONSTRAINT template_apply_receipts_owner_project_template_fk
    FOREIGN KEY (owner_key, project_template_id)
    REFERENCES project_templates (owner_key, id),
  CONSTRAINT template_apply_receipts_owner_quest_template_fk
    FOREIGN KEY (owner_key, quest_template_id)
    REFERENCES quest_templates (owner_key, id),
  CONSTRAINT template_apply_receipts_owner_target_project_fk
    FOREIGN KEY (owner_key, target_project_id)
    REFERENCES projects (owner_key, id),
  CONSTRAINT template_apply_receipts_owner_project_fk
    FOREIGN KEY (owner_key, project_id)
    REFERENCES projects (owner_key, id)
);
CREATE INDEX IF NOT EXISTS template_apply_receipts_owner_template_idx
  ON template_apply_receipts (owner_key, project_template_id, quest_template_id);

ALTER TABLE projects
  ADD CONSTRAINT projects_source_template_kind_ck CHECK (
    source_template_kind IS NULL OR source_template_kind IN ('project', 'quest')
  );
ALTER TABLE projects
  ADD CONSTRAINT projects_source_template_version_ck CHECK (
    (source_template_id IS NULL AND source_template_kind IS NULL AND source_template_version IS NULL)
    OR
    (source_template_id IS NOT NULL AND source_template_kind IS NOT NULL AND source_template_version > 0)
  );
ALTER TABLE quests
  ADD CONSTRAINT quests_source_template_kind_ck CHECK (
    source_template_kind IS NULL OR source_template_kind IN ('project', 'quest')
  );
ALTER TABLE quests
  ADD CONSTRAINT quests_source_template_version_ck CHECK (
    (source_template_id IS NULL AND source_template_kind IS NULL AND source_template_version IS NULL)
    OR
    (source_template_id IS NOT NULL AND source_template_kind IS NOT NULL AND source_template_version > 0)
  );
