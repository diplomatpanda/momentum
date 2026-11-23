ALTER TABLE quests
  ADD COLUMN IF NOT EXISTS parent_quest_id UUID,
  ADD COLUMN IF NOT EXISTS milestone_id UUID,
  ADD CONSTRAINT quests_owner_project_id_key UNIQUE (owner_key, project_id, id);

ALTER TABLE project_milestones
  ADD CONSTRAINT milestones_owner_project_id_key UNIQUE (owner_key, project_id, id);

ALTER TABLE quests
  ADD CONSTRAINT quests_parent_not_self CHECK (
    parent_quest_id IS NULL OR parent_quest_id <> id
  ),
  ADD CONSTRAINT quests_group_requires_project CHECK (
    project_id IS NOT NULL OR (parent_quest_id IS NULL AND milestone_id IS NULL)
  );

-- The previous web runtime can still edit project_id during rollback. Protect
-- both ends of existing relationships before any grouped records are created.
ALTER TABLE quests
  ADD CONSTRAINT quests_parent_same_project_fk
    FOREIGN KEY (owner_key, project_id, parent_quest_id)
    REFERENCES quests (owner_key, project_id, id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT quests_milestone_same_project_fk
    FOREIGN KEY (owner_key, project_id, milestone_id)
    REFERENCES project_milestones (owner_key, project_id, id)
    ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE INDEX IF NOT EXISTS quests_parent_idx ON quests (parent_quest_id, id);
CREATE INDEX IF NOT EXISTS quests_milestone_idx ON quests (milestone_id, id);
