-- Custom Crew profiles share the existing agent table and stable IDs.
-- Asset records are owner-local;
-- runtime resolution is performed server-side by lib/db/crew-assets.ts.
ALTER TABLE agents ADD COLUMN IF NOT EXISTS profile_kind TEXT NOT NULL DEFAULT 'built_in'
  CHECK (profile_kind IN ('built_in', 'custom'));
ALTER TABLE agents ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS crew_assets (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local',
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  kind TEXT NOT NULL CHECK (kind IN ('instruction','rule','skill','command','tool','mcp','plugin','agent')),
  body TEXT CHECK (body IS NULL OR char_length(body) <= 20000),
  runtime_key TEXT CHECK (runtime_key IS NULL OR runtime_key ~ '^[a-z][a-z0-9_.-]{0,95}$'),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_key, name, kind)
);

CREATE TABLE IF NOT EXISTS crew_agent_assets (
  agent_id UUID NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  asset_id UUID NOT NULL REFERENCES crew_assets(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL DEFAULT 0,
  asset_version INTEGER NOT NULL,
  asset_name TEXT NOT NULL,
  asset_kind TEXT NOT NULL,
  asset_body TEXT,
  asset_runtime_key TEXT,
  PRIMARY KEY (agent_id, asset_id)
);
CREATE INDEX IF NOT EXISTS crew_agent_assets_order_idx ON crew_agent_assets (agent_id, ordinal, asset_id);

INSERT INTO crew_assets (id, owner_key, name, kind, body, runtime_key)
VALUES (gen_random_uuid(), 'local', 'Search selected Library sources', 'tool',
  NULL,
  'search_selected_library')
ON CONFLICT (owner_key, name, kind) DO NOTHING;
