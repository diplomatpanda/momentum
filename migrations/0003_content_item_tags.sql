ALTER TABLE content_items
  ADD COLUMN IF NOT EXISTS tags TEXT[] NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS content_items_tags_gin_idx
  ON content_items USING GIN (tags);
