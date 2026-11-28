-- Durable receipt for the one-time automatic carry from the immediately
-- preceding civil week. The receipt keeps rollover idempotent and auditable.
CREATE TABLE IF NOT EXISTS weekly_rollover_receipts (
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  week_start DATE NOT NULL CHECK (EXTRACT(ISODOW FROM week_start) = 1),
  previous_week_start DATE NOT NULL CHECK (EXTRACT(ISODOW FROM previous_week_start) = 1),
  processed_cutoff TIMESTAMPTZ NOT NULL,
  carried_count INTEGER NOT NULL DEFAULT 0 CHECK (carried_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_key, week_start)
);

CREATE INDEX IF NOT EXISTS weekly_rollover_receipts_processed_idx
  ON weekly_rollover_receipts (owner_key, processed_cutoff DESC);
