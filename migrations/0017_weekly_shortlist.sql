CREATE TABLE IF NOT EXISTS weekly_weeks (
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  week_start DATE NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  CHECK (EXTRACT(ISODOW FROM week_start) = 1),
  PRIMARY KEY (owner_key, week_start)
);

CREATE TABLE IF NOT EXISTS weekly_quest_memberships (
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  week_start DATE NOT NULL,
  quest_id UUID NOT NULL REFERENCES quests(id) ON DELETE RESTRICT,
  position INTEGER NOT NULL CHECK (position >= 0),
  PRIMARY KEY (owner_key, week_start, quest_id),
  UNIQUE (owner_key, week_start, position),
  FOREIGN KEY (owner_key, week_start)
    REFERENCES weekly_weeks(owner_key, week_start) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS weekly_quest_memberships_quest_idx
  ON weekly_quest_memberships (quest_id, week_start);
