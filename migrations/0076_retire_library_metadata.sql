-- Retire Library metadata and the only supported generated collection rules.
-- Keep the Library rows and their links even if their collection is retired.
CREATE TEMP TABLE retired_generated_collections ON COMMIT DROP AS
SELECT c.owner_key, c.id
FROM review_collections c
WHERE c.generated_definition IS NOT NULL
   OR EXISTS (
        SELECT 1 FROM review_collection_action_receipts r
        WHERE r.owner_key = c.owner_key AND r.collection_id = c.id
          AND r.action = 'generated_refresh')
   OR EXISTS (
        SELECT 1 FROM review_collection_refresh_proofs p
        WHERE p.owner_key = c.owner_key AND p.collection_id = c.id)
   OR EXISTS (
        SELECT 1 FROM review_collection_members m
        WHERE m.owner_key = c.owner_key AND m.collection_id = c.id
          AND m.origin = 'generated');

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM review_collections c
    JOIN retired_generated_collections retired USING (owner_key, id)
    WHERE c.request_id = 'a5d4c5cf-c90e-4025-9d1a-ad4194f1aef7'
  ) THEN
    RAISE EXCEPTION 'Movement Review was unexpectedly marked as generated';
  END IF;
END;
$$;

CREATE TEMP TABLE retired_collection_members ON COMMIT DROP AS
SELECT m.owner_key, m.id
FROM review_collection_members m
JOIN retired_generated_collections retired
  ON m.owner_key = retired.owner_key AND m.collection_id = retired.id;

DROP TABLE review_collection_refresh_proofs;
DROP FUNCTION reject_review_collection_refresh_proof_change();

DELETE FROM review_collection_action_receipts r
USING retired_generated_collections retired
WHERE r.owner_key = retired.owner_key AND r.collection_id = retired.id;

DELETE FROM review_collections c
USING retired_generated_collections retired
WHERE c.owner_key = retired.owner_key AND c.id = retired.id;

ALTER TABLE review_collection_action_receipts
  DROP CONSTRAINT review_collection_action_receipts_action_check,
  DROP CONSTRAINT review_collection_receipts_proof_identity_unique,
  ADD CONSTRAINT review_collection_action_receipts_action_check
    CHECK (action IN ('create','add','remove','reorder','decision','archive','restore'));

ALTER TABLE review_collections
  DROP CONSTRAINT review_collections_generated_definition_ck,
  DROP COLUMN generated_definition,
  DROP COLUMN generated_filter_fingerprint,
  DROP COLUMN generated_source_evidence,
  DROP COLUMN generated_source_evidence_checksum,
  DROP COLUMN generated_preview_fingerprint,
  DROP COLUMN generated_refreshed_at;

-- Keep search indexed after removing the comment column from the old index.
DROP INDEX content_items_search_trgm_idx;
ALTER TABLE content_items
  DROP COLUMN user_comment,
  DROP COLUMN original_user_comment,
  DROP COLUMN review_stage,
  DROP COLUMN review_priority;
CREATE INDEX content_items_search_trgm_idx ON content_items USING GIN
  (title gin_trgm_ops, body gin_trgm_ops, original_url gin_trgm_ops,
   momentum_library_search_tags(tags) gin_trgm_ops);

-- These structured snapshots contain Library rows or import field mappings.
CREATE FUNCTION pg_temp.strip_retired_library_metadata(value jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE
RETURN CASE WHEN jsonb_typeof(value) = 'object'
  THEN value - ARRAY[
    'context','userComment','originalUserComment','reviewStage','reviewPriority',
    'user_comment','original_user_comment','review_stage','review_priority'
  ]
  ELSE value END;

UPDATE hq_migration_entries
SET mapping = pg_temp.strip_retired_library_metadata(mapping),
    before_snapshot = pg_temp.strip_retired_library_metadata(before_snapshot),
    after_snapshot = pg_temp.strip_retired_library_metadata(after_snapshot)
WHERE entry_kind IN ('note', 'link', 'review')
  AND ROW(mapping, before_snapshot, after_snapshot) IS DISTINCT FROM ROW(
    pg_temp.strip_retired_library_metadata(mapping),
    pg_temp.strip_retired_library_metadata(before_snapshot),
    pg_temp.strip_retired_library_metadata(after_snapshot)
  );

UPDATE agent_runs
SET scope = jsonb_set(scope, '{questNotes}', 'null'::jsonb, false)
WHERE run_kind = 'library_enrichment'
  AND scope->'questNotes' IS DISTINCT FROM 'null'::jsonb
  AND scope ? 'questNotes';

-- Resumable snapshots contain the old projections. Bump the read epoch
-- without changing restore generation, so supported pending writes can retry.
DELETE FROM offline_sync_bootstraps WHERE owner_key = 'local';
DELETE FROM offline_sync_changes changes
USING retired_generated_collections retired
WHERE changes.owner_key = retired.owner_key AND changes.kind = 'review_collection'
  AND changes.entity_id = retired.id::text;
DELETE FROM offline_sync_changes changes
USING retired_collection_members retired
WHERE changes.owner_key = retired.owner_key AND changes.kind = 'review_collection_member'
  AND changes.entity_id = retired.id::text;
UPDATE offline_sync_state SET epoch = gen_random_uuid() WHERE id = TRUE;

DROP FUNCTION pg_temp.strip_retired_library_metadata(jsonb);
