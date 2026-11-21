ALTER TABLE agent_runs
  ALTER COLUMN quest_id DROP NOT NULL,
  ADD COLUMN run_kind TEXT NOT NULL DEFAULT 'quest'
    CHECK (run_kind IN ('quest', 'library_enrichment')),
  ADD COLUMN content_item_id UUID REFERENCES content_items(id) ON DELETE CASCADE,
  ADD CONSTRAINT agent_runs_kind_target_check CHECK (
    (run_kind = 'quest' AND quest_id IS NOT NULL AND content_item_id IS NULL)
    OR (run_kind = 'library_enrichment' AND quest_id IS NULL AND content_item_id IS NOT NULL)
  );

DROP INDEX IF EXISTS agent_runs_open_quest_idx;
CREATE UNIQUE INDEX agent_runs_open_quest_idx ON agent_runs (quest_id)
  WHERE quest_id IS NOT NULL AND (
    status IN ('queued', 'running', 'awaiting_approval')
    OR (status = 'completed' AND review_state = 'pending')
  );
CREATE UNIQUE INDEX agent_runs_open_library_item_idx ON agent_runs (content_item_id)
  WHERE run_kind = 'library_enrichment' AND content_item_id IS NOT NULL AND (
    status IN ('queued', 'running', 'awaiting_approval')
    OR (status = 'completed' AND review_state = 'pending')
  );

CREATE TABLE library_suggestions (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  content_item_id UUID NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  run_id UUID NOT NULL UNIQUE REFERENCES agent_runs(id) ON DELETE CASCADE,
  item_version INTEGER NOT NULL CHECK (item_version > 0),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'dismissed', 'applied', 'failed')),
  body TEXT,
  suggestion_json JSONB CHECK (suggestion_json IS NULL OR jsonb_typeof(suggestion_json) = 'object'),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  project_candidates JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(project_candidates) = 'array'),
  model TEXT,
  generated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX library_suggestions_item_idx
  ON library_suggestions (content_item_id, created_at DESC);
CREATE UNIQUE INDEX library_suggestions_pending_item_idx
  ON library_suggestions (content_item_id)
  WHERE status = 'pending';
