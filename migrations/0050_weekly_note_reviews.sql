-- A weekly list is one ordered stream. Review notes therefore live in the
-- existing membership table instead of a second list whose positions could
-- drift from tasks and quests.
ALTER TABLE weekly_quest_memberships
  ADD COLUMN IF NOT EXISTS review_item_id UUID,
  ADD COLUMN IF NOT EXISTS review_enrollment_id UUID;

ALTER TABLE weekly_quest_memberships
  DROP CONSTRAINT IF EXISTS weekly_quest_memberships_one_item_ck;

ALTER TABLE weekly_quest_memberships
  ADD CONSTRAINT weekly_quest_memberships_one_item_ck
    CHECK (((quest_id IS NOT NULL)::int +
            (quest_group_id IS NOT NULL)::int +
            (review_item_id IS NOT NULL)::int) = 1),
  ADD CONSTRAINT weekly_quest_memberships_review_item_fk
    FOREIGN KEY (review_item_id) REFERENCES content_items(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS weekly_quest_memberships_review_item_idx
  ON weekly_quest_memberships (owner_key, week_start, review_item_id)
  WHERE review_item_id IS NOT NULL;

-- Canonical note-review state. Ordinary notes have no row and are not
-- suggestions; adding one to a week creates the pending feature explicitly.
CREATE TABLE IF NOT EXISTS note_features (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  content_item_id UUID NOT NULL REFERENCES content_items(id) ON DELETE RESTRICT,
  review_state TEXT NOT NULL DEFAULT 'pending'
    CHECK (review_state IN ('pending', 'completed', 'deferred', 'skipped')),
  pending_token UUID,
  review_due_on DATE,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_key, content_item_id)
);

CREATE INDEX IF NOT EXISTS note_features_pending_idx
  ON note_features (owner_key, review_state, review_due_on, updated_at DESC)
  WHERE review_state = 'pending';

-- Decisions are deliberately not stored on the membership row. A completed
-- review can be requeued and must retain its earlier decisions.
CREATE TABLE IF NOT EXISTS note_review_outcomes (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  review_item_id UUID NOT NULL REFERENCES content_items(id) ON DELETE RESTRICT,
  review_enrollment_id UUID NOT NULL,
  week_start DATE NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  outcome TEXT NOT NULL CHECK (outcome IN ('complete', 'defer', 'skip', 'requeue')),
  reason TEXT,
  request_id UUID NOT NULL UNIQUE,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS note_review_outcomes_item_idx
  ON note_review_outcomes (owner_key, review_item_id, occurred_at DESC, id);

CREATE INDEX IF NOT EXISTS note_review_outcomes_enrollment_idx
  ON note_review_outcomes (owner_key, week_start, position, occurred_at DESC, id);
