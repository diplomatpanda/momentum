ALTER TABLE agents
  ADD COLUMN instructions TEXT NOT NULL DEFAULT '',
  ADD COLUMN specialties TEXT[] NOT NULL DEFAULT '{}';

UPDATE agents SET
  instructions = CASE template_id
    WHEN 'scout' THEN 'Compare the supplied evidence and identify uncertainty and missing sources.'
    WHEN 'patch' THEN 'Explain technical tradeoffs and suggest a practical next step.'
    WHEN 'muse' THEN 'Develop a clear draft grounded in the supplied brief.'
    WHEN 'sage' THEN 'Distill the supplied material into a useful reference.'
    WHEN 'pip' THEN 'Break the work into clear, manageable next steps.'
    ELSE 'Use only the supplied context and flag missing information.'
  END,
  specialties = CASE template_id
    WHEN 'scout' THEN ARRAY['Source comparison', 'Research summaries']
    WHEN 'patch' THEN ARRAY['Technical analysis', 'Planning']
    WHEN 'muse' THEN ARRAY['Drafting', 'Editing']
    WHEN 'sage' THEN ARRAY['Synthesis', 'Knowledge organization']
    WHEN 'pip' THEN ARRAY['Checklists', 'Task breakdown']
    ELSE ARRAY[]::TEXT[]
  END;

ALTER TABLE agent_runs
  ADD COLUMN adapter_id TEXT NOT NULL DEFAULT 'mock'
    CHECK (adapter_id ~ '^[a-z][a-z0-9-]{0,31}$'),
  ADD COLUMN native_session_id TEXT,
  ADD COLUMN model TEXT,
  ADD COLUMN harness_version TEXT,
  ADD COLUMN started_at TIMESTAMPTZ,
  ADD COLUMN finished_at TIMESTAMPTZ,
  ADD COLUMN cancellation_requested_at TIMESTAMPTZ,
  ADD COLUMN cleanup_pending BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN execution_key UUID,
  ADD CONSTRAINT agent_runs_cleanup_session_check CHECK (
    NOT cleanup_pending OR native_session_id IS NOT NULL
  ),
  ADD CONSTRAINT agent_runs_live_checkpoint_check CHECK (
    adapter_id = 'mock' OR (next_step = 0 AND scenario = 'draft')
  ),
  DROP CONSTRAINT agent_runs_status_check,
  ADD CONSTRAINT agent_runs_status_check CHECK (
    status IN ('queued', 'running', 'awaiting_approval', 'completed', 'failed', 'cancelled', 'blocked')
  );

CREATE UNIQUE INDEX agent_runs_native_session_idx
  ON agent_runs (adapter_id, native_session_id) WHERE native_session_id IS NOT NULL;

ALTER TABLE worker_heartbeat
  ADD COLUMN harnesses JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(harnesses) = 'array');
