-- M13-03 portfolio fields, replay receipts, and standalone quest history.
-- Existing standalone quests intentionally receive no synthetic event rows.

ALTER TABLE projects
  ADD COLUMN priority SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN target_start_date DATE,
  ADD COLUMN target_end_date DATE;
ALTER TABLE projects
  ADD CONSTRAINT projects_priority_check CHECK (priority BETWEEN 0 AND 4),
  ADD CONSTRAINT projects_target_window_check CHECK (
    target_start_date IS NULL OR target_end_date IS NULL OR target_start_date <= target_end_date
  );

ALTER TABLE quests
  ADD COLUMN priority SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN target_start_date DATE,
  ADD COLUMN target_end_date DATE;
ALTER TABLE quests
  ADD CONSTRAINT quests_priority_check CHECK (priority BETWEEN 0 AND 4),
  ADD CONSTRAINT quests_target_window_check CHECK (
    target_start_date IS NULL OR target_end_date IS NULL OR target_start_date <= target_end_date
  );

CREATE INDEX projects_portfolio_order_idx
  ON projects (owner_key, priority DESC, target_start_date, updated_at DESC, id);
CREATE INDEX quests_portfolio_order_idx
  ON quests (owner_key, priority DESC, target_start_date, updated_at DESC, id);

-- Composite owner/id keys make every new history and receipt reference
-- owner-scoped instead of treating a UUID as an ownership check.
ALTER TABLE projects
  ADD CONSTRAINT projects_owner_id_key UNIQUE (owner_key, id);
ALTER TABLE quests
  ADD CONSTRAINT quests_owner_id_key UNIQUE (owner_key, id);

CREATE TABLE portfolio_batch_receipts (
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  request_id UUID NOT NULL,
  fingerprint TEXT NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  http_status INTEGER NOT NULL CHECK (http_status IN (200, 409)),
  result_json JSONB NOT NULL CHECK (jsonb_typeof(result_json) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_key, request_id)
);

CREATE TABLE quest_events (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  quest_id UUID NOT NULL,
  sequence INTEGER NOT NULL CHECK (sequence > 0),
  event_type TEXT NOT NULL CHECK (
    event_type IN (
      'quest_created',
      'quest_updated',
      'quest_history_started',
      'quest_project_linked',
      'quest_project_unlinked',
      'portfolio_batch_applied'
    )
  ),
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  request_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_key, quest_id, sequence),
  CONSTRAINT quest_events_owner_quest_fk
    FOREIGN KEY (owner_key, quest_id)
    REFERENCES quests (owner_key, id)
    ON DELETE CASCADE
);
CREATE INDEX quest_events_quest_sequence_idx
  ON quest_events (owner_key, quest_id, sequence);
