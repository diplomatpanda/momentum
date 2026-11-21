CREATE TABLE IF NOT EXISTS agent_grants (
  agent_id UUID NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  capability_id TEXT NOT NULL CHECK (
    capability_id IN (
      'web_research',
      'read_library',
      'write_draft',
      'code_workspace',
      'browser',
      'external_action'
    )
  ),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, capability_id)
);

CREATE INDEX IF NOT EXISTS agent_grants_capability_idx
  ON agent_grants (capability_id, enabled);
