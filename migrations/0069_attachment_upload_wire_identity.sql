ALTER TABLE attachment_upload_sessions
  ADD COLUMN original_checksum_sha256 TEXT,
  ADD COLUMN original_byte_size BIGINT,
  ADD COLUMN wire_encoding TEXT NOT NULL DEFAULT 'identity'
    CHECK (wire_encoding IN ('identity', 'gzip'));

UPDATE attachment_upload_sessions
SET original_checksum_sha256 = checksum_sha256,
    original_byte_size = byte_size
WHERE original_checksum_sha256 IS NULL;

ALTER TABLE attachment_upload_sessions
  ALTER COLUMN original_checksum_sha256 SET NOT NULL,
  ALTER COLUMN original_byte_size SET NOT NULL,
  ADD CONSTRAINT attachment_upload_sessions_original_checksum_check
    CHECK (original_checksum_sha256 ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT attachment_upload_sessions_original_size_check
    CHECK (original_byte_size >= 0 AND original_byte_size <= 134217728);
