CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE FUNCTION momentum_library_search_text(
  item_title TEXT, item_body TEXT, item_comment TEXT, item_url TEXT, item_tags TEXT[]
) RETURNS TEXT
LANGUAGE SQL IMMUTABLE PARALLEL SAFE
RETURN item_title || chr(31) || item_body || chr(31) ||
  coalesce(item_comment, '') || chr(31) || coalesce(item_url, '') ||
  chr(31) || coalesce(array_to_string(item_tags, chr(31)), '');

CREATE INDEX content_items_search_trgm_idx ON content_items USING GIN
  (momentum_library_search_text(title, body, user_comment, original_url, tags) gin_trgm_ops);
