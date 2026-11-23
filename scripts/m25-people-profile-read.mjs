import { encodePeopleProfile } from "./m25-people-profile.mjs";

const OWNER_KEY = "local";
const MAX_SELECTED_PEOPLE = 100;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class PeopleProfileReadError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "PeopleProfileReadError";
    this.code = code;
    this.details = details;
  }
}

function fail(code, message, details) {
  throw new PeopleProfileReadError(code, message, details);
}

function selectedIds(personIds) {
  if (
    !Array.isArray(personIds) ||
    personIds.length === 0 ||
    personIds.length > MAX_SELECTED_PEOPLE ||
    personIds.some((value) => typeof value !== "string" || !UUID.test(value))
  )
    fail(
      "invalid_selection",
      `selection must contain 1-${MAX_SELECTED_PEOPLE} local person IDs`,
    );
  const ids = personIds.map((value) => value.toLowerCase());
  if (new Set(ids).size !== ids.length)
    fail("invalid_selection", "selection must contain unique person IDs");
  return ids.sort();
}

function iso(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string")
    fail("invalid_timestamp", "People snapshot timestamp is not canonical");
  return value;
}

function unsupportedRows(rows, code = "unsupported_history") {
  if (rows.length)
    fail(code, "selected People history is outside the bounded read contract", {
      count: rows.length,
    });
}

async function assertUnsupportedHistory(tx, ids) {
  const foreign = await tx`
    SELECT owner_key FROM person_aliases
    WHERE person_id = ANY(${ids}::uuid[]) AND owner_key <> ${OWNER_KEY}
    UNION ALL
    SELECT owner_key FROM person_merge_candidates
    WHERE (left_person_id = ANY(${ids}::uuid[]) OR right_person_id = ANY(${ids}::uuid[]))
      AND owner_key <> ${OWNER_KEY}
    UNION ALL
    SELECT d.owner_key
    FROM person_identity_decisions d
    JOIN person_merge_candidates c ON c.id = d.candidate_id
    WHERE (c.left_person_id = ANY(${ids}::uuid[]) OR c.right_person_id = ANY(${ids}::uuid[]))
      AND (d.owner_key <> ${OWNER_KEY} OR c.owner_key <> ${OWNER_KEY})
    UNION ALL
    SELECT owner_key FROM person_interactions
    WHERE person_id = ANY(${ids}::uuid[]) AND owner_key <> ${OWNER_KEY}
    UNION ALL
    SELECT v.owner_key
    FROM person_interaction_versions v
    JOIN person_interactions i ON i.id = v.interaction_id
    WHERE i.person_id = ANY(${ids}::uuid[])
      AND (v.owner_key <> ${OWNER_KEY} OR i.owner_key <> ${OWNER_KEY})
    UNION ALL
    SELECT s.owner_key
    FROM person_interaction_sources s
    JOIN person_interactions i ON i.id = s.interaction_id
    WHERE i.person_id = ANY(${ids}::uuid[])
      AND (s.owner_key <> ${OWNER_KEY} OR i.owner_key <> ${OWNER_KEY})
    UNION ALL
    SELECT owner_key FROM person_relationships
    WHERE person_id = ANY(${ids}::uuid[]) AND owner_key <> ${OWNER_KEY}
    UNION ALL
    SELECT h.owner_key
    FROM person_relationship_removals h
    JOIN person_relationships r ON r.id = h.relationship_id
    WHERE r.person_id = ANY(${ids}::uuid[])
      AND (h.owner_key <> ${OWNER_KEY} OR r.owner_key <> ${OWNER_KEY})
    UNION ALL
    SELECT owner_key FROM person_field_sources
    WHERE person_id = ANY(${ids}::uuid[]) AND owner_key <> ${OWNER_KEY}
    LIMIT 1
  `;
  if (foreign.length)
    fail("owner_scope", "selected People history crosses owner scope");
  unsupportedRows(
    await tx`
      SELECT id FROM person_merge_candidates
      WHERE owner_key = ${OWNER_KEY}
        AND (left_person_id = ANY(${ids}::uuid[]) OR right_person_id = ANY(${ids}::uuid[]))
      LIMIT 1
    `,
  );
  unsupportedRows(
    await tx`
      SELECT d.id
      FROM person_identity_decisions d
      JOIN person_merge_candidates c ON c.id = d.candidate_id
      WHERE d.owner_key = ${OWNER_KEY} AND c.owner_key = ${OWNER_KEY}
        AND (c.left_person_id = ANY(${ids}::uuid[]) OR c.right_person_id = ANY(${ids}::uuid[]))
      LIMIT 1
    `,
  );
  unsupportedRows(
    await tx`
      SELECT id FROM person_interactions
      WHERE owner_key = ${OWNER_KEY} AND person_id = ANY(${ids}::uuid[])
      LIMIT 1
    `,
  );
  unsupportedRows(
    await tx`
      SELECT v.id
      FROM person_interaction_versions v
      JOIN person_interactions i ON i.id = v.interaction_id
      WHERE v.owner_key = ${OWNER_KEY} AND i.owner_key = ${OWNER_KEY}
        AND i.person_id = ANY(${ids}::uuid[])
      LIMIT 1
    `,
  );
  unsupportedRows(
    await tx`
      SELECT s.id
      FROM person_interaction_sources s
      JOIN person_interactions i ON i.id = s.interaction_id
      WHERE s.owner_key = ${OWNER_KEY} AND i.owner_key = ${OWNER_KEY}
        AND i.person_id = ANY(${ids}::uuid[])
      LIMIT 1
    `,
  );
  unsupportedRows(
    await tx`
      SELECT r.id FROM person_relationships r
      WHERE r.owner_key = ${OWNER_KEY} AND r.person_id = ANY(${ids}::uuid[])
      LIMIT 1
    `,
  );
  unsupportedRows(
    await tx`
      SELECT h.id
      FROM person_relationship_removals h
      JOIN person_relationships r ON r.id = h.relationship_id
      WHERE h.owner_key = ${OWNER_KEY} AND r.owner_key = ${OWNER_KEY}
        AND r.person_id = ANY(${ids}::uuid[])
      LIMIT 1
    `,
  );
  unsupportedRows(
    await tx`
      SELECT id FROM person_field_sources
      WHERE owner_key = ${OWNER_KEY} AND person_id = ANY(${ids}::uuid[])
      LIMIT 1
    `,
    "unsupported_source_provenance",
  );
}

function personRecord(row) {
  return {
    id: String(row.id),
    ownerKey: String(row.owner_key),
    requestId: String(row.request_id),
    displayName: String(row.display_name),
    normalizedDisplayName: String(row.normalized_display_name),
    organization: row.organization == null ? null : String(row.organization),
    contactChannels: row.contact_channels ?? [],
    notes: String(row.notes),
    version: Number(row.version),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function personVersionRecord(row) {
  return {
    id: String(row.id),
    ownerKey: String(row.owner_key),
    personId: String(row.person_id),
    version: Number(row.version),
    displayName: String(row.display_name),
    normalizedDisplayName: String(row.normalized_display_name),
    organization: row.organization == null ? null : String(row.organization),
    contactChannels: row.contact_channels ?? [],
    notes: String(row.notes),
    aliases: row.aliases ?? [],
    recordedAt: iso(row.recorded_at),
  };
}

function personAliasRecord(row) {
  if (row.source_item_id !== null || row.source_item_version !== null)
    fail(
      "unsupported_alias_provenance",
      "selected alias provenance has no historical source checksum in 0021",
    );
  return {
    id: String(row.id),
    ownerKey: String(row.owner_key),
    personId: String(row.person_id),
    alias: String(row.alias),
    normalizedAlias: String(row.normalized_alias),
    sourceItemId: null,
    sourceItemVersion: null,
    createdAt: iso(row.created_at),
  };
}

/** Read the bounded owner-local People identity snapshot without writes. */
export async function readSelectedPeopleProfile(
  sql,
  personIds,
  { includePrivateContacts = false } = {},
) {
  const ids = selectedIds(personIds);
  if (typeof includePrivateContacts !== "boolean")
    fail("invalid_contact_mode", "private contact mode must be boolean");
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    await assertUnsupportedHistory(tx, ids);
    const people = await tx`
        SELECT id, owner_key, request_id, display_name, normalized_display_name,
               organization, contact_channels, notes, version,
               to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
               to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at
        FROM people
        WHERE owner_key = ${OWNER_KEY} AND id = ANY(${ids}::uuid[])
        ORDER BY id
      `;
    if (people.length !== ids.length)
      fail(
        "selection_incomplete",
        "selection does not resolve to local People records",
      );
    const versions = await tx`
        SELECT id, owner_key, person_id, version, display_name,
               normalized_display_name, organization, contact_channels, notes,
               aliases,
               to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS recorded_at
        FROM person_versions
        WHERE owner_key = ${OWNER_KEY} AND person_id = ANY(${ids}::uuid[])
        ORDER BY person_id, version, id
      `;
    const aliases = await tx`
        SELECT id, owner_key, person_id, alias, normalized_alias,
               source_item_id, source_item_version,
               to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
        FROM person_aliases
        WHERE owner_key = ${OWNER_KEY} AND person_id = ANY(${ids}::uuid[])
        ORDER BY person_id, normalized_alias, id
      `;
    return encodePeopleProfile({
      personIds: ids,
      people: people.map(personRecord),
      personAliases: aliases.map(personAliasRecord),
      personVersions: versions.map(personVersionRecord),
      sourceTuples: [],
      currentSources: [],
      includePrivateContacts,
    });
  });
}
