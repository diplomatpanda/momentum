import { getDb, newEntityId } from "./client";
import { isItemId } from "./http";
import type { PersonContactChannel, PersonMatchEvidence } from "./schema";
export type { PersonContactChannel } from "./schema";

export const PERSON_DECISION_STATUSES = [
  "keep_separate",
  "approval_for_later_merge",
] as const;
export type PersonDecisionStatus = (typeof PERSON_DECISION_STATUSES)[number];

export class PersonInputError extends Error {
  readonly status = 400;
}

export type PersonProvenanceInput = {
  fieldName:
    "display_name" | "alias" | "organization" | "contact_channels" | "notes";
  fieldKey?: string | null;
  sourceItemId: string;
  sourceItemVersion?: number | null;
  sourceLocator?: string | null;
};

export type CreatePersonInput = {
  ownerKey?: string;
  requestId: string;
  displayName: string;
  aliases?: string[];
  organization?: string | null;
  contactChannels?: PersonContactChannel[];
  notes?: string;
  provenance?: PersonProvenanceInput[];
};

export type UpdatePersonInput = {
  ownerKey?: string;
  version: number;
  displayName?: string;
  aliases?: string[];
  organization?: string | null;
  contactChannels?: PersonContactChannel[];
  notes?: string;
  provenance?: PersonProvenanceInput[];
};

type PersonRow = Record<string, unknown>;
type AliasRow = Record<string, unknown>;
type SourceRow = Record<string, unknown>;

export type PersonView = {
  id: string;
  ownerKey: string;
  requestId: string;
  displayName: string;
  organization: string | null;
  contactChannels: PersonContactChannel[];
  notes: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  /** Earliest still-pending follow-up, when one exists. */
  nextFollowUpOn?: string | null;
  aliases: Array<{
    id: string;
    alias: string;
    normalizedAlias: string;
    sourceItemId: string | null;
    sourceItemVersion: number | null;
  }>;
  provenance: Array<{
    id: string;
    fieldName: string;
    fieldKey: string | null;
    sourceItemId: string;
    sourceItemVersion: number | null;
    sourceLocator: string | null;
  }>;
};

export type PersonCandidateView = {
  id: string;
  leftPersonId: string;
  rightPersonId: string;
  leftDisplayName: string;
  rightDisplayName: string;
  evidence: PersonMatchEvidence[];
  status: "pending" | PersonDecisionStatus;
  version: number;
  decidedAt: string | null;
};

function mapCandidate(row: Record<string, unknown>): PersonCandidateView {
  return {
    id: String(row.id),
    leftPersonId: String(row.left_person_id),
    rightPersonId: String(row.right_person_id),
    leftDisplayName: String(row.left_display_name ?? ""),
    rightDisplayName: String(row.right_display_name ?? ""),
    evidence: (jsonValue(row.evidence) as PersonMatchEvidence[]) ?? [],
    status: String(row.status) as PersonCandidateView["status"],
    version: Number(row.version),
    decidedAt: row.decided_at ? date(row.decided_at) : null,
  };
}

export function normalizePersonText(value: string) {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

function cleanText(value: string | null | undefined) {
  return value?.normalize("NFKC").trim() ?? "";
}

function date(value: unknown) {
  return value instanceof Date ? value.toISOString() : String(value);
}

function jsonValue(value: unknown): unknown {
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return value;
    }
  }
  return value;
}

function channels(value: unknown): PersonContactChannel[] {
  const parsed = jsonValue(value);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is PersonContactChannel =>
    Boolean(
      item &&
      typeof item === "object" &&
      typeof item.kind === "string" &&
      typeof item.value === "string",
    ),
  );
}

function canonicalProvenance(
  values: PersonProvenanceInput[] | PersonView["provenance"] | undefined,
) {
  const seen = new Set<string>();
  return (values ?? [])
    .map((source) => ({
      fieldName: source.fieldName,
      fieldKey: source.fieldKey ?? null,
      sourceItemId: source.sourceItemId,
      sourceItemVersion: source.sourceItemVersion ?? null,
      sourceLocator: source.sourceLocator ?? null,
    }))
    .filter((source) => {
      const key = `${source.fieldName}\u001f${source.fieldKey ?? ""}\u001f${source.sourceItemId}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((left, right) =>
      JSON.stringify(left).localeCompare(JSON.stringify(right)),
    );
}

export function buildPersonMatchEvidence(
  left: {
    normalizedDisplayName: string;
    aliases: string[];
  },
  right: {
    normalizedDisplayName: string;
    aliases: string[];
  },
): PersonMatchEvidence[] {
  const fields = (display: string, aliases: string[]) => {
    const values = new Map<string, string[]>();
    if (display) values.set(display, ["display_name"]);
    for (const alias of aliases) {
      if (!alias) continue;
      const current = values.get(alias) ?? [];
      if (!current.includes("alias")) current.push("alias");
      values.set(alias, current);
    }
    return values;
  };
  const leftFields = fields(left.normalizedDisplayName, left.aliases);
  const rightFields = fields(right.normalizedDisplayName, right.aliases);
  return [...leftFields.keys()]
    .filter((value) => rightFields.has(value))
    .sort()
    .map((normalizedValue) => ({
      normalizedValue,
      leftFields: [...(leftFields.get(normalizedValue) ?? [])].sort(),
      rightFields: [...(rightFields.get(normalizedValue) ?? [])].sort(),
    }));
}

function mapPerson(
  row: PersonRow,
  aliases: AliasRow[],
  provenance: SourceRow[],
): PersonView {
  return {
    id: String(row.id),
    ownerKey: String(row.owner_key),
    requestId: String(row.request_id),
    displayName: String(row.display_name),
    organization: row.organization === null ? null : String(row.organization),
    contactChannels: channels(row.contact_channels),
    notes: String(row.notes ?? ""),
    version: Number(row.version),
    createdAt: date(row.created_at),
    updatedAt: date(row.updated_at),
    aliases: aliases.map((alias) => ({
      id: String(alias.id),
      alias: String(alias.alias),
      normalizedAlias: String(alias.normalized_alias),
      sourceItemId: alias.source_item_id ? String(alias.source_item_id) : null,
      sourceItemVersion:
        alias.source_item_version === null
          ? null
          : Number(alias.source_item_version),
    })),
    provenance: provenance.map((source) => ({
      id: String(source.id),
      fieldName: String(source.field_name),
      fieldKey: source.field_key === null ? null : String(source.field_key),
      sourceItemId: String(source.source_item_id),
      sourceItemVersion:
        source.source_item_version === null
          ? null
          : Number(source.source_item_version),
      sourceLocator:
        source.source_locator === null ? null : String(source.source_locator),
    })),
  };
}

async function readPerson(
  tx: ReturnType<typeof getDb>["sql"],
  id: string,
  ownerKey: string,
) {
  const [row] =
    await tx`SELECT * FROM people WHERE id=${id} AND owner_key=${ownerKey}`;
  if (!row) return null;
  const [aliases, provenance] = await Promise.all([
    tx`SELECT * FROM person_aliases WHERE person_id=${id} AND owner_key=${ownerKey} ORDER BY normalized_alias, id`,
    tx`SELECT * FROM person_field_sources WHERE person_id=${id} AND owner_key=${ownerKey} ORDER BY field_name, field_key NULLS FIRST, source_item_id, id`,
  ]);
  return mapPerson(row, aliases, provenance);
}

async function requireSource(
  tx: ReturnType<typeof getDb>["sql"],
  ownerKey: string,
  source: Pick<PersonProvenanceInput, "sourceItemId" | "sourceItemVersion">,
) {
  const [row] =
    await tx`SELECT id,version FROM content_items WHERE id=${source.sourceItemId} AND owner_key=${ownerKey} AND kind <> 'Review'`;
  if (!row)
    throw new PersonInputError(
      "A provenance source is not in this owner's Library.",
    );
  if (
    source.sourceItemVersion !== undefined &&
    source.sourceItemVersion !== null &&
    (!Number.isInteger(source.sourceItemVersion) ||
      source.sourceItemVersion < 1 ||
      Number(row.version) !== source.sourceItemVersion)
  )
    throw new PersonInputError(
      "The provenance source version does not match the Library item.",
    );
}

async function addProvenance(
  tx: ReturnType<typeof getDb>["sql"],
  personId: string,
  ownerKey: string,
  provenance: PersonProvenanceInput[] | undefined,
) {
  if (!provenance?.length) return;
  const seen = new Set<string>();
  for (const source of provenance) {
    const sourceItemId = source.sourceItemId;
    const key = `${source.fieldName}\u001f${source.fieldKey ?? ""}\u001f${sourceItemId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    await requireSource(tx, ownerKey, source);
    await tx`
      INSERT INTO person_field_sources
        (id, owner_key, person_id, field_name, field_key, source_item_id, source_item_version, source_locator, created_at)
      VALUES
        (${crypto.randomUUID()}, ${ownerKey}, ${personId}, ${source.fieldName}, ${source.fieldKey ?? null}, ${sourceItemId}, ${source.sourceItemVersion ?? null}, ${source.sourceLocator ?? null}, ${new Date().toISOString()})
      ON CONFLICT (person_id, field_name, field_key, source_item_id) DO NOTHING
    `;
  }
}

async function addAliases(
  tx: ReturnType<typeof getDb>["sql"],
  personId: string,
  ownerKey: string,
  aliases: string[],
  sourceByAlias: Map<string, PersonProvenanceInput>,
) {
  const seen = new Set<string>();
  for (const value of aliases) {
    const alias = cleanText(value);
    const normalizedAlias = normalizePersonText(alias);
    if (!normalizedAlias || seen.has(normalizedAlias)) continue;
    seen.add(normalizedAlias);
    const source = sourceByAlias.get(normalizedAlias);
    if (source) await requireSource(tx, ownerKey, source);
    const [existing] = await tx`
      SELECT id FROM person_aliases
      WHERE person_id=${personId} AND owner_key=${ownerKey} AND normalized_alias=${normalizedAlias}
    `;
    if (existing) {
      if (source)
        await tx`
          UPDATE person_aliases
          SET alias=${alias}, source_item_id=${source.sourceItemId}, source_item_version=${source.sourceItemVersion ?? null}
          WHERE id=${String(existing.id)}
        `;
    } else {
      await tx`
        INSERT INTO person_aliases
          (id, owner_key, person_id, alias, normalized_alias, source_item_id, source_item_version, created_at)
        VALUES
          (${crypto.randomUUID()}, ${ownerKey}, ${personId}, ${alias}, ${normalizedAlias}, ${source?.sourceItemId ?? null}, ${source?.sourceItemVersion ?? null}, ${new Date().toISOString()})
      `;
    }
  }
}

async function replaceAliases(
  tx: ReturnType<typeof getDb>["sql"],
  personId: string,
  ownerKey: string,
  aliases: string[],
  sourceByAlias: Map<string, PersonProvenanceInput>,
) {
  const desired = new Set(aliases.map(normalizePersonText).filter(Boolean));
  const existing = await tx`
    SELECT id,normalized_alias FROM person_aliases
    WHERE person_id=${personId} AND owner_key=${ownerKey}
  `;
  for (const row of existing) {
    if (!desired.has(String(row.normalized_alias)))
      await tx`DELETE FROM person_aliases WHERE id=${String(row.id)}`;
  }
  await addAliases(tx, personId, ownerKey, aliases, sourceByAlias);
}

async function savePersonVersion(
  tx: ReturnType<typeof getDb>["sql"],
  person: PersonView,
) {
  await tx`
    INSERT INTO person_versions
      (id, owner_key, person_id, version, display_name, normalized_display_name, organization, contact_channels, notes, aliases, recorded_at)
    VALUES
      (${crypto.randomUUID()}, ${person.ownerKey}, ${person.id}, ${person.version}, ${person.displayName}, ${normalizePersonText(person.displayName)}, ${person.organization}, ${JSON.stringify(person.contactChannels)}, ${person.notes}, ${JSON.stringify(person.aliases.map((alias) => alias.alias))}, ${person.updatedAt})
    ON CONFLICT (person_id, version) DO NOTHING
  `;
}

async function reconcileCandidates(
  tx: ReturnType<typeof getDb>["sql"],
  ownerKey: string,
) {
  const peopleRows =
    await tx`SELECT id, display_name, normalized_display_name FROM people WHERE owner_key=${ownerKey} ORDER BY id`;
  const aliases =
    await tx`SELECT person_id, normalized_alias FROM person_aliases WHERE owner_key=${ownerKey} ORDER BY person_id, normalized_alias, id`;
  const aliasesByPerson = new Map<string, string[]>();
  for (const alias of aliases) {
    const id = String(alias.person_id);
    aliasesByPerson.set(id, [
      ...(aliasesByPerson.get(id) ?? []),
      String(alias.normalized_alias),
    ]);
  }
  const now = new Date().toISOString();
  for (let leftIndex = 0; leftIndex < peopleRows.length; leftIndex += 1) {
    for (
      let rightIndex = leftIndex + 1;
      rightIndex < peopleRows.length;
      rightIndex += 1
    ) {
      const left = peopleRows[leftIndex];
      const right = peopleRows[rightIndex];
      const leftPersonId = String(left.id);
      const rightPersonId = String(right.id);
      const evidence = buildPersonMatchEvidence(
        {
          normalizedDisplayName: String(left.normalized_display_name),
          aliases: aliasesByPerson.get(leftPersonId) ?? [],
        },
        {
          normalizedDisplayName: String(right.normalized_display_name),
          aliases: aliasesByPerson.get(rightPersonId) ?? [],
        },
      );
      const [existing] =
        await tx`SELECT id, evidence, version FROM person_merge_candidates WHERE owner_key=${ownerKey} AND left_person_id=${leftPersonId} AND right_person_id=${rightPersonId}`;
      if (!evidence.length) {
        if (existing) {
          const [current] = await tx`
            SELECT status FROM person_merge_candidates WHERE id=${String(existing.id)}
          `;
          // A pending row has no decision history and is safe to retire. A
          // decided row remains as the durable identity decision record.
          if (String(current?.status) === "pending")
            await tx`DELETE FROM person_merge_candidates WHERE id=${String(existing.id)}`;
          else if (
            Array.isArray(jsonValue(existing.evidence)) &&
            (jsonValue(existing.evidence) as unknown[]).length > 0
          )
            await tx`
              UPDATE person_merge_candidates
              SET evidence='[]'::jsonb, version=version+1, updated_at=${now}
              WHERE id=${String(existing.id)}
            `;
        }
        continue;
      }
      if (!existing) {
        await tx`
          INSERT INTO person_merge_candidates
            (id, owner_key, left_person_id, right_person_id, evidence, status, version, created_at, updated_at)
          VALUES
            (${crypto.randomUUID()}, ${ownerKey}, ${leftPersonId}, ${rightPersonId}, ${JSON.stringify(evidence)}, 'pending', 1, ${now}, ${now})
        `;
      } else if (
        JSON.stringify(jsonValue(existing.evidence)) !==
        JSON.stringify(evidence)
      ) {
        await tx`
          UPDATE person_merge_candidates
          SET evidence=${JSON.stringify(evidence)}, version=version+1, updated_at=${now}
          WHERE id=${String(existing.id)}
        `;
      }
    }
  }
}

export async function createPerson(input: CreatePersonInput) {
  const ownerKey = input.ownerKey ?? "local";
  const displayName = cleanText(input.displayName);
  const normalizedDisplayName = normalizePersonText(displayName);
  if (!normalizedDisplayName) throw new Error("Display name is required.");
  const aliases = input.aliases ?? [];
  const organization =
    input.organization === undefined || input.organization === null
      ? null
      : cleanText(input.organization);
  const contactChannels = input.contactChannels ?? [];
  const notes = cleanText(input.notes);
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const [existing] =
      await tx`SELECT * FROM people WHERE request_id=${input.requestId} AND owner_key=${ownerKey}`;
    if (existing) {
      const existingView = await readPerson(tx, String(existing.id), ownerKey);
      const same =
        existingView &&
        existingView.displayName === displayName &&
        existingView.organization === organization &&
        existingView.notes === notes &&
        JSON.stringify(existingView.contactChannels) ===
          JSON.stringify(contactChannels) &&
        JSON.stringify(
          existingView.aliases.map((alias) => alias.normalizedAlias).sort(),
        ) ===
          JSON.stringify(
            aliases.map(normalizePersonText).filter(Boolean).sort(),
          ) &&
        JSON.stringify(canonicalProvenance(existingView.provenance)) ===
          JSON.stringify(canonicalProvenance(input.provenance));
      return same ? { person: existingView, created: false } : null;
    }
    const id = newEntityId("person", input.requestId);
    const now = new Date().toISOString();
    await tx`
      INSERT INTO people
        (id, owner_key, request_id, display_name, normalized_display_name, organization, contact_channels, notes, version, created_at, updated_at)
      VALUES
        (${id}, ${ownerKey}, ${input.requestId}, ${displayName}, ${normalizedDisplayName}, ${organization || null}, ${JSON.stringify(contactChannels)}, ${notes}, 1, ${now}, ${now})
    `;
    const sourceByAlias = new Map<string, PersonProvenanceInput>();
    for (const source of input.provenance ?? []) {
      if (source.fieldName === "alias" && source.fieldKey)
        sourceByAlias.set(normalizePersonText(source.fieldKey), source);
    }
    await addAliases(tx, id, ownerKey, aliases, sourceByAlias);
    await addProvenance(tx, id, ownerKey, input.provenance);
    const person = await readPerson(tx, id, ownerKey);
    if (!person) throw new Error("Person could not be created.");
    await savePersonVersion(tx, person);
    await reconcileCandidates(tx, ownerKey);
    return { person, created: true };
  });
}

export async function listPeople(ownerKey = "local") {
  const { sql } = getDb();
  const rows =
    await sql`SELECT id FROM people WHERE owner_key=${ownerKey} ORDER BY updated_at DESC, id`;
  const followUps = await sql<{ person_id: string; follow_up_on: string }[]>`
    SELECT DISTINCT ON (person_id) person_id, follow_up_on
      FROM person_interactions
     WHERE owner_key=${ownerKey}
       AND follow_up_status IN ('pending', 'snoozed')
       AND follow_up_on IS NOT NULL
     ORDER BY person_id, follow_up_on, id
  `;
  const nextByPerson = new Map(
    followUps.map((followUp) => [
      String(followUp.person_id),
      String(followUp.follow_up_on),
    ]),
  );
  const people: PersonView[] = [];
  for (const row of rows) {
    const person = await readPerson(sql, String(row.id), ownerKey);
    if (person)
      people.push({
        ...person,
        nextFollowUpOn: nextByPerson.get(person.id) ?? null,
      });
  }
  return people;
}

export type PersonOption = { id: string; displayName: string };

/** Minimal owner-scoped selector data; never includes contact fields. */
export async function listPersonOptions(ownerKey = "local") {
  const { sql } = getDb();
  const rows = await sql<{ id: string; display_name: string }[]>`
    SELECT id, display_name
      FROM people
     WHERE owner_key=${ownerKey}
     ORDER BY normalized_display_name, id
  `;
  return rows.map((row) => ({
    id: String(row.id),
    displayName: String(row.display_name),
  }));
}

export async function getPerson(id: string, ownerKey = "local") {
  return readPerson(getDb().sql, id, ownerKey);
}

const MAX_PERSON_SEARCH_IDS = 12;
const MAX_PEOPLE_SEARCH_QUERY = 200;

export type SelectedPersonSearchResult = PersonOption & {
  organization: string | null;
  contactChannels?: PersonContactChannel[];
};

export async function searchSelectedPeople(
  input: unknown,
): Promise<SelectedPersonSearchResult[]> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new PersonInputError("Choose people to search.");
  const { personIds, query, includeContacts } = input as Record<
    string,
    unknown
  >;
  if (
    Object.keys(input).length !== 3 ||
    !Array.isArray(personIds) ||
    personIds.length < 1 ||
    personIds.length > MAX_PERSON_SEARCH_IDS ||
    new Set(personIds).size !== personIds.length ||
    !personIds.every(
      (id): id is string => isItemId(id) && id === id.toLowerCase(),
    ) ||
    typeof query !== "string" ||
    /\p{Cc}/u.test(query) ||
    !query.trim() ||
    query.trim().length > MAX_PEOPLE_SEARCH_QUERY ||
    typeof includeContacts !== "boolean"
  ) {
    throw new PersonInputError(
      "Choose up to 12 people and enter a search term.",
    );
  }

  const term = normalizePersonText(query);
  const { sql } = getDb();
  const identityMatches = sql`(
    strpos(p.normalized_display_name, ${term}) > 0
    OR strpos(lower(p.organization), ${term}) > 0
    OR EXISTS (
      SELECT 1 FROM person_aliases a
      WHERE a.person_id = p.id AND a.owner_key = p.owner_key
        AND strpos(a.normalized_alias, ${term}) > 0
    )
  )`;
  const contactColumns = includeContacts
    ? sql`, p.contact_channels, ${identityMatches} AS identity_matches`
    : sql``;
  const identityFilter = includeContacts ? sql`` : sql`AND ${identityMatches}`;
  const matches = await sql<
    {
      id: string;
      display_name: string;
      organization: string | null;
      contact_channels?: unknown;
      identity_matches?: boolean | null;
    }[]
  >`
    SELECT p.id, p.display_name, p.organization ${contactColumns}
    FROM people p
    WHERE p.owner_key = 'local' AND p.id = ANY(${personIds}::uuid[])
      ${identityFilter}
    ORDER BY p.normalized_display_name, p.id
  `;
  return matches.flatMap<SelectedPersonSearchResult>((row) => {
    const identity = {
      id: row.id,
      displayName: row.display_name,
      organization: row.organization,
    };
    if (!includeContacts) return [identity];
    // The existing People reader handles both array and string-encoded
    // contact JSON. Only explicitly selected local rows reached this branch.
    const contactChannels = channels(row.contact_channels).map(
      ({ kind, value, label }) => ({
        kind,
        value,
        ...(typeof label === "string" ? { label } : {}),
      }),
    );
    const matchesContact = contactChannels.some(
      ({ value, label }) =>
        normalizePersonText(value).includes(term) ||
        (label !== undefined && normalizePersonText(label).includes(term)),
    );
    return row.identity_matches || matchesContact
      ? [{ ...identity, contactChannels }]
      : [];
  });
}

export async function updatePerson(id: string, input: UpdatePersonInput) {
  const ownerKey = input.ownerKey ?? "local";
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const [row] =
      await tx`SELECT * FROM people WHERE id=${id} AND owner_key=${ownerKey} FOR UPDATE`;
    if (!row) return null;
    const current = await readPerson(tx, id, ownerKey);
    if (!current) return null;
    if (current.version !== input.version)
      return { person: current, conflict: true as const };
    const displayName =
      input.displayName === undefined
        ? current.displayName
        : cleanText(input.displayName);
    const normalizedDisplayName = normalizePersonText(displayName);
    if (!normalizedDisplayName) throw new Error("Display name is required.");
    const organization =
      input.organization === undefined
        ? current.organization
        : input.organization === null
          ? null
          : cleanText(input.organization);
    const contactChannels = input.contactChannels ?? current.contactChannels;
    const notes =
      input.notes === undefined ? current.notes : cleanText(input.notes);
    const changed =
      displayName !== current.displayName ||
      organization !== current.organization ||
      notes !== current.notes ||
      JSON.stringify(contactChannels) !==
        JSON.stringify(current.contactChannels) ||
      input.aliases !== undefined;
    if (!changed) return { person: current, conflict: false as const };
    const now = new Date().toISOString();
    await tx`
      UPDATE people
      SET display_name=${displayName}, normalized_display_name=${normalizedDisplayName}, organization=${organization}, contact_channels=${JSON.stringify(contactChannels)}, notes=${notes}, version=version+1, updated_at=${now}
      WHERE id=${id} AND owner_key=${ownerKey} AND version=${input.version}
    `;
    if (input.aliases !== undefined) {
      const sourceByAlias = new Map<string, PersonProvenanceInput>();
      for (const source of input.provenance ?? []) {
        if (source.fieldName === "alias" && source.fieldKey)
          sourceByAlias.set(normalizePersonText(source.fieldKey), source);
      }
      await replaceAliases(tx, id, ownerKey, input.aliases, sourceByAlias);
    }
    await addProvenance(tx, id, ownerKey, input.provenance);
    const next = await readPerson(tx, id, ownerKey);
    if (!next) throw new Error("Person could not be updated.");
    await savePersonVersion(tx, next);
    await reconcileCandidates(tx, ownerKey);
    return { person: next, conflict: false as const };
  });
}

export async function listPersonCandidates(ownerKey = "local") {
  const { sql } = getDb();
  const rows = await sql`
    SELECT c.*, lp.display_name AS left_display_name, rp.display_name AS right_display_name
    FROM person_merge_candidates c
    JOIN people lp ON lp.id=c.left_person_id AND lp.owner_key=c.owner_key
    JOIN people rp ON rp.id=c.right_person_id AND rp.owner_key=c.owner_key
    WHERE c.owner_key=${ownerKey}
    ORDER BY c.left_person_id, c.right_person_id
  `;
  return rows.map(mapCandidate);
}

export async function decidePersonCandidate(input: {
  ownerKey?: string;
  candidateId: string;
  requestId: string;
  version: number;
  decision: PersonDecisionStatus;
}) {
  const ownerKey = input.ownerKey ?? "local";
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const [already] = await tx`
        SELECT candidate_id,to_status,candidate_version
        FROM person_identity_decisions
        WHERE request_id=${input.requestId} AND owner_key=${ownerKey}
      `;
    if (already) {
      const [candidate] = await tx`
        SELECT c.*, lp.display_name AS left_display_name, rp.display_name AS right_display_name
        FROM person_merge_candidates c
        JOIN people lp ON lp.id=c.left_person_id AND lp.owner_key=c.owner_key
        JOIN people rp ON rp.id=c.right_person_id AND rp.owner_key=c.owner_key
        WHERE c.id=${String(already.candidate_id)} AND c.owner_key=${ownerKey}
      `;
      if (!candidate) return null;
      const sameRequest =
        String(already.candidate_id) === input.candidateId &&
        String(already.to_status) === input.decision &&
        Number(already.candidate_version) === input.version + 1;
      return {
        conflict: !sameRequest,
        candidate: mapCandidate(candidate),
      } as const;
    }
    const [candidate] =
      await tx`SELECT * FROM person_merge_candidates WHERE id=${input.candidateId} AND owner_key=${ownerKey} FOR UPDATE`;
    if (!candidate) return null;
    if (Number(candidate.version) !== input.version)
      return { conflict: true as const, candidate: mapCandidate(candidate) };
    const now = new Date().toISOString();
    const nextVersion = Number(candidate.version) + 1;
    await tx`
      UPDATE person_merge_candidates
      SET status=${input.decision}, version=${nextVersion}, decided_at=${now}, updated_at=${now}
      WHERE id=${input.candidateId} AND owner_key=${ownerKey} AND version=${input.version}
    `;
    await tx`
      INSERT INTO person_identity_decisions
        (id, owner_key, candidate_id, request_id, from_status, to_status, candidate_version, decided_at)
      VALUES
        (${crypto.randomUUID()}, ${ownerKey}, ${input.candidateId}, ${input.requestId}, ${String(candidate.status)}, ${input.decision}, ${nextVersion}, ${now})
    `;
    const [updated] = await tx`
      SELECT c.*, lp.display_name AS left_display_name, rp.display_name AS right_display_name
      FROM person_merge_candidates c
      JOIN people lp ON lp.id=c.left_person_id AND lp.owner_key=c.owner_key
      JOIN people rp ON rp.id=c.right_person_id AND rp.owner_key=c.owner_key
      WHERE c.id=${input.candidateId} AND c.owner_key=${ownerKey}
    `;
    return updated
      ? { conflict: false as const, candidate: mapCandidate(updated) }
      : null;
  });
}
