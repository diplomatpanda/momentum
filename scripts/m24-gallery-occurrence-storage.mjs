export const GALLERY_OCCURRENCE_MIGRATION = "0036_gallery_occurrences";

export async function hasGalleryOccurrenceSchema(tx) {
  const [inventory] = await tx`
    SELECT to_regclass('public.content_item_gallery_occurrences') IS NOT NULL AS present,
      EXISTS (SELECT 1 FROM schema_migrations WHERE id=${GALLERY_OCCURRENCE_MIGRATION}) AS migrated
  `;
  if (inventory.present !== inventory.migrated)
    throw new Error("gallery occurrence schema and migration ledger disagree");
  return inventory.present;
}

export async function readGalleryOccurrenceRows(tx, contentItemId = null) {
  const rows = await tx`
    SELECT owner_key AS "ownerKey", occurrence_key AS "occurrenceKey",
      content_item_id AS "contentItemId", source_version AS "sourceVersion",
      source_checksum_sha256 AS "sourceChecksumSha256", occurrence_locator AS "occurrenceLocator",
      source_position AS "sourcePosition", raw_reference AS "rawReference",
      raw_target AS "rawTarget", raw_fragment AS "rawFragment", raw_pipe AS "rawPipe",
      caption, alt_text AS "altText", confirmed_width AS "confirmedWidth", status,
      attachment_id AS "attachmentId",
      to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
      to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt"
    FROM content_item_gallery_occurrences
    WHERE (${contentItemId}::uuid IS NULL OR (owner_key='local' AND content_item_id=${contentItemId}::uuid))
    ORDER BY source_position, occurrence_key
    LIMIT 2001
  `;
  if (rows.length > 2000)
    throw new Error("gallery occurrence scope exceeds the supported bound");
  return Array.from(rows);
}

export async function insertGalleryOccurrenceRow(tx, row) {
  await tx`
    INSERT INTO content_item_gallery_occurrences
      (owner_key, occurrence_key, content_item_id, source_version, source_checksum_sha256,
       occurrence_locator, source_position, raw_reference, raw_target, raw_fragment, raw_pipe,
       caption, alt_text, confirmed_width, status, attachment_id, created_at, updated_at)
    VALUES
      (${row.ownerKey}, ${row.occurrenceKey}, ${row.contentItemId}, ${row.sourceVersion},
       ${row.sourceChecksumSha256}, ${row.occurrenceLocator}, ${row.sourcePosition},
       ${row.rawReference}, ${row.rawTarget}, ${row.rawFragment}, ${row.rawPipe}, ${row.caption},
       ${row.altText}, ${row.confirmedWidth}, ${row.status}, ${row.attachmentId},
       ${row.createdAt}::text::timestamptz, ${row.updatedAt}::text::timestamptz)
  `;
}
