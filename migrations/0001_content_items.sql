CREATE TABLE content_items (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  request_id UUID NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('Note', 'Link')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  original_url TEXT,
  user_comment TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  captured_at TIMESTAMPTZ NOT NULL,
  archived_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX content_items_status_updated_idx ON content_items (status, updated_at DESC);
