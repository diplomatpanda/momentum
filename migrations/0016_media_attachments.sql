CREATE TABLE content_asset_blobs (
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  checksum_sha256 TEXT NOT NULL CHECK (checksum_sha256 ~ '^[0-9a-f]{64}$'),
  byte_size BIGINT NOT NULL CHECK (byte_size >= 0 AND byte_size <= 536870912),
  state TEXT NOT NULL CHECK (state IN ('staged', 'published')),
  staging_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_key, checksum_sha256),
  CHECK ((state = 'staged' AND staging_name IS NOT NULL) OR (state = 'published' AND staging_name IS NULL)),
  CHECK (staging_name IS NULL OR staging_name ~ '^[.]asset-[0-9a-f]{64}-[0-9a-f-]+[.]tmp$')
);

CREATE TABLE content_item_attachments (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  content_item_id UUID NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  source_key TEXT NOT NULL CHECK (char_length(source_key) BETWEEN 1 AND 200 AND source_key !~ '[/\\\\]'),
  original_reference TEXT NOT NULL CHECK (
    char_length(original_reference) BETWEEN 1 AND 2048 AND
    position(chr(92) in original_reference) = 0 AND
    original_reference !~ '(^/|^[A-Za-z][A-Za-z0-9+.-]*:|(^|/)[.][.](/|$))'
  ),
  source_media_type TEXT CHECK (source_media_type IS NULL OR char_length(source_media_type) BETWEEN 1 AND 127),
  detected_media_type TEXT NOT NULL CHECK (char_length(detected_media_type) BETWEEN 1 AND 127),
  checksum_sha256 TEXT NOT NULL CHECK (checksum_sha256 ~ '^[0-9a-f]{64}$'),
  byte_size BIGINT NOT NULL CHECK (byte_size >= 0 AND byte_size <= 536870912),
  position INTEGER NOT NULL CHECK (position >= 0),
  caption TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT content_item_attachments_blob_fk
    FOREIGN KEY (owner_key, checksum_sha256)
    REFERENCES content_asset_blobs (owner_key, checksum_sha256),
  UNIQUE (owner_key, content_item_id, source_key),
  UNIQUE (owner_key, content_item_id, position)
);

CREATE INDEX content_item_attachments_item_position_idx
  ON content_item_attachments (owner_key, content_item_id, position);

CREATE INDEX content_item_attachments_checksum_idx
  ON content_item_attachments (owner_key, checksum_sha256);
