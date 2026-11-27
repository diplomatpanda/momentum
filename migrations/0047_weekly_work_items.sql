-- Weekly membership can point at an individual task (the legacy quests row)
-- or at a quest group. Existing task memberships keep their IDs and order.
ALTER TABLE weekly_quest_memberships
  DROP CONSTRAINT IF EXISTS weekly_quest_memberships_pkey;

ALTER TABLE weekly_quest_memberships
  ALTER COLUMN quest_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS quest_group_id UUID;

ALTER TABLE weekly_quest_memberships
  ADD CONSTRAINT weekly_quest_memberships_pkey
    PRIMARY KEY (owner_key, week_start, position),
  ADD CONSTRAINT weekly_quest_memberships_one_item_ck
    CHECK ((quest_id IS NOT NULL) <> (quest_group_id IS NOT NULL)),
  ADD CONSTRAINT weekly_quest_memberships_group_fk
    FOREIGN KEY (quest_group_id) REFERENCES quest_groups(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS weekly_quest_memberships_task_idx
  ON weekly_quest_memberships (owner_key, week_start, quest_id)
  WHERE quest_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS weekly_quest_memberships_group_idx
  ON weekly_quest_memberships (owner_key, week_start, quest_group_id)
  WHERE quest_group_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS weekly_quest_memberships_group_lookup_idx
  ON weekly_quest_memberships (quest_group_id, week_start)
  WHERE quest_group_id IS NOT NULL;
