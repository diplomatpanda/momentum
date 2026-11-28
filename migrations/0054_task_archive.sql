ALTER TABLE quests ADD COLUMN archived_at TIMESTAMPTZ;

CREATE INDEX quests_owner_archived_at_idx
  ON quests (owner_key, archived_at DESC, id)
  WHERE archived_at IS NOT NULL;
