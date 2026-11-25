-- Movement Review: a durable, owner-local inbox for ordered source records.
-- The source copy is immutable and never deleted by these tables.
ALTER TABLE content_items DROP CONSTRAINT IF EXISTS content_items_kind_check;
ALTER TABLE content_items ADD CONSTRAINT content_items_kind_check
  CHECK (kind IN ('Note', 'Link', 'Review'));

CREATE TABLE movement_review_sources (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  source_id TEXT NOT NULL,
  source_checksum TEXT NOT NULL CHECK (source_checksum ~ '^[0-9a-f]{64}$'),
  source_version INTEGER NOT NULL DEFAULT 1 CHECK (source_version > 0),
  source_path TEXT NOT NULL,
  source_name TEXT NOT NULL,
  format_version TEXT NOT NULL DEFAULT 'movement-review-v1',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_key, source_id, source_checksum, source_version)
);
CREATE INDEX movement_review_sources_lookup_idx
  ON movement_review_sources (owner_key, source_id, created_at DESC);

CREATE TABLE movement_review_items (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  content_item_id UUID NOT NULL,
  canonical_source_item_id UUID,
  source_id TEXT NOT NULL,
  source_checksum TEXT NOT NULL CHECK (source_checksum ~ '^[0-9a-f]{64}$'),
  source_version INTEGER NOT NULL CHECK (source_version > 0),
  occurrence_key TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position > 0),
  raw_text TEXT NOT NULL,
  checked BOOLEAN NOT NULL DEFAULT false,
  unresolved_reference BOOLEAN NOT NULL DEFAULT false,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','kept','deferred','deleted')),
  archived_from_state TEXT CHECK (archived_from_state IS NULL OR archived_from_state IN ('pending','kept','deferred')),
  archived_at TIMESTAMPTZ,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (owner_key, content_item_id) REFERENCES content_items(owner_key, id) ON DELETE RESTRICT,
  FOREIGN KEY (owner_key, canonical_source_item_id) REFERENCES content_items(owner_key, id) ON DELETE RESTRICT,
  FOREIGN KEY (owner_key,source_id,source_checksum,source_version)
    REFERENCES movement_review_sources(owner_key,source_id,source_checksum,source_version) ON DELETE RESTRICT,
  CHECK ((state = 'deleted') = (archived_at IS NOT NULL)),
  UNIQUE (owner_key,content_item_id),
  UNIQUE (owner_key, source_id, source_checksum, source_version, occurrence_key)
);
CREATE INDEX movement_review_items_state_position_idx
  ON movement_review_items (owner_key, state, position, created_at, id);
CREATE INDEX movement_review_items_content_idx
  ON movement_review_items (owner_key, content_item_id);

CREATE TABLE movement_review_action_receipts (
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  request_id UUID NOT NULL,
  item_id UUID,
  action TEXT NOT NULL CHECK (action IN ('import','send','keep','defer','delete','restore','convert')),
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  result JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_key, request_id)
);
CREATE INDEX movement_review_receipts_item_idx ON movement_review_action_receipts (owner_key, item_id);

CREATE TABLE movement_review_conversions (
  id UUID PRIMARY KEY,
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  review_item_id UUID NOT NULL REFERENCES movement_review_items(id) ON DELETE RESTRICT,
  target_kind TEXT NOT NULL CHECK (target_kind IN ('note','quest','project')),
  target_id UUID NOT NULL,
  source_content_item_id UUID NOT NULL REFERENCES content_items(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_key, review_item_id, target_kind)
);
CREATE INDEX movement_review_conversions_target_idx
  ON movement_review_conversions (owner_key, target_kind, target_id);

-- Permanent negative evidence prevents a purged source occurrence from being
-- re-created by a later replay of the same immutable source version.
CREATE TABLE movement_review_tombstones (
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  source_id TEXT NOT NULL,
  source_checksum TEXT NOT NULL CHECK (source_checksum ~ '^[0-9a-f]{64}$'),
  source_version INTEGER NOT NULL CHECK (source_version > 0),
  occurrence_key TEXT NOT NULL,
  original_item_id UUID NOT NULL,
  purged_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_key, source_id, source_checksum, source_version, occurrence_key)
);
CREATE INDEX movement_review_tombstones_item_idx
  ON movement_review_tombstones (owner_key, original_item_id);

-- A Review wrapper is an inbox record, not a generic Library source. These
-- guards protect rollback/old-image writes that bypass the current DAL. The
-- Movement collection membership above is the one intentional reference.
CREATE FUNCTION reject_review_content_reference()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  key TEXT;
  candidate TEXT;
BEGIN
  FOREACH key IN ARRAY ARRAY['item_id','source_item_id','target_item_id','library_item_id','source_content_item_id','content_item_id'] LOOP
    candidate := to_jsonb(NEW)->>key;
    IF candidate IS NOT NULL AND candidate ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      AND EXISTS (SELECT 1 FROM content_items WHERE id=candidate::uuid AND kind='Review') THEN
      RAISE EXCEPTION 'Review items may only be referenced by the Movement review collection';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE TRIGGER quests_reject_review_source BEFORE INSERT OR UPDATE ON quests
  FOR EACH ROW EXECUTE FUNCTION reject_review_content_reference();
CREATE TRIGGER project_library_reject_review BEFORE INSERT OR UPDATE ON project_library_items
  FOR EACH ROW EXECUTE FUNCTION reject_review_content_reference();
CREATE TRIGGER quest_library_reject_review BEFORE INSERT OR UPDATE ON quest_library_items
  FOR EACH ROW EXECUTE FUNCTION reject_review_content_reference();
CREATE TRIGGER note_relations_reject_review BEFORE INSERT OR UPDATE ON note_relations
  FOR EACH ROW EXECUTE FUNCTION reject_review_content_reference();
CREATE TRIGGER person_aliases_reject_review BEFORE INSERT OR UPDATE ON person_aliases
  FOR EACH ROW EXECUTE FUNCTION reject_review_content_reference();
CREATE TRIGGER person_field_sources_reject_review BEFORE INSERT OR UPDATE ON person_field_sources
  FOR EACH ROW EXECUTE FUNCTION reject_review_content_reference();
CREATE TRIGGER person_interactions_reject_review BEFORE INSERT OR UPDATE ON person_interactions
  FOR EACH ROW EXECUTE FUNCTION reject_review_content_reference();
CREATE TRIGGER person_interaction_versions_reject_review BEFORE INSERT OR UPDATE ON person_interaction_versions
  FOR EACH ROW EXECUTE FUNCTION reject_review_content_reference();
CREATE TRIGGER person_interaction_sources_reject_review BEFORE INSERT OR UPDATE ON person_interaction_sources
  FOR EACH ROW EXECUTE FUNCTION reject_review_content_reference();
CREATE TRIGGER person_relationships_reject_review BEFORE INSERT OR UPDATE ON person_relationships
  FOR EACH ROW EXECUTE FUNCTION reject_review_content_reference();
CREATE TRIGGER movement_review_conversions_reject_review BEFORE INSERT OR UPDATE ON movement_review_conversions
  FOR EACH ROW EXECUTE FUNCTION reject_review_content_reference();
-- Preserve Review-only retention when rolling back to an image that does not
-- know how to change the wrapper and manual membership atomically.
CREATE FUNCTION guard_movement_review_status()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.kind IS DISTINCT FROM NEW.kind OR (
    OLD.status IS DISTINCT FROM NEW.status
    AND current_setting('momentum.review_write', true) IS DISTINCT FROM 'on'
  ) THEN
    RAISE EXCEPTION 'Review status changes require Movement Review';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER content_items_guard_movement_review_status
  BEFORE UPDATE OF kind, status ON content_items
  FOR EACH ROW WHEN (OLD.kind = 'Review' OR NEW.kind = 'Review')
  EXECUTE FUNCTION guard_movement_review_status();

CREATE FUNCTION guard_movement_review_membership()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  review_item BOOLEAN;
  review_inbox BOOLEAN;
BEGIN
  SELECT EXISTS (SELECT 1 FROM content_items
                  WHERE id = NEW.item_id AND kind = 'Review') INTO review_item;
  SELECT EXISTS (SELECT 1 FROM review_collections
                  WHERE id = NEW.collection_id
                    AND request_id = 'a5d4c5cf-c90e-4025-9d1a-ad4194f1aef7')
    INTO review_inbox;
  IF review_item IS DISTINCT FROM review_inbox THEN
    RAISE EXCEPTION 'Review inbox accepts its dedicated items only';
  END IF;
  IF TG_OP = 'UPDATE' AND review_item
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

CREATE TRIGGER collection_members_guard_movement_review
  BEFORE INSERT OR UPDATE ON review_collection_members FOR EACH ROW
  EXECUTE FUNCTION guard_movement_review_membership();

CREATE FUNCTION guard_movement_review_inbox()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status OR NEW.name IS DISTINCT FROM OLD.name
  THEN
    RAISE EXCEPTION 'Movement Review manages this inbox';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER collections_guard_movement_review_inbox
  BEFORE UPDATE OF status, name ON review_collections FOR EACH ROW
  WHEN (OLD.request_id = 'a5d4c5cf-c90e-4025-9d1a-ad4194f1aef7')
  EXECUTE FUNCTION guard_movement_review_inbox();

CREATE TRIGGER content_attachments_reject_review
  BEFORE INSERT OR UPDATE ON content_item_attachments FOR EACH ROW
  EXECUTE FUNCTION reject_review_content_reference();
CREATE TRIGGER content_gallery_reject_review
  BEFORE INSERT OR UPDATE ON content_item_gallery_occurrences FOR EACH ROW
  EXECUTE FUNCTION reject_review_content_reference();
CREATE TRIGGER enrichment_runs_reject_review
  BEFORE INSERT OR UPDATE ON agent_runs FOR EACH ROW
  EXECUTE FUNCTION reject_review_content_reference();
