-- Review-only assistant history.  It binds a durable run to exactly one
-- review item without making review records valid generic Guide sources.
CREATE TABLE movement_review_assistant_turns (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  review_item_id UUID NOT NULL,
  assistant_request_id UUID NOT NULL,
  run_id UUID NOT NULL,
  request_id UUID NOT NULL UNIQUE,
  item_version INTEGER NOT NULL CHECK (item_version > 0),
  item_checksum TEXT NOT NULL CHECK (item_checksum ~ '^[a-f0-9]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT movement_review_turn_item_fk
    FOREIGN KEY (review_item_id) REFERENCES movement_review_items(id)
    ON DELETE CASCADE,
  CONSTRAINT movement_review_turn_request_fk
    FOREIGN KEY (assistant_request_id) REFERENCES assistant_requests(id)
    ON DELETE CASCADE,
  CONSTRAINT movement_review_turn_run_fk
    FOREIGN KEY (run_id) REFERENCES agent_runs(id)
    ON DELETE CASCADE,
  CONSTRAINT movement_review_turn_item_run_unique
    UNIQUE (owner_key, review_item_id, run_id)
);

CREATE INDEX movement_review_turn_item_created_idx
  ON movement_review_assistant_turns (owner_key, review_item_id, created_at DESC, id);
CREATE INDEX movement_review_turn_run_idx
  ON movement_review_assistant_turns (owner_key, run_id);
