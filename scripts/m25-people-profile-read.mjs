import { encodePeopleProfile } from "./m25-people-profile.mjs";

const OWNER_KEY = "local";
const MAX_SELECTED_PEOPLE = 100;
const MAX_FAMILY_ROWS = 4000;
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
    SELECT owner_key FROM person_versions
    WHERE person_id = ANY(${ids}::uuid[]) AND owner_key <> ${OWNER_KEY}
    UNION ALL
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

function personRecord(row, includePrivateContacts) {
  return {
    id: String(row.id),
    ownerKey: String(row.owner_key),
    requestId: String(row.request_id),
    displayName: String(row.display_name),
    normalizedDisplayName: String(row.normalized_display_name),
    organization: row.organization == null ? null : String(row.organization),
    contactChannels: includePrivateContacts ? (row.contact_channels ?? []) : [],
    notes: String(row.notes),
    version: Number(row.version),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function personVersionRecord(row, includePrivateContacts) {
  return {
    id: String(row.id),
    ownerKey: String(row.owner_key),
    personId: String(row.person_id),
    version: Number(row.version),
    displayName: String(row.display_name),
    normalizedDisplayName: String(row.normalized_display_name),
    organization: row.organization == null ? null : String(row.organization),
    contactChannels: includePrivateContacts ? (row.contact_channels ?? []) : [],
    notes: String(row.notes),
    aliases: row.aliases ?? [],
    recordedAt: iso(row.recorded_at),
  };
}

function personAliasRecord(row) {
  return {
    id: String(row.id),
    ownerKey: String(row.owner_key),
    personId: String(row.person_id),
    alias: String(row.alias),
    normalizedAlias: String(row.normalized_alias),
    sourceItemId:
      row.source_item_id == null ? null : String(row.source_item_id),
    sourceItemVersion:
      row.source_item_version == null ? null : Number(row.source_item_version),
    sourceChecksumSha256: null,
    sourceChecksumStatus: "unknown",
    createdAt: iso(row.created_at),
  };
}

function snakeToCamelRow(row) {
  const value = row.row ?? row;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase()),
      typeof entry === "string" && key.endsWith("_at")
        ? entry.replace(/\+00:00$/, "Z")
        : entry,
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
    followUpStatus:
      value.followUpStatus ?? (value.followUpOn ? "pending" : "none"),
    followUpSnoozedUntil: value.followUpSnoozedUntil ?? null,
    followUpCompletedAt: value.followUpCompletedAt ?? null,
    sourceItemId:
      value.sourceItemId == null ? null : String(value.sourceItemId),
    sourceItemVersion:
      value.sourceItemVersion == null ? null : Number(value.sourceItemVersion),
  };
  if (version)
    return {
      ...common,
      interactionId: String(value.interactionId),
      version: Number(value.version),
      recordedAt: String(value.recordedAt),
    };
  return {
    ...common,
    requestId: String(value.requestId),
    requestPayloadHash: String(value.requestPayloadHash),
    personId: String(value.personId),
    version: Number(value.version),
    createdAt: String(value.createdAt),
    updatedAt: String(value.updatedAt),
  };
}

function fieldSourceRecord(row) {
  const value = snakeToCamelRow(row);
  return {
    id: String(value.id),
    ownerKey: String(value.ownerKey),
    personId: String(value.personId),
    fieldName: String(value.fieldName),
    fieldKey: value.fieldKey ?? null,
    sourceItemId: String(value.sourceItemId),
    sourceItemVersion:
      value.sourceItemVersion == null ? null : Number(value.sourceItemVersion),
    sourceChecksumSha256: null,
    sourceChecksumStatus: "unknown",
    sourceLocator: value.sourceLocator ?? null,
    createdAt: String(value.createdAt),
  };
}

async function rowsFor(tx, table, ids, column = "person_id") {
  if (!ids.length || !(await tableExists(tx, table))) return [];
  const rows = await tx.unsafe(
    `SELECT to_jsonb(t) AS row FROM ${table} t
     WHERE t.owner_key = 'local' AND t.${column} = ANY($1::uuid[])
     LIMIT ${MAX_FAMILY_ROWS + 1}`,
    [ids],
  );
  if (rows.length > MAX_FAMILY_ROWS)
    fail(
      "selection_too_large",
      "selected People history exceeds the supported bound",
    );
  return rows;
}

function distinctIds(values) {
  return [...new Set(values.filter(Boolean))];
}

async function requiredRecords(tx, table, ids) {
  const rows = (await rowsFor(tx, table, ids, "id")).map(snakeToCamelRow);
  if (rows.length !== ids.length)
    fail(
      "missing_linked_record",
      "selected People history requires a local linked record",
    );
  return rows;
}

async function readQuestParents(tx, initialIds) {
  const pending = distinctIds(initialIds);
  const quests = new Map();
  while (pending.length) {
    const parents = await requiredRecords(tx, "quests", pending.splice(0));
    for (const quest of parents) quests.set(quest.id, quest);
    if (quests.size > MAX_FAMILY_ROWS)
      fail(
        "selection_too_large",
        "selected People quest parents exceed the supported bound",
      );
    pending.push(
      ...distinctIds(parents.map((quest) => quest.parentQuestId)).filter(
        (id) => !quests.has(id),
      ),
    );
  }
  return [...quests.values()];
}

async function readAttachedAssets(tx, contentIds) {
  const attachments = (
    await rowsFor(tx, "content_item_attachments", contentIds, "content_item_id")
  ).map(snakeToCamelRow);
  if (!attachments.length) return { attachments, assets: [] };
  const checksums = distinctIds(attachments.map((row) => row.checksumSha256));
  const blobs = await tx`
    SELECT checksum_sha256, byte_size, state
    FROM content_asset_blobs
    WHERE owner_key = ${OWNER_KEY} AND checksum_sha256 = ANY(${checksums}::text[])
  `;
  const ledger = new Map(blobs.map((row) => [row.checksum_sha256, row]));
  const assets = new Map();
  for (const row of attachments) {
    const blob = ledger.get(row.checksumSha256);
    const size = Number(row.byteSize);
    const prior = assets.get(row.checksumSha256);
    if (
      !blob ||
      blob.state !== "published" ||
      Number(blob.byte_size) !== size ||
      !Number.isSafeInteger(size) ||
      size < 1 ||
      (prior && prior.detectedMediaType !== row.detectedMediaType)
    )
      fail(
        "invalid_linked_asset",
        "a selected attachment lacks matching published media evidence",
      );
    assets.set(row.checksumSha256, {
      checksumSha256: row.checksumSha256,
      byteSize: size,
      detectedMediaType: row.detectedMediaType,
    });
  }
  return {
    attachments,
    assets: [...assets.values()].sort((left, right) =>
      left.checksumSha256.localeCompare(right.checksumSha256),
    ),
  };
}

/** Read only explicitly selected People and their forward record dependencies. */
export async function readSelectedPeopleGraph(sql, personIds, options) {
  return sql.begin("isolation level repeatable read read only", (tx) =>
    readSelectedPeopleGraphInTransaction(tx, personIds, options),
  );
}

export async function readSelectedPeopleGraphInTransaction(
  tx,
  personIds,
  { includePrivateContacts = false } = {},
) {
  const ids = selectedIds(personIds);
  if (typeof includePrivateContacts !== "boolean")
    fail("invalid_contact_mode", "private contact mode must be boolean");
  await tx`SELECT set_config('TimeZone', 'UTC', true)`;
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
        ORDER BY person_id, version, id LIMIT ${MAX_FAMILY_ROWS + 1}
      `;
  const aliases = await tx`
        SELECT id, owner_key, person_id, alias, normalized_alias,
               source_item_id, source_item_version,
               to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
        FROM person_aliases
        WHERE owner_key = ${OWNER_KEY} AND person_id = ANY(${ids}::uuid[])
        ORDER BY person_id, normalized_alias, id LIMIT ${MAX_FAMILY_ROWS + 1}
      `;
  if (versions.length > MAX_FAMILY_ROWS || aliases.length > MAX_FAMILY_ROWS)
    fail(
      "selection_too_large",
      "selected People identity history exceeds the supported bound",
    );
  const aliasRecords = aliases.map(personAliasRecord);
  const fieldSources = (await rowsFor(tx, "person_field_sources", ids))
    .map(fieldSourceRecord)
    .filter(
      (row) => includePrivateContacts || row.fieldName !== "contact_channels",
    );
  const candidates = await rowsFor(
    tx,
    "person_merge_candidates",
    ids,
    "left_person_id",
  );
  const rightCandidates = await rowsFor(
    tx,
    "person_merge_candidates",
    ids,
    "right_person_id",
  );
  const candidateRows = [...candidates, ...rightCandidates]
    .map(snakeToCamelRow)
    .filter(
      (row, index, all) =>
        all.findIndex((entry) => entry.id === row.id) === index,
    )
    .map((row) => ({
      ...row,
      leftPersonId: String(row.leftPersonId),
      rightPersonId: String(row.rightPersonId),
      evidence: row.evidence ?? [],
      decidedAt: row.decidedAt ?? null,
    }));
  const candidateIds = candidateRows.map((row) => row.id);
  const decisions = (
    await rowsFor(tx, "person_identity_decisions", candidateIds, "candidate_id")
  ).map(snakeToCamelRow);
  const interactionRows = (await rowsFor(tx, "person_interactions", ids)).map(
    (row) => interactionRecord(row),
  );
  const interactionIds = interactionRows.map((row) => row.id);
  const interactionVersions = (
    await rowsFor(
      tx,
      "person_interaction_versions",
      interactionIds,
      "interaction_id",
    )
  ).map((row) => interactionRecord(row, true));
  const interactionSources = (
    await rowsFor(
      tx,
      "person_interaction_sources",
      interactionIds,
      "interaction_id",
    )
  ).map(snakeToCamelRow);
  const relationships = (await rowsFor(tx, "person_relationships", ids)).map(
    snakeToCamelRow,
  );
  const relationshipIds = relationships.map((row) => row.id);
  const relationshipRemovals = (
    await rowsFor(
      tx,
      "person_relationship_removals",
      relationshipIds,
      "relationship_id",
    )
  ).map(snakeToCamelRow);
  const followUpActions = (
    await rowsFor(tx, "person_follow_up_actions", ids)
  ).map(snakeToCamelRow);

  const quests = await readQuestParents(
    tx,
    relationships.map((row) => row.questId),
  );
  const milestones = await requiredRecords(
    tx,
    "project_milestones",
    distinctIds(quests.map((row) => row.milestoneId)),
  );
  const projects = await requiredRecords(
    tx,
    "projects",
    distinctIds([
      ...relationships.map((row) => row.projectId),
      ...quests.map((row) => row.projectId),
      ...milestones.map((row) => row.projectId),
    ]),
  );
  const contentIds = distinctIds([
    ...relationships.map((row) => row.libraryItemId),
    ...[
      ...aliasRecords,
      ...fieldSources,
      ...interactionRows,
      ...interactionVersions,
      ...interactionSources,
      ...quests,
    ].map((row) => row.sourceItemId),
  ]);
  const contentItems = await requiredRecords(tx, "content_items", contentIds);
  const { attachments, assets } = await readAttachedAssets(tx, contentIds);
  const galleryOccurrences = (
    await rowsFor(
      tx,
      "content_item_gallery_occurrences",
      contentIds,
      "content_item_id",
    )
  ).map(snakeToCamelRow);

  const bundle = encodePeopleProfile({
    personIds: ids,
    people: people.map((row) => personRecord(row, includePrivateContacts)),
    personAliases: aliasRecords,
    personVersions: versions.map((row) =>
      personVersionRecord(row, includePrivateContacts),
    ),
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
    milestones,
    quests,
    attachments,
    galleryOccurrences,
  });
  return { bundle, assets };
}

export async function readSelectedPeopleProfile(sql, personIds, options) {
  return (await readSelectedPeopleGraph(sql, personIds, options)).bundle;
}
