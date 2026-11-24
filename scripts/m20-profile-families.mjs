/**
 * Explicit, owner-scoped recovery profiles for M20's People and review
 * families.  The recovery reader consumes this allow-list to build a graph;
 * it must never turn user supplied table or column names into SQL.
 *
 * `refs` describe required canonical references. `children` describe
 * append-only history or membership rows that must travel with a selected
 * parent.  A `?` suffix on a type means the database value may be null.
 */

const uuid = "uuid";
const owner = "owner";
const text = "text";
const date = "date";
const timestamp = "timestamp";
const int = "int";
const json = "json";

export const FAMILY_PROFILE_ID = "momentum.family";
export const FAMILY_PROFILE_VERSION = 1;

const contentItemRef = {
  columns: ["source_item_id"],
  table: "content_items",
  target: ["id"],
};

const personRef = (columns = ["person_id"]) => ({
  columns,
  table: "people",
  target: ["id"],
});

const profile = (table, fields, refs = [], children = [], key = ["id"]) => ({
  table,
  key,
  fields,
  ...(refs.length ? { refs } : {}),
  ...(children.length ? { children } : {}),
});

/**
 * The order is intentional: parents precede their history, sources and
 * memberships.  The recovery planner may topologically sort these entries,
 * but this order is also the stable presentation order in the bundle.
 */
export const familyProfiles = Object.freeze([
  profile(
    "people",
    {
      id: uuid,
      owner_key: owner,
      request_id: uuid,
      display_name: text,
      normalized_display_name: text,
      organization: `${text}?`,
      contact_channels: json,
      notes: text,
      version: int,
      created_at: timestamp,
      updated_at: timestamp,
    },
    [],
    [
      { table: "person_aliases", columns: ["person_id"], source: ["id"] },
      {
        table: "person_field_sources",
        columns: ["person_id"],
        source: ["id"],
      },
      { table: "person_versions", columns: ["person_id"], source: ["id"] },
      { table: "person_interactions", columns: ["person_id"], source: ["id"] },
      { table: "person_relationships", columns: ["person_id"], source: ["id"] },
      {
        table: "person_merge_candidates",
        columns: ["left_person_id"],
        source: ["id"],
      },
      {
        table: "person_merge_candidates",
        columns: ["right_person_id"],
        source: ["id"],
      },
    ],
  ),
  profile(
    "person_aliases",
    {
      id: uuid,
      owner_key: owner,
      person_id: uuid,
      alias: text,
      normalized_alias: text,
      source_item_id: `${uuid}?`,
      source_item_version: `${int}?`,
      created_at: timestamp,
    },
    [personRef(), contentItemRef],
  ),
  profile(
    "person_field_sources",
    {
      id: uuid,
      owner_key: owner,
      person_id: uuid,
      field_name: text,
      field_key: `${text}?`,
      source_item_id: uuid,
      source_item_version: `${int}?`,
      source_locator: `${text}?`,
      created_at: timestamp,
    },
    [personRef(), contentItemRef],
  ),
  profile(
    "person_versions",
    {
      id: uuid,
      owner_key: owner,
      person_id: uuid,
      version: int,
      display_name: text,
      normalized_display_name: text,
      organization: `${text}?`,
      contact_channels: json,
      notes: text,
      aliases: json,
      recorded_at: timestamp,
    },
    [personRef()],
  ),
  profile(
    "person_merge_candidates",
    {
      id: uuid,
      owner_key: owner,
      left_person_id: uuid,
      right_person_id: uuid,
      evidence: json,
      status: text,
      version: int,
      decided_at: `${timestamp}?`,
      created_at: timestamp,
      updated_at: timestamp,
    },
    [personRef(["left_person_id"]), personRef(["right_person_id"])],
    [
      {
        table: "person_identity_decisions",
        columns: ["candidate_id"],
        source: ["id"],
      },
    ],
  ),
  profile(
    "person_identity_decisions",
    {
      id: uuid,
      owner_key: owner,
      candidate_id: uuid,
      request_id: uuid,
      from_status: text,
      to_status: text,
      candidate_version: int,
      decided_at: timestamp,
    },
    [
      {
        columns: ["candidate_id"],
        table: "person_merge_candidates",
        target: ["id"],
      },
    ],
  ),
  profile(
    "person_interactions",
    {
      id: uuid,
      owner_key: owner,
      request_id: uuid,
      request_payload_hash: text,
      person_id: uuid,
      occurred_at: timestamp,
      summary: text,
      channel: text,
      follow_up_on: `${date}?`,
      source_item_id: `${uuid}?`,
      source_item_version: `${int}?`,
      version: int,
      created_at: timestamp,
      updated_at: timestamp,
    },
    [personRef(), contentItemRef],
    [
      {
        table: "person_interaction_versions",
        columns: ["interaction_id"],
        source: ["id"],
      },
      {
        table: "person_interaction_sources",
        columns: ["interaction_id"],
        source: ["id"],
      },
    ],
  ),
  profile(
    "person_interaction_versions",
    {
      id: uuid,
      owner_key: owner,
      interaction_id: uuid,
      version: int,
      occurred_at: timestamp,
      summary: text,
      channel: text,
      follow_up_on: `${date}?`,
      source_item_id: `${uuid}?`,
      source_item_version: `${int}?`,
      recorded_at: timestamp,
    },
    [
      {
        columns: ["interaction_id"],
        table: "person_interactions",
        target: ["id"],
      },
      contentItemRef,
    ],
  ),
  profile(
    "person_interaction_sources",
    {
      id: uuid,
      owner_key: owner,
      interaction_id: uuid,
      field_name: text,
      field_key: text,
      source_item_id: uuid,
      source_item_version: int,
      source_locator: text,
      import_batch_key: `${text}?`,
      recorded_at: timestamp,
    },
    [
      {
        columns: ["interaction_id"],
        table: "person_interactions",
        target: ["id"],
      },
      contentItemRef,
    ],
  ),
  profile(
    "person_relationships",
    {
      id: uuid,
      owner_key: owner,
      request_id: uuid,
      person_id: uuid,
      library_item_id: `${uuid}?`,
      project_id: `${uuid}?`,
      quest_id: `${uuid}?`,
      version: int,
      removed_at: `${timestamp}?`,
      removed_request_id: `${uuid}?`,
      created_at: timestamp,
      updated_at: timestamp,
    },
    [
      personRef(),
      { columns: ["library_item_id"], table: "content_items", target: ["id"] },
      { columns: ["project_id"], table: "projects", target: ["id"] },
      { columns: ["quest_id"], table: "quests", target: ["id"] },
    ],
    [
      {
        table: "person_relationship_removals",
        columns: ["relationship_id"],
        source: ["id"],
      },
    ],
  ),
  profile(
    "person_relationship_removals",
    {
      id: uuid,
      owner_key: owner,
      relationship_id: uuid,
      relationship_version: int,
      request_id: uuid,
      removed_at: timestamp,
    },
    [
      {
        columns: ["relationship_id"],
        table: "person_relationships",
        target: ["id"],
      },
    ],
  ),
  profile(
    "review_collections",
    {
      id: uuid,
      owner_key: owner,
      request_id: uuid,
      name: text,
      status: text,
      generated_definition: `${json}?`,
      generated_filter_fingerprint: `${text}?`,
      generated_source_evidence: `${json}?`,
      generated_source_evidence_checksum: `${text}?`,
      generated_preview_fingerprint: `${text}?`,
      generated_refreshed_at: `${timestamp}?`,
      version: int,
      created_at: timestamp,
      updated_at: timestamp,
    },
    [],
    [
      {
        table: "review_collection_members",
        columns: ["collection_id"],
        source: ["id"],
      },
      {
        table: "review_collection_action_receipts",
        columns: ["collection_id"],
        source: ["id"],
      },
    ],
  ),
  profile(
    "review_collection_members",
    {
      id: uuid,
      owner_key: owner,
      collection_id: uuid,
      item_id: uuid,
      position: int,
      item_version: int,
      item_status: text,
      member_status: text,
      decision: text,
      decision_at: `${timestamp}?`,
      origin: text,
      version: int,
      created_at: timestamp,
      updated_at: timestamp,
    },
    [
      {
        columns: ["collection_id"],
        table: "review_collections",
        target: ["id"],
      },
      { columns: ["item_id"], table: "content_items", target: ["id"] },
    ],
  ),
  profile(
    "review_collection_action_receipts",
    {
      owner_key: owner,
      request_id: uuid,
      collection_id: uuid,
      action: text,
      payload_hash: text,
      result: json,
      created_at: timestamp,
    },
    [
      {
        columns: ["collection_id"],
        table: "review_collections",
        target: ["id"],
      },
    ],
    [
      {
        table: "review_collection_refresh_proofs",
        columns: ["owner_key", "request_id"],
        source: ["owner_key", "request_id"],
      },
    ],
    ["owner_key", "request_id"],
  ),
  profile(
    "review_collection_refresh_proofs",
    {
      owner_key: owner,
      request_id: uuid,
      collection_id: uuid,
      proof: json,
      proof_sha256: text,
      created_at: timestamp,
    },
    [
      {
        columns: ["owner_key", "request_id", "collection_id"],
        table: "review_collection_action_receipts",
        target: ["owner_key", "request_id", "collection_id"],
      },
    ],
    [],
    ["owner_key", "request_id"],
  ),
]);

const profileByTable = new Map(
  familyProfiles.map((entry) => [entry.table, entry]),
);

export function getFamilyProfile(table) {
  return profileByTable.get(table);
}

export function familyProfileTables() {
  return familyProfiles.map((entry) => entry.table);
}

/** Validate the profile itself before it is handed to a SQL reader. */
export function validateFamilyProfiles(profiles = familyProfiles) {
  if (!Array.isArray(profiles) || profiles.length === 0) {
    throw new TypeError("family profiles must be a non-empty array");
  }
  const seen = new Set();
  for (const entry of profiles) {
    if (
      !entry ||
      typeof entry.table !== "string" ||
      !/^[a-z][a-z0-9_]*$/.test(entry.table)
    ) {
      throw new TypeError("family profile table is invalid");
    }
    if (seen.has(entry.table))
      throw new TypeError(`duplicate family profile: ${entry.table}`);
    seen.add(entry.table);
    if (!Array.isArray(entry.key) || entry.key.length === 0)
      throw new TypeError(`${entry.table} key is invalid`);
    if (!entry.fields || typeof entry.fields !== "object")
      throw new TypeError(`${entry.table} fields are invalid`);
    for (const [field, type] of Object.entries(entry.fields)) {
      if (
        !/^[a-z][a-z0-9_]*$/.test(field) ||
        !/^(uuid|owner|text|date|timestamp|int|bigint|bool|json|uuidArray|textArray)\??$/.test(
          type,
        )
      ) {
        throw new TypeError(`${entry.table} has an invalid field declaration`);
      }
    }
    for (const ref of entry.refs ?? []) {
      if (
        !Array.isArray(ref.columns) ||
        !Array.isArray(ref.target) ||
        typeof ref.table !== "string"
      )
        throw new TypeError(`${entry.table} has an invalid reference`);
      if (
        ref.columns.length !== ref.target.length ||
        (!profileByTable.has(ref.table) &&
          !["content_items", "projects", "quests"].includes(ref.table))
      )
        throw new TypeError(
          `${entry.table} has an unsupported reference target`,
        );
    }
  }
  return true;
}

validateFamilyProfiles();
