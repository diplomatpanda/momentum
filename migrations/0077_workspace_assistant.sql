CREATE TABLE workspace_assistant_turns (
  id uuid PRIMARY KEY,
  request_id uuid NOT NULL UNIQUE,
  path text NOT NULL,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  context jsonb NOT NULL CHECK (jsonb_typeof(context) = 'object'),
  message text NOT NULL,
  history jsonb NOT NULL CHECK (jsonb_typeof(history) = 'array'),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'completed', 'failed')),
  reply text,
  tasks jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(tasks) = 'array'),
  lease_id uuid,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  applied_at timestamptz,
  restore_generation uuid
);

CREATE INDEX workspace_assistant_turns_pending_idx
  ON workspace_assistant_turns (created_at, id)
  WHERE status IN ('queued', 'running');
