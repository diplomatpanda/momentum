CREATE TABLE agent_runs (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  quest_id UUID NOT NULL REFERENCES quests(id) ON DELETE CASCADE,
  agent_id UUID NOT NULL REFERENCES agents(id),
  request_id UUID NOT NULL UNIQUE,
  previous_run_id UUID REFERENCES agent_runs(id) ON DELETE SET NULL,
  scenario TEXT NOT NULL CHECK (scenario IN ('draft', 'approval')),
  status TEXT NOT NULL CHECK (
    status IN ('queued', 'running', 'awaiting_approval', 'completed', 'failed', 'cancelled')
  ),
  review_state TEXT CHECK (
    review_state IS NULL OR review_state IN ('pending', 'accepted', 'changes_requested', 'discarded')
  ),
  scope JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(scope) = 'object'),
  next_step INTEGER NOT NULL DEFAULT 0 CHECK (next_step >= 0),
  next_step_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((status = 'completed') = (review_state IS NOT NULL))
);
CREATE INDEX agent_runs_due_idx ON agent_runs (status, next_step_at, created_at, id);
CREATE INDEX agent_runs_quest_idx ON agent_runs (quest_id, created_at DESC, id);
CREATE INDEX agent_runs_agent_idx ON agent_runs (agent_id, created_at DESC, id);
CREATE UNIQUE INDEX agent_runs_running_idx ON agent_runs (owner_key) WHERE status = 'running';
CREATE UNIQUE INDEX agent_runs_open_quest_idx ON agent_runs (quest_id)
  WHERE status IN ('queued', 'running', 'awaiting_approval')
     OR (status = 'completed' AND review_state = 'pending');

CREATE TABLE run_events (
  id UUID PRIMARY KEY,
  run_id UUID NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL CHECK (sequence > 0),
  type TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  request_id UUID UNIQUE,
  UNIQUE (run_id, sequence)
);
CREATE INDEX run_events_run_created_idx ON run_events (run_id, sequence);

CREATE TABLE run_artifacts (
  id UUID PRIMARY KEY,
  run_id UUID NOT NULL UNIQUE REFERENCES agent_runs(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  checksum TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE run_approvals (
  id UUID PRIMARY KEY,
  run_id UUID NOT NULL UNIQUE REFERENCES agent_runs(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'denied', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at TIMESTAMPTZ
);

CREATE TABLE worker_heartbeat (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  worker_id TEXT NOT NULL DEFAULT 'simulation-worker',
  status TEXT NOT NULL DEFAULT 'idle'
);
