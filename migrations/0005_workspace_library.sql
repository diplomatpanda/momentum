ALTER TABLE quests
  ADD COLUMN IF NOT EXISTS source_item_id UUID REFERENCES content_items(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS quests_source_item_unique_idx
  ON quests (source_item_id)
  WHERE source_item_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS project_library_items (
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  item_id UUID NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, item_id)
);
CREATE INDEX IF NOT EXISTS project_library_items_item_idx
  ON project_library_items (item_id, project_id);

CREATE TABLE IF NOT EXISTS quest_library_items (
  quest_id UUID NOT NULL REFERENCES quests(id) ON DELETE CASCADE,
  item_id UUID NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (quest_id, item_id)
);
CREATE INDEX IF NOT EXISTS quest_library_items_item_idx
  ON quest_library_items (item_id, quest_id);
