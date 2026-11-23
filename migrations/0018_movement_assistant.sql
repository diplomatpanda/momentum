CREATE TABLE assistant_requests (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  request_id UUID NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'guide' CHECK (kind = 'guide'),
  question TEXT NOT NULL CHECK (char_length(btrim(question)) BETWEEN 1 AND 2000),
  scope JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(scope) = 'object'),
  fingerprint TEXT NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  destination TEXT NOT NULL DEFAULT 'mock' CHECK (destination = 'mock'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT assistant_requests_owner_id_key UNIQUE (owner_key, id)
);

ALTER TABLE agent_runs
  ADD COLUMN assistant_request_id UUID,
  ADD CONSTRAINT agent_runs_assistant_owner_fk FOREIGN KEY (owner_key, assistant_request_id)
    REFERENCES assistant_requests(owner_key, id) ON DELETE CASCADE;

ALTER TABLE agent_runs DROP CONSTRAINT IF EXISTS agent_runs_kind_target_check;
ALTER TABLE agent_runs DROP CONSTRAINT IF EXISTS agent_runs_run_kind_check;
ALTER TABLE agent_runs ADD CONSTRAINT agent_runs_run_kind_check CHECK (
  run_kind IN ('quest', 'library_enrichment', 'assistant_guide')
);
ALTER TABLE agent_runs ADD CONSTRAINT agent_runs_kind_target_check CHECK (
  (run_kind = 'quest' AND quest_id IS NOT NULL AND content_item_id IS NULL AND assistant_request_id IS NULL)
  OR (run_kind = 'library_enrichment' AND quest_id IS NULL AND content_item_id IS NOT NULL AND assistant_request_id IS NULL)
  OR (run_kind = 'assistant_guide' AND quest_id IS NULL AND content_item_id IS NULL AND assistant_request_id IS NOT NULL)
);

CREATE INDEX assistant_requests_created_idx ON assistant_requests (created_at DESC, id);
CREATE INDEX agent_runs_assistant_idx ON agent_runs (assistant_request_id, created_at DESC, id);
CREATE UNIQUE INDEX agent_runs_open_assistant_idx ON agent_runs (assistant_request_id)
  WHERE run_kind = 'assistant_guide' AND assistant_request_id IS NOT NULL AND (
    status IN ('queued', 'running', 'awaiting_approval')
    OR (status = 'completed' AND review_state = 'pending')
    OR cleanup_pending
  );

INSERT INTO agents (id, template_id, name, role, purpose, instructions, specialties, enabled)
VALUES (
  'b2d3b6a5-9e68-4f49-8c1d-5c2f3e0d7a06',
  'movement',
  'Movement',
  'Workspace guide',
  'Answers questions from selected Momentum records.',
  'Use only the supplied project checkpoints and Library facts. Cite each useful claim and say when evidence is missing.',
  ARRAY['Workspace guidance', 'Source grounding'],
  TRUE
)
ON CONFLICT (template_id) DO UPDATE SET
  name = EXCLUDED.name,
  role = EXCLUDED.role,
  purpose = EXCLUDED.purpose,
  instructions = EXCLUDED.instructions,
  specialties = EXCLUDED.specialties,
  enabled = TRUE,
  updated_at = now();

INSERT INTO agent_grants (agent_id, capability_id, enabled)
SELECT id, capability_id, TRUE
FROM agents CROSS JOIN (VALUES ('read_library'), ('write_draft')) AS grant_set(capability_id)
WHERE template_id = 'movement'
ON CONFLICT (agent_id, capability_id) DO UPDATE SET enabled = TRUE, updated_at = now();
