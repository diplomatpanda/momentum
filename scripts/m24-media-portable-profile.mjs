import {
  NOTE_RELATION_RECORD_ORDER,
  SCHEMA_VERSION,
  canonicalJson,
  makeRecords,
  safeAttachmentPath,
  sha256,
  validateCanonicalRows,
} from "./m20-export.mjs";

export const MEDIA_PORTABLE_PROFILE_ID = "m24.media-portable.v1";
export const MEDIA_PORTABLE_PROFILE_VERSION = 1;
export const IMPORTED_MEDIA_PROFILE_ID = "m24.media-portable.v2";
export const IMPORTED_MEDIA_PROFILE_VERSION = 2;
export const MEDIA_PORTABLE_SCHEMA_VERSION = SCHEMA_VERSION;
export const MEDIA_PORTABLE_RECORD_ORDER = Object.freeze([
  ...NOTE_RELATION_RECORD_ORDER,
]);
export const POSTGRESQL_INT32_MAX = 2_147_483_647;

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/;
const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const GALLERY_OCCURRENCE_FIELDS = [
  "ownerKey",
  "occurrenceKey",
  "contentItemId",
  "sourceVersion",
  "sourceChecksumSha256",
  "occurrenceLocator",
  "sourcePosition",
  "rawReference",
  "rawTarget",
  "rawFragment",
  "rawPipe",
  "caption",
  "altText",
  "confirmedWidth",
  "status",
  "attachmentId",
  "createdAt",
  "updatedAt",
];

function fail(message) {
  throw new Error(message);
}

function exactKeys(value, expected, label) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail(`${label} must be an object`);
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (canonicalJson(actual) !== canonicalJson(wanted))
    fail(`${label} has unsupported or missing fields`);
}

function uuid(value, label) {
  if (typeof value !== "string" || !UUID.test(value))
    fail(`${label} must be a UUID`);
  return value.toLowerCase();
}

function positiveInt32(value, label) {
  if (!Number.isSafeInteger(value) || value < 1 || value > POSTGRESQL_INT32_MAX)
    fail(`${label} must be a positive PostgreSQL int32`);
  return value;
}

function nonNegativeInt(value, label) {
  if (!Number.isSafeInteger(value) || value < 0)
    fail(`${label} must be a non-negative integer`);
  return value;
}

function text(value, label, { nonEmpty = false } = {}) {
  if (typeof value !== "string" || (nonEmpty && value.length === 0))
    fail(`${label} must be a${nonEmpty ? " non-empty" : ""} string`);
  return value;
}

function timestamp(value, label) {
  if (
    typeof value !== "string" ||
    !UTC_TIMESTAMP.test(value) ||
    Number.isNaN(Date.parse(value))
  )
    fail(`${label} must be an exact UTC timestamp`);
  return value;
}

function recordChecksum(row) {
  return sha256(
    canonicalJson({ type: row.type, id: row.id, record: row.record }),
  );
}

function recordsBytes(rows) {
  return Buffer.from(
    `${rows.map((row) => canonicalJson(row)).join("\n")}\n`,
    "utf8",
  );
}

function profileIdentity(imported) {
  return imported
    ? { id: IMPORTED_MEDIA_PROFILE_ID, version: IMPORTED_MEDIA_PROFILE_VERSION }
    : {
        id: MEDIA_PORTABLE_PROFILE_ID,
        version: MEDIA_PORTABLE_PROFILE_VERSION,
      };
}

function closureFingerprint(rows, selection, galleryOccurrences) {
  const imported = galleryOccurrences !== undefined;
  return sha256(
    canonicalJson({
      profile: profileIdentity(imported),
      selection,
      records: rows.map(({ type, id, recordSha256 }) => ({
        type,
        id,
        recordSha256,
      })),
      ...(imported ? { galleryOccurrences } : {}),
    }),
  );
}

function validateGalleryText(value, field, limit, required = false) {
  if (value === null && !required) return;
  if (
    typeof value !== "string" ||
    (required && !value.trim()) ||
    value.includes("\0") ||
    Array.from(value).length > limit
  )
    fail(`gallery occurrence ${field} is invalid`);
}

function validateGalleryOccurrences(occurrences, item, attachments) {
  if (
    !Array.isArray(occurrences) ||
    occurrences.length < 1 ||
    occurrences.length > 2000
  )
    fail("imported media profile requires a bounded gallery occurrence list");
  const attachmentIds = new Set(attachments.map(({ id }) => id));
  const occupiedPositions = new Set(
    attachments.map(({ record }) => record.position),
  );
  const keys = new Set();
  const locators = new Set();
  const sourceChecksum =
    typeof item.originalBody === "string"
      ? sha256(Buffer.from(item.originalBody, "utf8"))
      : null;
  let previousPosition = -1;
  for (const entry of occurrences) {
    exactKeys(entry, GALLERY_OCCURRENCE_FIELDS, "gallery occurrence");
    if (
      entry.ownerKey !== "local" ||
      entry.contentItemId !== item.id ||
      item.kind !== "Note"
    )
      fail("gallery occurrence must belong to the selected local note");
    positiveInt32(entry.sourceVersion, "gallery occurrence source version");
    if (
      sourceChecksum === null ||
      entry.sourceVersion > item.version ||
      entry.sourceChecksumSha256 !== sourceChecksum
    )
      fail("gallery occurrence source evidence is invalid");
    timestamp(entry.createdAt, "gallery occurrence createdAt");
    timestamp(entry.updatedAt, "gallery occurrence updatedAt");
    validateGalleryText(entry.occurrenceKey, "key", 256, true);
    validateGalleryText(entry.occurrenceLocator, "locator", 2048, true);
    validateGalleryText(entry.rawReference, "raw reference", 4096, true);
    for (const field of [
      "rawTarget",
      "rawFragment",
      "rawPipe",
      "caption",
      "altText",
    ])
      validateGalleryText(entry[field], field, 4096);
    nonNegativeInt(entry.sourcePosition, "gallery occurrence source position");
    if (
      entry.sourcePosition > POSTGRESQL_INT32_MAX ||
      entry.sourcePosition <= previousPosition ||
      keys.has(entry.occurrenceKey) ||
      locators.has(entry.occurrenceLocator)
    )
      fail("gallery occurrence evidence is duplicate or out of source order");
    previousPosition = entry.sourcePosition;
    keys.add(entry.occurrenceKey);
    locators.add(entry.occurrenceLocator);
    if (entry.confirmedWidth !== null)
      positiveInt32(entry.confirmedWidth, "gallery occurrence confirmed width");
    if (entry.status === "resolved") {
      if (!attachmentIds.delete(entry.attachmentId))
        fail("gallery occurrence repeats or lacks a canonical attachment");
    } else if (
      !["unresolved", "ambiguous"].includes(entry.status) ||
      entry.attachmentId !== null ||
      occupiedPositions.has(entry.sourcePosition)
    ) {
      fail("gallery occurrence placeholder conflicts with an attachment slot");
    }
  }
}

function attachmentRecord(record, version, bytes) {
  const normalized = {
    ...record,
    version: positiveInt32(version, "attachment.version"),
  };
  exactKeys(
    normalized,
    [
      "id",
      "path",
      "sha256",
      "size",
      "mediaType",
      "sourceRefs",
      "sourceKey",
      "originalReference",
      "sourceMediaType",
      "detectedMediaType",
      "checksumSha256",
      "byteSize",
      "position",
      "caption",
      "version",
    ],
    "media attachment",
  );
  uuid(normalized.id, "attachment.id");
  if (!safeAttachmentPath(normalized.path))
    fail("attachment.path is not canonical");
  if (
    !SHA256.test(normalized.sha256) ||
    normalized.checksumSha256 !== normalized.sha256
  )
    fail("attachment checksum is invalid");
  if (normalized.byteSize !== normalized.size)
    fail("attachment byte size does not match its size");
  nonNegativeInt(normalized.size, "attachment.size");
  nonNegativeInt(normalized.byteSize, "attachment.byteSize");
  text(normalized.mediaType, "attachment.mediaType", { nonEmpty: true });
  text(normalized.detectedMediaType, "attachment.detectedMediaType", {
    nonEmpty: true,
  });
  if (normalized.mediaType !== normalized.detectedMediaType)
    fail("attachment media type does not match detected media type");
  text(normalized.sourceKey, "attachment.sourceKey", { nonEmpty: true });
  text(normalized.originalReference, "attachment.originalReference", {
    nonEmpty: true,
  });
  if (
    normalized.originalReference.includes("\\") ||
    normalized.originalReference.includes("\0") ||
    normalized.originalReference.startsWith("/") ||
    /^[a-z][a-z0-9+.-]*:/i.test(normalized.originalReference) ||
    normalized.originalReference
      .split("/")
      .some((part) => !part || part === "..")
  )
    fail("attachment.originalReference is unsafe");
  if (
    !Array.isArray(normalized.sourceRefs) ||
    normalized.sourceRefs.length !== 1
  )
    fail("media attachment requires exactly one canonical source reference");
  if (bytes !== undefined) {
    const buffer = Buffer.from(bytes);
    if (
      buffer.length !== normalized.size ||
      sha256(buffer) !== normalized.sha256
    )
      fail("attachment bytes do not match metadata");
  }
  return normalized;
}

function validateSource(record, sourceItemId) {
  const [source] = record.sourceRefs;
  exactKeys(source, ["type", "id", "field"], "attachment.sourceRefs[0]");
  if (
    source.type !== "content_item" ||
    uuid(source.id, "attachment.sourceRefs[0].id") !== sourceItemId ||
    typeof source.field !== "string" ||
    source.field.length === 0
  )
    fail("attachment source is outside the selected canonical content item");
}

function genericManifest(rows) {
  return {
    format: "momentum-portable-export",
    schemaVersion: MEDIA_PORTABLE_SCHEMA_VERSION,
    owner: "local",
    recordOrder: MEDIA_PORTABLE_RECORD_ORDER,
    recordCounts: Object.fromEntries(
      MEDIA_PORTABLE_RECORD_ORDER.map((type) => [
        type,
        rows.filter((row) => row.type === type).length,
      ]),
    ),
  };
}

function validateGenericRows(rows) {
  const genericRows = rows.map((row) => {
    if (row.type !== "attachment") return row;
    const record = { ...row.record };
    delete record.version;
    return { ...row, record, recordSha256: recordChecksum({ ...row, record }) };
  });
  return validateCanonicalRows(genericRows, genericManifest(genericRows));
}

function normalizeVersions(versions, attachments) {
  if (versions instanceof Map) return versions;
  if (versions && typeof versions === "object" && !Array.isArray(versions))
    return new Map(Object.entries(versions));
  if (attachments.every((attachment) => attachment.version !== undefined))
    return new Map(
      attachments.map((attachment) => [attachment.id, attachment.version]),
    );
  fail("attachment versions are required");
}

function buildManifest(rows, generatedAt, sourceItemId, galleryOccurrences) {
  const imported = galleryOccurrences !== undefined;
  const bytes = recordsBytes(rows);
  const selection = { kind: "content_item", contentItemId: sourceItemId };
  return {
    format: "momentum-portable-export",
    schemaVersion: MEDIA_PORTABLE_SCHEMA_VERSION,
    owner: "local",
    generatedAt,
    recordFile: "records.jsonl",
    recordOrder: MEDIA_PORTABLE_RECORD_ORDER,
    recordCounts: Object.fromEntries(
      MEDIA_PORTABLE_RECORD_ORDER.map((type) => [
        type,
        rows.filter((row) => row.type === type).length,
      ]),
    ),
    recordsSha256: sha256(bytes),
    attachments: rows
      .filter((row) => row.type === "attachment")
      .map((row) => row.record),
    profile: {
      ...profileIdentity(imported),
      selection,
      closureFingerprint: closureFingerprint(
        rows,
        selection,
        galleryOccurrences,
      ),
    },
    ...(imported ? { galleryOccurrences } : {}),
  };
}

export function makeMediaPortableProjection({
  fixture,
  generatedAt = fixture?.generatedAt,
  sourceItemId,
  attachmentVersions,
  galleryOccurrences,
}) {
  if (!fixture || !Array.isArray(fixture.attachments))
    fail("media portable fixture is required");
  const sourceId = uuid(
    sourceItemId ?? fixture.contentItems?.[0]?.id,
    "media profile sourceItemId",
  );
  timestamp(generatedAt, "media profile generatedAt");
  const versions = normalizeVersions(attachmentVersions, fixture.attachments);
  const rawRows = makeRecords(fixture, {
    schemaVersion: MEDIA_PORTABLE_SCHEMA_VERSION,
  });
  const selectedRows = rawRows.filter(
    (row) =>
      (row.type === "content_item" && row.id === sourceId) ||
      row.type === "attachment",
  );
  const bytesById = new Map(
    fixture.attachments.map((attachment) => [attachment.id, attachment.bytes]),
  );
  const rows = selectedRows.map((row) => {
    if (row.type !== "attachment") return row;
    const record = attachmentRecord(
      row.record,
      versions.get(row.id),
      bytesById.get(row.id),
    );
    validateSource(record, sourceId);
    return { ...row, record, recordSha256: recordChecksum({ ...row, record }) };
  });
  const manifest = buildManifest(
    rows,
    generatedAt,
    sourceId,
    galleryOccurrences,
  );
  const projection = {
    manifest,
    rows,
    recordsSha256: manifest.recordsSha256,
    sourceItemId: sourceId,
  };
  return validateMediaPortableProjection(projection);
}

export function validateMediaPortableProjection(projection) {
  if (!projection || !projection.manifest || !Array.isArray(projection.rows))
    fail("media portable projection is required");
  const manifest = projection.manifest;
  const imported = manifest.profile?.id === IMPORTED_MEDIA_PROFILE_ID;
  exactKeys(
    manifest,
    [
      "format",
      "schemaVersion",
      "owner",
      "generatedAt",
      "recordFile",
      "recordOrder",
      "recordCounts",
      "recordsSha256",
      "attachments",
      "profile",
      ...(imported ? ["galleryOccurrences"] : []),
    ],
    "media portable manifest",
  );
  if (
    manifest.format !== "momentum-portable-export" ||
    manifest.schemaVersion !== MEDIA_PORTABLE_SCHEMA_VERSION ||
    manifest.owner !== "local"
  )
    fail("unsupported media portable envelope");
  timestamp(manifest.generatedAt, "media portable generatedAt");
  if (manifest.recordFile !== "records.jsonl")
    fail("media portable record file is not canonical");
  if (
    canonicalJson(manifest.recordOrder) !==
    canonicalJson(MEDIA_PORTABLE_RECORD_ORDER)
  )
    fail("media portable record order is not canonical");
  exactKeys(
    manifest.profile,
    ["id", "version", "selection", "closureFingerprint"],
    "media portable profile",
  );
  if (
    manifest.profile.id !== profileIdentity(imported).id ||
    manifest.profile.version !== profileIdentity(imported).version
  )
    fail("unsupported media portable profile");
  exactKeys(
    manifest.profile.selection,
    ["kind", "contentItemId"],
    "media portable selection",
  );
  if (manifest.profile.selection.kind !== "content_item")
    fail("media portable selection must name one content item");
  const sourceId = uuid(
    manifest.profile.selection.contentItemId,
    "media portable contentItemId",
  );
  exactKeys(
    projection,
    ["manifest", "rows", "recordsSha256", "sourceItemId"],
    "media portable projection",
  );
  if (uuid(projection.sourceItemId, "media portable sourceItemId") !== sourceId)
    fail("media portable source selection mismatch");
  const expectedCounts = Object.fromEntries(
    MEDIA_PORTABLE_RECORD_ORDER.map((type) => [
      type,
      projection.rows.filter((row) => row.type === type).length,
    ]),
  );
  if (canonicalJson(manifest.recordCounts) !== canonicalJson(expectedCounts))
    fail("media portable record counts mismatch");
  if (
    projection.rows.some(
      (row) => row.type !== "content_item" && row.type !== "attachment",
    )
  )
    fail("media portable closure contains an unsupported record kind");
  const selectedContentRows = projection.rows.filter(
    (row) => row.type === "content_item",
  );
  if (
    selectedContentRows.length !== 1 ||
    selectedContentRows[0].id !== sourceId
  )
    fail(
      "media portable closure must contain exactly one selected content item",
    );
  validateGenericRows(projection.rows);
  const attachments = projection.rows.filter(
    (row) => row.type === "attachment",
  );
  if (attachments.length === 0 && !imported)
    fail("media portable profile requires an attachment");
  for (const row of attachments) {
    const record = attachmentRecord(row.record, row.record.version);
    validateSource(record, sourceId);
    if (row.id !== record.id || row.recordSha256 !== recordChecksum(row))
      fail("media attachment record checksum mismatch");
  }
  const contentIds = new Set(
    projection.rows
      .filter((row) => row.type === "content_item")
      .map((row) => row.id),
  );
  if (!contentIds.has(sourceId))
    fail("selected media source is not canonical content");
  if (imported)
    validateGalleryOccurrences(
      manifest.galleryOccurrences,
      selectedContentRows[0].record,
      attachments,
    );
  if (
    !Array.isArray(manifest.attachments) ||
    canonicalJson(manifest.attachments) !==
      canonicalJson(attachments.map((row) => row.record))
  )
    fail("media manifest attachment metadata mismatch");
  const bytes = recordsBytes(projection.rows);
  if (
    projection.recordsSha256 !== sha256(bytes) ||
    manifest.recordsSha256 !== projection.recordsSha256
  )
    fail("media portable records checksum mismatch");
  if (
    !SHA256.test(manifest.profile.closureFingerprint) ||
    manifest.profile.closureFingerprint !==
      closureFingerprint(
        projection.rows,
        manifest.profile.selection,
        manifest.galleryOccurrences,
      )
  )
    fail("media portable closure fingerprint mismatch");
  return projection;
}
