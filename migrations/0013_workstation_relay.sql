CREATE TABLE workstation_runners (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  runner_id TEXT NOT NULL UNIQUE CHECK (runner_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 160),
  protocol_version TEXT NOT NULL,
  adapters JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(adapters) = 'array'),
  status TEXT NOT NULL DEFAULT 'offline' CHECK (status IN ('online', 'offline')),
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE workstation_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL UNIQUE,
  run_id UUID NOT NULL UNIQUE REFERENCES agent_runs(id) ON DELETE CASCADE,
  execution_key UUID NOT NULL,
  runner_id TEXT NOT NULL REFERENCES workstation_runners(runner_id),
  adapter_id TEXT NOT NULL CHECK (adapter_id ~ '^[a-z][a-z0-9-]{0,63}$'),
  model TEXT NOT NULL,
  runtime_version TEXT NOT NULL,
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'leased', 'running', 'cancel_requested', 'completed', 'failed', 'cancelled', 'blocked')),
  lease_token TEXT,
  lease_expires_at TIMESTAMPTZ,
  native_session_id TEXT,
  result JSONB,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((state IN ('leased', 'running', 'cancel_requested') AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL) OR state NOT IN ('leased', 'running', 'cancel_requested'))
);

CREATE INDEX workstation_requests_queue_idx ON workstation_requests (state, created_at);

CREATE TABLE workstation_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL REFERENCES workstation_requests(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL CHECK (sequence >= 0),
  event_type TEXT NOT NULL CHECK (event_type IN ('started', 'step', 'approval_required', 'finished', 'failed', 'cancelled')),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object'),
  native_session_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (request_id, sequence)
);
