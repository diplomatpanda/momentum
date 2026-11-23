-- M23-03: owner-scoped manual review collections.
-- Members retain canonical Library IDs and decisions; no content is copied.
ALTER TABLE content_items
  ADD CONSTRAINT content_items_owner_id_unique UNIQUE (owner_key, id);

CREATE TABLE review_collections (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  request_id UUID NOT NULL UNIQUE,
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 200),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE review_collections
  ADD CONSTRAINT review_collections_owner_id_unique UNIQUE (owner_key, id);

CREATE TABLE review_collection_members (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  collection_id UUID NOT NULL,
  item_id UUID NOT NULL,
  position INTEGER NOT NULL CHECK (position > 0),
  item_version INTEGER NOT NULL CHECK (item_version > 0),
  item_status TEXT NOT NULL CHECK (item_status IN ('active', 'archived')),
  member_status TEXT NOT NULL DEFAULT 'active' CHECK (member_status IN ('active', 'removed')),
  decision TEXT NOT NULL DEFAULT 'pending' CHECK (decision IN ('pending', 'accepted', 'deferred', 'dismissed')),
  decision_at TIMESTAMPTZ,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_key, collection_id, item_id),
  CONSTRAINT review_collection_members_collection_fk
    FOREIGN KEY (owner_key, collection_id)
    REFERENCES review_collections (owner_key, id) ON DELETE CASCADE,
  CONSTRAINT review_collection_members_item_fk
    FOREIGN KEY (owner_key, item_id)
    REFERENCES content_items (owner_key, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX review_collection_members_active_position_idx
  ON review_collection_members (owner_key, collection_id, position)
  WHERE member_status = 'active';
CREATE INDEX review_collection_members_item_idx
  ON review_collection_members (owner_key, item_id, collection_id);

CREATE TABLE review_collection_action_receipts (
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  request_id UUID NOT NULL,
  collection_id UUID NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'add', 'remove', 'reorder', 'decision', 'archive', 'restore')),
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  result JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_key, request_id),
  CONSTRAINT review_collection_receipts_result_shape CHECK (
    result = jsonb_build_object(
      'collectionId', collection_id::text,
      'collectionVersion', result->'collectionVersion'
    )
    AND jsonb_typeof(result->'collectionVersion') = 'number'
    AND (result->>'collectionVersion') ~ '^[1-9][0-9]{0,9}$'
  ),
  CONSTRAINT review_collection_receipts_collection_fk
    FOREIGN KEY (owner_key, collection_id)
    REFERENCES review_collections (owner_key, id) ON DELETE RESTRICT
);

CREATE INDEX review_collections_owner_status_idx
  ON review_collections (owner_key, status, updated_at DESC, id);
