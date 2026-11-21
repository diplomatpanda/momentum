CREATE TABLE agents (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  template_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  purpose TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO agents (id, template_id, name, role, purpose, enabled)
VALUES
  ('b2d3b6a5-9e68-4f49-8c1d-5c2f3e0d7a01', 'scout', 'Scout', 'Research companion', 'Finds and compares useful sources.', TRUE),
  ('b2d3b6a5-9e68-4f49-8c1d-5c2f3e0d7a02', 'patch', 'Patch', 'Build companion', 'Turns clear ideas into working drafts.', TRUE),
  ('b2d3b6a5-9e68-4f49-8c1d-5c2f3e0d7a03', 'muse', 'Muse', 'Writing companion', 'Helps shape a thoughtful first draft.', TRUE),
  ('b2d3b6a5-9e68-4f49-8c1d-5c2f3e0d7a04', 'sage', 'Sage', 'Planning companion', 'Helps turn scattered thoughts into a gentle next step.', FALSE),
  ('b2d3b6a5-9e68-4f49-8c1d-5c2f3e0d7a05', 'pip', 'Pip', 'Triage companion', 'Keeps small tasks moving without adding noise.', FALSE)
ON CONFLICT (template_id) DO NOTHING;
