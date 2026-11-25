/**
 * Portable Movement Review records.
 *
 * These records are intentionally kept in their own profile group. That lets
 * the owner-selected M20 export carry the review inbox without broadening
 * older profile families or treating a review decision as a canonical item
 * replacement. Composite keys are used for source rows because an imported
 * source identity is the stable (source id, checksum, version) tuple.
 */

const uuid = "uuid";
const owner = "owner";
const text = "text";
const timestamp = "timestamp";
const int = "int";
const bool = "bool";
const json = "json";

const ref = (columns, table, target = columns) => ({
  columns,
  table,
  target,
});
const child = (table, columns, source) => ({ table, columns, source });
const profile = (
  table,
  key,
  fields,
  refs = [],
  children = [],
  references,
  validate,
) => ({
  table,
  key,
  fields,
  refs,
  children,
  ...(references ? { references } : {}),
  ...(validate ? { validate } : {}),
});

const sourceKey = [
  "owner_key",
  "source_id",
  "source_checksum",
  "source_version",
];
const checksum = (value) =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

function canonicalReference(table, id) {
  return { table, columns: ["id"], values: [id] };
}

function conversionReferences(row) {
  const table = {
    note: "content_items",
    quest: "quests",
    project: "projects",
  }[row.target_kind];
  if (!table) throw new Error("unsupported Movement Review conversion target");
  return [canonicalReference(table, row.target_id)];
}

export const REVIEW_PROFILE_ID = "momentum.movement-review";
export const REVIEW_PROFILE_VERSION = 1;

export const reviewProfiles = Object.freeze([
  profile(
    "movement_review_sources",
    ["id"],
    {
      id: uuid,
      owner_key: owner,
      source_id: text,
      source_checksum: text,
      source_version: int,
      source_path: text,
      source_name: text,
      format_version: text,
      created_at: timestamp,
    },
    [],
    [
      child("movement_review_items", sourceKey, sourceKey),
      child("movement_review_tombstones", sourceKey, sourceKey),
    ],
    undefined,
    (row) => checksum(row.source_checksum) && row.source_version > 0,
  ),
  profile(
    "movement_review_items",
    ["id"],
    {
      id: uuid,
      owner_key: owner,
      content_item_id: uuid,
      canonical_source_item_id: `${uuid}?`,
      source_id: text,
      source_checksum: text,
      source_version: int,
      occurrence_key: text,
      position: int,
      raw_text: text,
      checked: bool,
      unresolved_reference: bool,
      state: text,
      archived_from_state: `${text}?`,
      archived_at: `${timestamp}?`,
      version: int,
      created_at: timestamp,
      updated_at: timestamp,
    },
    [
      ref(["content_item_id"], "content_items", ["id"]),
      ref(["canonical_source_item_id"], "content_items", ["id"]),
      ref(sourceKey, "movement_review_sources", sourceKey),
    ],
    [
      child("movement_review_action_receipts", ["item_id"], ["id"]),
      child("movement_review_conversions", ["review_item_id"], ["id"]),
      child("movement_review_assistant_turns", ["review_item_id"], ["id"]),
    ],
    undefined,
    (row) =>
      checksum(row.source_checksum) &&
      row.source_version > 0 &&
      row.position > 0 &&
      row.version > 0 &&
      ["pending", "kept", "deferred", "deleted"].includes(row.state),
  ),
  profile(
    "movement_review_action_receipts",
    ["owner_key", "request_id"],
    {
      owner_key: owner,
      request_id: uuid,
      item_id: `${uuid}?`,
      action: text,
      payload_hash: text,
      result: json,
      created_at: timestamp,
    },
    [ref(["item_id"], "movement_review_items", ["id"])],
    [],
    undefined,
    (row) =>
      checksum(row.payload_hash) &&
      [
        "import",
        "send",
        "keep",
        "defer",
        "delete",
        "restore",
        "convert",
      ].includes(row.action),
  ),
  profile(
    "movement_review_conversions",
    ["id"],
    {
      id: uuid,
      owner_key: owner,
      review_item_id: uuid,
      target_kind: text,
      target_id: uuid,
      source_content_item_id: uuid,
      created_at: timestamp,
    },
    [
      ref(["review_item_id"], "movement_review_items", ["id"]),
      ref(["source_content_item_id"], "content_items", ["id"]),
    ],
    [],
    conversionReferences,
    (row) => ["note", "quest", "project"].includes(row.target_kind),
  ),
  profile(
    "movement_review_assistant_turns",
    ["id"],
    {
      id: uuid,
      owner_key: owner,
      review_item_id: uuid,
      assistant_request_id: uuid,
      run_id: uuid,
      request_id: uuid,
      item_version: int,
      item_checksum: text,
      created_at: timestamp,
    },
    [
      ref(["review_item_id"], "movement_review_items", ["id"]),
      ref(["assistant_request_id"], "assistant_requests", ["id"]),
      ref(["run_id"], "agent_runs", ["id"]),
    ],
    [],
    undefined,
    (row) => row.item_version > 0 && checksum(row.item_checksum),
  ),
  profile(
    "movement_review_tombstones",
    [
      "owner_key",
      "source_id",
      "source_checksum",
      "source_version",
      "occurrence_key",
    ],
    {
      owner_key: owner,
      source_id: text,
      source_checksum: text,
      source_version: int,
      occurrence_key: text,
      original_item_id: uuid,
      purged_at: timestamp,
    },
    [],
    [],
    undefined,
    (row) => checksum(row.source_checksum) && row.source_version > 0,
  ),
]);
