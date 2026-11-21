CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE FUNCTION momentum_library_search_tags(item_tags TEXT[]) RETURNS TEXT
LANGUAGE SQL IMMUTABLE PARALLEL SAFE
RETURN coalesce(array_to_string(item_tags, chr(31)), '');

CREATE INDEX content_items_search_trgm_idx ON content_items USING GIN
  (title gin_trgm_ops, body gin_trgm_ops, user_comment gin_trgm_ops,
   original_url gin_trgm_ops, momentum_library_search_tags(tags) gin_trgm_ops);
