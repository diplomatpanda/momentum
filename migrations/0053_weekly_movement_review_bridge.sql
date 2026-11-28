-- Keep the weekly planner discoverable for legacy Movement Review records.
-- This is intentionally a projection only: the Movement row and its history
-- remain authoritative, while note_features supplies the planner surface.
INSERT INTO note_features
  (id, owner_key, content_item_id, review_state, pending_token)
SELECT
  gen_random_uuid(),
  r.owner_key,
  r.content_item_id,
  'pending',
  NULL
FROM movement_review_items r
JOIN content_items c
  ON c.owner_key=r.owner_key AND c.id=r.content_item_id
JOIN review_collections rc
  ON rc.owner_key=r.owner_key
 AND rc.request_id='a5d4c5cf-c90e-4025-9d1a-ad4194f1aef7'
 AND rc.status='active'
JOIN review_collection_members m
  ON m.owner_key=r.owner_key AND m.collection_id=rc.id
 AND m.item_id=r.content_item_id
WHERE r.owner_key='local'
  AND r.state='pending'
  AND m.member_status='active'
  AND m.decision='pending'
  AND c.status='active'
ON CONFLICT (owner_key, content_item_id) DO NOTHING;

CREATE INDEX IF NOT EXISTS movement_review_items_canonical_source_idx
  ON movement_review_items (owner_key, canonical_source_item_id, created_at DESC);
