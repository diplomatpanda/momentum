CREATE TABLE quest_groups (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  request_id UUID NOT NULL UNIQUE,
  project_id UUID,
  title TEXT NOT NULL CHECK (btrim(title) <> ''),
  notes TEXT NOT NULL DEFAULT '',
  legacy_root_task_id UUID UNIQUE,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (owner_key, id),
  FOREIGN KEY (owner_key, project_id) REFERENCES projects (owner_key, id)
    ON DELETE RESTRICT
);

ALTER TABLE quests
  ADD COLUMN quest_group_id UUID,
  ADD COLUMN task_request_digest TEXT,
  ADD CONSTRAINT quests_group_owner_fk FOREIGN KEY (owner_key, quest_group_id)
    REFERENCES quest_groups (owner_key, id) ON DELETE RESTRICT;

-- The former parent link is historical data. Membership and project
-- assignment can now change independently.
ALTER TABLE quests
  DROP CONSTRAINT quests_parent_same_project_fk,
  DROP CONSTRAINT quests_group_requires_project,
  ADD CONSTRAINT quests_legacy_parent_owner_fk FOREIGN KEY (owner_key, parent_quest_id)
    REFERENCES quests (owner_key, id) ON DELETE RESTRICT,
  ADD CONSTRAINT quests_milestone_requires_project CHECK (
    project_id IS NOT NULL OR milestone_id IS NULL
  );

INSERT INTO quest_groups
  (id, owner_key, request_id, project_id, title, legacy_root_task_id, created_at, updated_at)
SELECT gen_random_uuid(), root.owner_key, gen_random_uuid(), root.project_id, root.title,
  root.id, root.created_at, root.updated_at
FROM quests root
WHERE root.parent_quest_id IS NULL AND EXISTS (
  SELECT 1 FROM quests child
  WHERE child.owner_key = root.owner_key AND child.parent_quest_id = root.id
);

WITH RECURSIVE members(owner_key, task_id, group_id) AS (
  SELECT owner_key, legacy_root_task_id, id FROM quest_groups
  UNION ALL
  SELECT child.owner_key, child.id, members.group_id
  FROM members JOIN quests child
    ON child.owner_key = members.owner_key AND child.parent_quest_id = members.task_id
)
UPDATE quests q SET quest_group_id = members.group_id
FROM members WHERE q.owner_key = members.owner_key AND q.id = members.task_id;

CREATE INDEX quests_group_members_idx ON quests (owner_key, quest_group_id, id)
  WHERE quest_group_id IS NOT NULL;
CREATE INDEX quest_groups_project_idx ON quest_groups (owner_key, project_id, id);
