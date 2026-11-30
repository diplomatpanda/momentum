-- Browser uploads are resumable, idempotent and short-lived. The web
-- process may write this database row, but asset bytes are handed to the
-- managed writer; it never writes MOMENTUM_ASSET_ROOT directly.
CREATE TABLE attachment_upload_sessions (
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  id UUID PRIMARY KEY,
  request_id UUID NOT NULL,
  content_item_id UUID NOT NULL,
  source_key TEXT NOT NULL CHECK (char_length(source_key) BETWEEN 1 AND 200 AND source_key !~ '[/\\\\]'),
  original_reference TEXT NOT NULL CHECK (
    char_length(original_reference) BETWEEN 1 AND 2048 AND
    position(chr(92) in original_reference) = 0 AND
    original_reference !~ '(^/|^[A-Za-z][A-Za-z0-9+.-]*:|(^|/)[.][.](/|$))'
  ),
  source_media_type TEXT,
  detected_media_type TEXT NOT NULL,
  checksum_sha256 TEXT NOT NULL CHECK (checksum_sha256 ~ '^[0-9a-f]{64}$'),
  byte_size BIGINT NOT NULL CHECK (byte_size >= 0 AND byte_size <= 134217728),
  position INTEGER NOT NULL CHECK (position >= 0),
  caption TEXT,
  received_bytes BIGINT NOT NULL DEFAULT 0 CHECK (received_bytes >= 0 AND received_bytes <= byte_size),
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'publishing', 'published', 'failed')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT attachment_upload_sessions_item_fk
    FOREIGN KEY (owner_key, content_item_id)
    REFERENCES content_items (owner_key, id) ON DELETE CASCADE,
  CONSTRAINT attachment_upload_sessions_request_unique UNIQUE (owner_key, request_id),
  CONSTRAINT attachment_upload_sessions_item_source_unique UNIQUE (owner_key, content_item_id, source_key)
);

CREATE INDEX attachment_upload_sessions_expiry_idx
  ON attachment_upload_sessions (state, expires_at);
