-- The generated collection release extends the manual 0025 data in place.
ALTER TABLE content_items
  ADD COLUMN review_stage TEXT CHECK (
    review_stage IS NULL OR char_length(btrim(review_stage)) BETWEEN 1 AND 80
  ),
  ADD COLUMN review_priority INTEGER CHECK (review_priority BETWEEN 1 AND 999);

CREATE INDEX content_items_review_stage_idx
  ON content_items (owner_key, review_stage, review_priority, id)
  WHERE status = 'active' AND review_stage IS NOT NULL;

ALTER TABLE review_collections
  ADD COLUMN generated_definition JSONB,
  ADD COLUMN generated_filter_fingerprint TEXT,
  ADD COLUMN generated_source_evidence JSONB,
  ADD COLUMN generated_source_evidence_checksum TEXT,
  ADD COLUMN generated_preview_fingerprint TEXT,
  ADD COLUMN generated_refreshed_at TIMESTAMPTZ,
  ADD CONSTRAINT review_collections_generated_definition_ck CHECK (
    num_nonnulls(generated_definition, generated_filter_fingerprint,
                 generated_source_evidence, generated_source_evidence_checksum,
                 generated_preview_fingerprint, generated_refreshed_at) = 0
    OR (
      num_nonnulls(generated_definition, generated_filter_fingerprint,
                   generated_source_evidence, generated_source_evidence_checksum,
                   generated_preview_fingerprint, generated_refreshed_at) = 6
      AND jsonb_typeof(generated_definition) = 'object'
      AND jsonb_typeof(generated_source_evidence) = 'object'
      AND generated_filter_fingerprint ~ '^[0-9a-f]{64}$'
      AND generated_source_evidence_checksum ~ '^[0-9a-f]{64}$'
      AND generated_preview_fingerprint ~ '^[0-9a-f]{64}$'
    )
  );

ALTER TABLE review_collection_members
  ADD COLUMN origin TEXT NOT NULL DEFAULT 'manual'
    CHECK (origin IN ('manual', 'generated'));

ALTER TABLE review_collection_action_receipts
  DROP CONSTRAINT review_collection_action_receipts_action_check,
  ADD CONSTRAINT review_collection_action_receipts_action_check CHECK (
    action IN ('create', 'add', 'remove', 'reorder', 'decision',
               'archive', 'restore', 'generated_refresh')
  ),
  ADD CONSTRAINT review_collection_receipts_proof_identity_unique
    UNIQUE (owner_key, request_id, collection_id);

CREATE TABLE review_collection_refresh_proofs (
  owner_key TEXT NOT NULL DEFAULT 'local' CHECK (owner_key = 'local'),
  request_id UUID NOT NULL,
  collection_id UUID NOT NULL,
  proof JSONB NOT NULL CHECK (
    jsonb_typeof(proof) = 'object' AND octet_length(proof::text) <= 262144
  ),
  proof_sha256 TEXT NOT NULL CHECK (proof_sha256 ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_key, request_id),
  FOREIGN KEY (owner_key, request_id, collection_id)
    REFERENCES review_collection_action_receipts (owner_key, request_id, collection_id)
    ON DELETE RESTRICT
);

CREATE INDEX review_collection_refresh_proofs_collection_idx
  ON review_collection_refresh_proofs (owner_key, collection_id, created_at, request_id);

CREATE FUNCTION reject_review_collection_refresh_proof_change()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'collection refresh proofs are immutable';
END;
$$;

CREATE TRIGGER review_collection_refresh_proofs_immutable
  BEFORE UPDATE OR DELETE ON review_collection_refresh_proofs
  FOR EACH ROW EXECUTE FUNCTION reject_review_collection_refresh_proof_change();
