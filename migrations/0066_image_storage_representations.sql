-- M28 image storage keeps the original SHA-256 identity while allowing a
-- separately addressed, verified on-disk representation.
ALTER TABLE content_asset_blobs
  ADD COLUMN storage_format TEXT NOT NULL DEFAULT 'raw'
    CHECK (storage_format IN ('raw', 'jxl', 'gzip')),
  ADD COLUMN stored_checksum_sha256 TEXT,
  ADD COLUMN stored_byte_size BIGINT,
  ADD COLUMN original_media_type TEXT;

CREATE FUNCTION content_asset_blobs_fill_raw_representation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.storage_format = 'raw' AND NEW.stored_checksum_sha256 IS NULL THEN
    NEW.stored_checksum_sha256 := NEW.checksum_sha256;
  END IF;
  IF NEW.storage_format = 'raw' AND NEW.stored_byte_size IS NULL THEN
    NEW.stored_byte_size := NEW.byte_size;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER content_asset_blobs_fill_raw_representation_trigger
BEFORE INSERT OR UPDATE ON content_asset_blobs
FOR EACH ROW EXECUTE FUNCTION content_asset_blobs_fill_raw_representation();

UPDATE content_asset_blobs
SET stored_checksum_sha256 = checksum_sha256,
    stored_byte_size = byte_size
WHERE stored_checksum_sha256 IS NULL;

ALTER TABLE content_asset_blobs
  ALTER COLUMN stored_checksum_sha256 SET NOT NULL,
  ALTER COLUMN stored_byte_size SET NOT NULL,
  ADD CONSTRAINT content_asset_blobs_stored_checksum_check
    CHECK (stored_checksum_sha256 ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT content_asset_blobs_stored_size_check
    CHECK (stored_byte_size >= 0 AND stored_byte_size <= 536870912),
  ADD CONSTRAINT content_asset_blobs_original_media_type_check
    CHECK (original_media_type IS NULL OR char_length(original_media_type) BETWEEN 1 AND 127);

CREATE INDEX content_asset_blobs_storage_format_idx
  ON content_asset_blobs (owner_key, storage_format, checksum_sha256);
