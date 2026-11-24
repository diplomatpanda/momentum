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

async function tableExists(tx, name) {
  const [row] = await tx`SELECT to_regclass(${`public.${name}`}) AS name`;
  return Boolean(row?.name);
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

function snakeToCamelRow(row) {
  const value = row.row ?? row;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase()),
      entry,
    ]),
  );
}

function interactionRecord(row, version = false) {
  const value = snakeToCamelRow(row);
  const common = {
    ...value,
    id: String(value.id),
    ownerKey: String(value.ownerKey),
    occurredAt: String(value.occurredAt),
    summary: String(value.summary),
    channel: String(value.channel),
    followUpOn: value.followUpOn ?? null,
    followUpStatus: value.followUpStatus ?? (value.followUpOn ? "pending" : "none"),
    followUpSnoozedUntil: value.followUpSnoozedUntil ?? null,
    followUpCompletedAt: value.followUpCompletedAt ?? null,
    sourceItemId: value.sourceItemId == null ? null : String(value.sourceItemId),
    sourceItemVersion: value.sourceItemVersion == null ? null : Number(value.sourceItemVersion),
  };
  if (version) return { ...common, interactionId: String(value.interactionId), version: Number(value.version), recordedAt: String(value.recordedAt) };
  return { ...common, requestId: String(value.requestId), requestPayloadHash: String(value.requestPayloadHash), personId: String(value.personId), version: Number(value.version), createdAt: String(value.createdAt), updatedAt: String(value.updatedAt) };
}

function fieldSourceRecord(row) {
  const value = snakeToCamelRow(row);
  return {
    id: String(value.id), ownerKey: String(value.ownerKey), personId: String(value.personId),
    fieldName: String(value.fieldName), fieldKey: value.fieldKey ?? null,
    sourceItemId: String(value.sourceItemId), sourceItemVersion: value.sourceItemVersion == null ? null : Number(value.sourceItemVersion),
    sourceChecksumSha256: null, sourceChecksumStatus: "unknown", sourceLocator: value.sourceLocator ?? null,
    createdAt: String(value.createdAt),
  };
}

async function rowsFor(tx, table, ids, column = "person_id") {
  if (!(await tableExists(tx, table))) return [];
  return tx.unsafe(`SELECT to_jsonb(t) AS row FROM ${table} t WHERE t.owner_key = 'local' AND t.${column} = ANY($1::uuid[])`, [ids]);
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
    const fieldSources = (await rowsFor(tx, "person_field_sources", ids)).map(fieldSourceRecord);
    const candidates = (await rowsFor(tx, "person_merge_candidates", ids, "left_person_id"));
    const rightCandidates = await rowsFor(tx, "person_merge_candidates", ids, "right_person_id");
    const candidateRows = [...candidates, ...rightCandidates]
      .map(snakeToCamelRow)
      .filter((row, index, all) => all.findIndex((entry) => entry.id === row.id) === index)
      .map((row) => ({ ...row, leftPersonId: String(row.leftPersonId), rightPersonId: String(row.rightPersonId), evidence: row.evidence ?? [], decidedAt: row.decidedAt ?? null }));
    const candidateIds = candidateRows.map((row) => row.id);
    const decisions = candidateIds.length && (await tableExists(tx, "person_identity_decisions"))
      ? (await tx`SELECT to_jsonb(d) AS row FROM person_identity_decisions d WHERE d.owner_key = ${OWNER_KEY} AND d.candidate_id = ANY(${candidateIds}::uuid[]) ORDER BY d.decided_at, d.id`).map(snakeToCamelRow)
      : [];
    const interactionRows = (await rowsFor(tx, "person_interactions", ids)).map((row) => interactionRecord(row));
    const interactionIds = interactionRows.map((row) => row.id);
    const interactionVersions = interactionIds.length && (await tableExists(tx, "person_interaction_versions"))
      ? (await tx`SELECT to_jsonb(v) AS row FROM person_interaction_versions v WHERE v.owner_key = ${OWNER_KEY} AND v.interaction_id = ANY(${interactionIds}::uuid[]) ORDER BY v.interaction_id, v.version, v.id`).map((row) => interactionRecord(row, true))
      : [];
    const interactionSources = interactionIds.length && (await tableExists(tx, "person_interaction_sources"))
      ? (await tx`SELECT to_jsonb(s) AS row FROM person_interaction_sources s WHERE s.owner_key = ${OWNER_KEY} AND s.interaction_id = ANY(${interactionIds}::uuid[]) ORDER BY s.interaction_id, s.recorded_at, s.id`).map(snakeToCamelRow)
      : [];
    const relationships = (await rowsFor(tx, "person_relationships", ids)).map(snakeToCamelRow);
    const relationshipIds = relationships.map((row) => row.id);
    const relationshipRemovals = relationshipIds.length && (await tableExists(tx, "person_relationship_removals"))
      ? (await tx`SELECT to_jsonb(h) AS row FROM person_relationship_removals h WHERE h.owner_key = ${OWNER_KEY} AND h.relationship_id = ANY(${relationshipIds}::uuid[]) ORDER BY h.relationship_id, h.relationship_version, h.id`).map(snakeToCamelRow)
      : [];
    const followUpActions = (await rowsFor(tx, "person_follow_up_actions", ids)).map(snakeToCamelRow);
    const targetIds = relationships.flatMap((row) => [row.libraryItemId, row.projectId, row.questId].filter(Boolean));
    const contentItems = targetIds.length && (await tableExists(tx, "content_items"))
      ? (await tx`SELECT to_jsonb(c) AS row FROM content_items c WHERE c.owner_key = ${OWNER_KEY} AND c.id = ANY(${targetIds}::uuid[]) ORDER BY c.id`).map(snakeToCamelRow)
      : [];
    const projectIds = relationships.map((row) => row.projectId).filter(Boolean);
    const projects = projectIds.length && (await tableExists(tx, "projects"))
      ? (await tx`SELECT to_jsonb(p) AS row FROM projects p WHERE p.owner_key = ${OWNER_KEY} AND p.id = ANY(${projectIds}::uuid[]) ORDER BY p.id`).map(snakeToCamelRow)
      : [];
    const questIds = relationships.map((row) => row.questId).filter(Boolean);
    const quests = questIds.length && (await tableExists(tx, "quests"))
      ? (await tx`SELECT to_jsonb(q) AS row FROM quests q WHERE q.owner_key = ${OWNER_KEY} AND q.id = ANY(${questIds}::uuid[]) ORDER BY q.id`).map(snakeToCamelRow)
      : [];
    return encodePeopleProfile({
      personIds: ids,
      people: people.map(personRecord),
      personAliases: aliases.map(personAliasRecord),
      personVersions: versions.map(personVersionRecord),
      sourceTuples: [],
      currentSources: [],
      includePrivateContacts,
      personFieldSources: fieldSources,
      personMergeCandidates: candidateRows,
      personIdentityDecisions: decisions,
      interactions: interactionRows,
      interactionVersions,
      interactionSources,
      relationships,
      relationshipRemovals,
      followUpActions,
      contentItems,
      projects,
      quests,
    });
  });
}
