-- Unified Library Notes keep the legacy kind values for URL/history
-- compatibility. Subtypes are intentionally tag-backed so an importer can
-- round-trip them without adding a second taxonomy column.
CREATE OR REPLACE FUNCTION momentum_library_note_subtype(
  item_kind TEXT,
  item_tags TEXT[]
) RETURNS TEXT
LANGUAGE SQL IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN item_kind = 'Link' THEN 'link'
    WHEN EXISTS (
      SELECT 1 FROM unnest(COALESCE(item_tags, ARRAY[]::TEXT[])) AS tag
      WHERE lower(tag) IN ('subtype:resource', 'type:resource', 'resource')
    ) THEN 'resource'
    WHEN EXISTS (
      SELECT 1 FROM unnest(COALESCE(item_tags, ARRAY[]::TEXT[])) AS tag
      WHERE lower(tag) IN ('subtype:gallery', 'type:gallery', 'gallery')
    ) THEN 'gallery'
    WHEN EXISTS (
      SELECT 1 FROM unnest(COALESCE(item_tags, ARRAY[]::TEXT[])) AS tag
      WHERE lower(tag) IN ('subtype:tool', 'type:tool', 'tool')
    ) THEN 'tool'
    WHEN EXISTS (
      SELECT 1 FROM unnest(COALESCE(item_tags, ARRAY[]::TEXT[])) AS tag
      WHERE lower(tag) IN ('subtype:link', 'type:link', 'link')
    ) THEN 'link'
    ELSE 'note'
  END;
$$;

-- A legacy Movement Review row may be the only durable copy of a real
-- resource Note. It remains protected from status/archive and agent-run
-- mutations, but it may participate in ordinary workspace links, note
-- relations, and gallery attachments. The trigger function is replaced
-- additively so the historical trigger names and protections remain intact.
CREATE OR REPLACE FUNCTION reject_review_content_reference()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  key TEXT;
  candidate TEXT;
BEGIN
  FOREACH key IN ARRAY ARRAY[
    'item_id','source_item_id','target_item_id','library_item_id',
    'source_content_item_id','content_item_id'
  ] LOOP
    candidate := to_jsonb(NEW)->>key;
    IF candidate IS NOT NULL
      AND candidate ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      AND EXISTS (
        SELECT 1 FROM content_items
        WHERE id=candidate::uuid AND kind='Review'
      )
      AND TG_TABLE_NAME NOT IN (
        'project_library_items',
        'quest_library_items',
        'note_relations',
        'content_item_attachments',
        'content_item_gallery_occurrences'
      )
    THEN
      RAISE EXCEPTION 'Review items may only be referenced by approved canonical-note tables';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION guard_movement_review_membership()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  review_item BOOLEAN;
  review_inbox BOOLEAN;
  canonical_inbox_item BOOLEAN;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM content_items
    WHERE id = NEW.item_id AND kind = 'Review'
  ) INTO review_item;
  SELECT EXISTS (
    SELECT 1 FROM review_collections
    WHERE id = NEW.collection_id
      AND request_id = 'a5d4c5cf-c90e-4025-9d1a-ad4194f1aef7'
  ) INTO review_inbox;
  SELECT EXISTS (
    SELECT 1 FROM movement_review_items
    WHERE owner_key = NEW.owner_key AND content_item_id = NEW.item_id
  ) INTO canonical_inbox_item;
  -- Review wrappers remain exclusive to the inbox. A Note/Link may use the
  -- inbox only after its Movement row exists, which is how same-ID enrollment
  -- is distinguished from an accidental collection link.
  IF (review_item AND NOT review_inbox)
     OR (NOT review_item AND review_inbox AND NOT canonical_inbox_item) THEN
    RAISE EXCEPTION 'Movement Review accepts only enrolled canonical items';
  END IF;
  IF TG_OP = 'UPDATE' AND (review_inbox OR review_item)
    AND (NEW.member_status IS DISTINCT FROM OLD.member_status
      OR NEW.decision IS DISTINCT FROM OLD.decision
      OR NEW.item_status IS DISTINCT FROM OLD.item_status)
    AND current_setting('momentum.review_write', true) IS DISTINCT FROM 'on'
  THEN
    RAISE EXCEPTION 'Review decisions require Movement Review';
  END IF;
  RETURN NEW;
END;
$$;
