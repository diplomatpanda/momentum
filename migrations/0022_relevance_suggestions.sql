CREATE TABLE discover_relevance_decisions (
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  signal_id TEXT NOT NULL,
  request_id UUID NOT NULL,
  source_item_id UUID NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  source_item_version INTEGER NOT NULL CHECK (source_item_version > 0),
  decision TEXT NOT NULL CHECK (decision IN ('kept', 'snoozed', 'dismissed')),
  evidence_fingerprint TEXT NOT NULL,
  cooldown_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_key, signal_id),
  UNIQUE (owner_key, request_id),
  CONSTRAINT discover_relevance_cooldown_check CHECK (
    (decision = 'kept' AND cooldown_until IS NULL)
    OR (decision IN ('snoozed', 'dismissed') AND cooldown_until IS NOT NULL)
  )
);

CREATE INDEX discover_relevance_decisions_cooldown_idx
  ON discover_relevance_decisions (owner_key, cooldown_until);
