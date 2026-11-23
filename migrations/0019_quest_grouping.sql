ALTER TABLE quests
  ADD COLUMN IF NOT EXISTS parent_quest_id UUID REFERENCES quests(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS milestone_id UUID REFERENCES project_milestones(id) ON DELETE RESTRICT;

ALTER TABLE quests
  ADD CONSTRAINT quests_parent_not_self CHECK (
    parent_quest_id IS NULL OR parent_quest_id <> id
  );

CREATE INDEX IF NOT EXISTS quests_parent_idx ON quests (parent_quest_id, id);
CREATE INDEX IF NOT EXISTS quests_milestone_idx ON quests (milestone_id, id);
