-- Stable Momentum run identity. The native instructions and runtime belong to OpenCode.
-- The internal identity has no offline Crew surface and is not a device edit.
SET LOCAL momentum.offline_sync_restore = '1';

INSERT INTO agents (id, template_id, name, role, purpose, enabled, default_harness_id)
VALUES ('c624e67d-92b4-4c11-b0c5-8f4a581847d5', 'opencode-generalist', 'Generalist',
  'OpenCode Go generalist', 'Drafts task results from reviewed evidence.', TRUE, 'opencode-go');

INSERT INTO agent_grants (agent_id, capability_id, enabled)
VALUES
  ('c624e67d-92b4-4c11-b0c5-8f4a581847d5', 'write_draft', TRUE),
  ('c624e67d-92b4-4c11-b0c5-8f4a581847d5', 'read_library', TRUE);
