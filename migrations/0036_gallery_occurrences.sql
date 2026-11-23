-- M24 imported gallery occurrence records. Empty until an approved import.
ALTER TABLE content_item_attachments
  ADD CONSTRAINT content_item_attachments_owner_item_id_unique
  UNIQUE (owner_key, content_item_id, id);

CREATE TABLE content_item_gallery_occurrences (
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  occurrence_key TEXT NOT NULL CHECK (char_length(occurrence_key) BETWEEN 1 AND 256),
  content_item_id UUID NOT NULL,
  source_version INTEGER NOT NULL CHECK (source_version >= 1),
  source_checksum_sha256 TEXT NOT NULL CHECK (source_checksum_sha256 ~ '^[0-9a-f]{64}$'),
  occurrence_locator TEXT NOT NULL CHECK (char_length(occurrence_locator) BETWEEN 1 AND 2048),
  source_position INTEGER NOT NULL CHECK (source_position >= 0),
  raw_reference TEXT NOT NULL CHECK (char_length(raw_reference) BETWEEN 1 AND 4096),
  raw_target TEXT,
  raw_fragment TEXT,
  raw_pipe TEXT,
  caption TEXT,
  alt_text TEXT,
  confirmed_width INTEGER CHECK (confirmed_width IS NULL OR confirmed_width > 0),
  status TEXT NOT NULL CHECK (status IN ('resolved', 'unresolved', 'ambiguous')),
  attachment_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_key, occurrence_key),
  CONSTRAINT gallery_occurrences_item_position_unique UNIQUE (owner_key, content_item_id, source_position),
  CONSTRAINT gallery_occurrences_item_attachment_unique UNIQUE (owner_key, content_item_id, attachment_id),
  CHECK ((status = 'resolved' AND attachment_id IS NOT NULL) OR
         (status <> 'resolved' AND attachment_id IS NULL)),
  CONSTRAINT gallery_occurrences_note_fk
    FOREIGN KEY (owner_key, content_item_id)
    REFERENCES content_items (owner_key, id)
    ON DELETE CASCADE,
  CONSTRAINT gallery_occurrences_attachment_fk
    FOREIGN KEY (owner_key, content_item_id, attachment_id)
    REFERENCES content_item_attachments (owner_key, content_item_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX gallery_occurrences_item_position_idx
  ON content_item_gallery_occurrences (owner_key, content_item_id, source_position);

CREATE INDEX gallery_occurrences_attachment_idx
  ON content_item_gallery_occurrences (owner_key, attachment_id);
