CREATE TABLE content_item_attachments (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  content_item_id UUID NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  source_key TEXT NOT NULL CHECK (char_length(source_key) BETWEEN 1 AND 200),
  original_reference TEXT NOT NULL CHECK (char_length(original_reference) BETWEEN 1 AND 2048),
  source_media_type TEXT,
  detected_media_type TEXT NOT NULL,
  checksum_sha256 TEXT NOT NULL CHECK (checksum_sha256 ~ '^[0-9a-f]{64}$'),
  byte_size BIGINT NOT NULL CHECK (byte_size >= 0),
  position INTEGER NOT NULL CHECK (position >= 0),
  caption TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_key, content_item_id, source_key),
  UNIQUE (owner_key, content_item_id, position)
);

CREATE INDEX content_item_attachments_item_position_idx
  ON content_item_attachments (owner_key, content_item_id, position);

CREATE INDEX content_item_attachments_checksum_idx
  ON content_item_attachments (owner_key, checksum_sha256);
