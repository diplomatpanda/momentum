CREATE TABLE discover_relevance_decisions (
  signal_id TEXT PRIMARY KEY,
  decision TEXT NOT NULL CHECK (decision IN ('kept', 'snoozed', 'dismissed')),
  cooldown_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT discover_relevance_cooldown_check CHECK (
    (decision = 'kept' AND cooldown_until IS NULL)
    OR (decision IN ('snoozed', 'dismissed') AND cooldown_until IS NOT NULL)
  )
);

CREATE INDEX discover_relevance_decisions_cooldown_idx
  ON discover_relevance_decisions (cooldown_until);
