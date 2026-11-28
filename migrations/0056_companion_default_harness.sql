ALTER TABLE agents
  ADD COLUMN default_harness_id TEXT NOT NULL DEFAULT 'opencode-go'
  CHECK (default_harness_id ~ '^[a-z][a-z0-9-]{0,31}$');
