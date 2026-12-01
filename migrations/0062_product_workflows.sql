-- Durable local product workflows (57a-57j). Payloads are user-reviewed state,
-- never instructions for an agent. Each mutation is idempotent by request_id.
CREATE TABLE IF NOT EXISTS product_workflows (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  workflow_kind TEXT NOT NULL CHECK (workflow_kind IN (
    'weekly-closeout', 'work-session', 'handoff', 'source-impact',
    'getting-started', 'outcomes', 'review-digest', 'presentation'
  )),
  request_id UUID NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'draft',
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS product_workflows_kind_updated_idx
  ON product_workflows (owner_key, workflow_kind, updated_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS product_activity_events (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  event_kind TEXT NOT NULL,
  subject_type TEXT NOT NULL,
  subject_id UUID,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS product_activity_events_occurred_idx
  ON product_activity_events (owner_key, occurred_at DESC, id DESC);

-- Only verified receipts are displayed by Recovery Center. A receipt is not
-- created by a backup job implicitly; an operator must provide the evidence.
CREATE TABLE IF NOT EXISTS verified_backup_receipts (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  request_id UUID NOT NULL UNIQUE,
  backup_label TEXT NOT NULL,
  checksum_sha256 TEXT NOT NULL CHECK (checksum_sha256 ~ '^[0-9a-fA-F]{64}$'),
  captured_at TIMESTAMPTZ NOT NULL,
  restored_at TIMESTAMPTZ,
  included JSONB NOT NULL DEFAULT '{}'::jsonb,
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  verifier TEXT,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (verified = FALSE OR (verifier IS NOT NULL AND verified_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS verified_backup_receipts_verified_idx
  ON verified_backup_receipts (owner_key, verified, captured_at DESC);
