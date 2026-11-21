CREATE TABLE library_item_previews (
  item_id UUID PRIMARY KEY REFERENCES content_items(id) ON DELETE CASCADE,
  request_id UUID NOT NULL,
  source_url TEXT NOT NULL,
  final_url TEXT,
  title TEXT,
  excerpt TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'ready', 'failed')),
  content_sha256 TEXT,
  fetched_at TIMESTAMPTZ,
  error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX library_item_previews_status_idx
  ON library_item_previews (status, updated_at DESC);

CREATE TABLE library_discover_decisions (
  item_id UUID PRIMARY KEY REFERENCES content_items(id) ON DELETE CASCADE,
  decision TEXT NOT NULL CHECK (decision IN ('kept', 'skipped')),
  skipped_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT library_discover_skip_check CHECK (
    (decision = 'skipped' AND skipped_until IS NOT NULL)
    OR (decision = 'kept' AND skipped_until IS NULL)
  )
);

CREATE INDEX library_discover_decisions_skip_idx
  ON library_discover_decisions (decision, skipped_until);
