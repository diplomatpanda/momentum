import { createHash } from "node:crypto";
import { getDb } from "./client";

const PROVENANCE_FIELDS = new Set([
  "occurred_at",
  "summary",
  "channel",
  "follow_up_on",
  "source_item_id",
]);

type SqlClient = ReturnType<typeof getDb>["sql"];
type SourcePair = { id: string | null; version: number | null };
type NormalizedProvenance = {
  fieldName: InteractionProvenanceInput["fieldName"];
  fieldKey: string;
  sourceItemId: string;
  sourceItemVersion: number;
  sourceLocator: string;
  importBatchKey: string | null;
};

export class InteractionInputError extends Error {
  readonly status = 400;
}

export class InteractionConflictError extends Error {
  readonly status = 409;
}

export type InteractionProvenanceInput = {
  fieldName:
    "occurred_at" | "summary" | "channel" | "follow_up_on" | "source_item_id";
  fieldKey?: string | null;
  sourceItemId: string;
  sourceItemVersion: number;
  sourceLocator?: string;
  importBatchKey?: string | null;
};

export type CreateInteractionInput = {
  ownerKey?: string;
  requestId: string;
  personId: string;
  occurredAt: string;
  summary: string;
  channel: string;
  followUpOn?: string | null;
  sourceItemId?: string | null;
  sourceItemVersion?: number | null;
  provenance?: InteractionProvenanceInput[];
};

export type UpdateInteractionInput = {
  ownerKey?: string;
  version: number;
  occurredAt?: string;
  summary?: string;
  channel?: string;
  followUpOn?: string | null;
  sourceItemId?: string | null;
  sourceItemVersion?: number | null;
  provenance?: InteractionProvenanceInput[];
};

export type InteractionView = {
  id: string;
  ownerKey: string;
  requestId: string;
  personId: string;
  occurredAt: string;
  summary: string;
  channel: string;
  followUpOn: string | null;
  followUpStatus: "none" | "pending" | "snoozed" | "completed";
  followUpSnoozedUntil: string | null;
  followUpCompletedAt: string | null;
  sourceItemId: string | null;
  sourceItemVersion: number | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  provenance: InteractionProvenanceView[];
};

export type InteractionProvenanceView = {
  id: string;
  fieldName: string;
  fieldKey: string;
  sourceItemId: string;
  sourceItemVersion: number;
  sourceLocator: string;
  importBatchKey: string | null;
  recordedAt: string;
};

export type RelationshipTargetKind = "library" | "project" | "quest";

export type CreateRelationshipInput = {
  ownerKey?: string;
  requestId: string;
  personId: string;
  targetKind: RelationshipTargetKind;
  targetId: string;
};

export type RelationshipView = {
  id: string;
  ownerKey: string;
  requestId: string;
  personId: string;
  targetKind: RelationshipTargetKind;
  targetId: string;
  targetTitle: string;
  targetStatus: string | null;
  targetState: string | null;
  version: number;
  removedAt: string | null;
  removedRequestId: string | null;
  createdAt: string;
  updatedAt: string;
};

function owner(inputOwner?: string) {
  if ((inputOwner ?? "local") !== "local")
    throw new InteractionInputError(
      "People interactions are local-owner only.",
    );
  return "local";
}

function iso(value: unknown, label: string) {
  if (typeof value !== "string" || !value.trim())
    throw new InteractionInputError(`${label} is required.`);
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()))
    throw new InteractionInputError(`${label} must be a valid date.`);
  return parsed.toISOString();
}

function dateOnly(value: string | null | undefined) {
  if (value === undefined || value === null || value === "") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match)
    throw new InteractionInputError("followUpOn must be an ISO date.");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  )
    throw new InteractionInputError("followUpOn must be an ISO date.");
  return value;
}

function text(value: string | undefined, label: string, max: number) {
  const cleaned = value?.normalize("NFKC").trim() ?? "";
  if (!cleaned || cleaned.length > max)
    throw new InteractionInputError(`${label} is invalid.`);
  return cleaned;
}

function sourcePair(
  input: {
    sourceItemId?: string | null;
    sourceItemVersion?: number | null;
  },
  required: boolean,
): SourcePair | undefined {
  const hasId = Object.hasOwn(input, "sourceItemId");
  const hasVersion = Object.hasOwn(input, "sourceItemVersion");
  if (required && (!hasId || !hasVersion))
    throw new InteractionInputError(
      "sourceItemId and sourceItemVersion must be supplied together.",
    );
  if (!hasId && !hasVersion) return undefined;
  if (hasId !== hasVersion)
    throw new InteractionInputError(
      "sourceItemId and sourceItemVersion must be supplied together.",
    );
  const sourceItemId = input.sourceItemId;
  const sourceItemVersion = input.sourceItemVersion;
  if (sourceItemId === null || sourceItemVersion === null) {
    if (input.sourceItemId !== null || input.sourceItemVersion !== null)
      throw new InteractionInputError(
        "sourceItemId and sourceItemVersion must be supplied together.",
      );
    return { id: null, version: null };
  }
  if (
    typeof sourceItemId !== "string" ||
    !sourceItemId.trim() ||
    typeof sourceItemVersion !== "number" ||
    !Number.isSafeInteger(sourceItemVersion) ||
    sourceItemVersion < 1
  )
    throw new InteractionInputError(
      "A source pair requires an item ID and positive version.",
    );
  return {
    id: sourceItemId,
    version: sourceItemVersion,
  };
}

function canonicalProvenance(
  values: InteractionProvenanceInput[] = [],
): NormalizedProvenance[] {
  const seen = new Set<string>();
  return values
    .map((source) => {
      if (!PROVENANCE_FIELDS.has(source.fieldName))
        throw new InteractionInputError("Unsupported provenance field.");
      const sourceItemVersion = source.sourceItemVersion;
      if (
        typeof sourceItemVersion !== "number" ||
        !Number.isSafeInteger(sourceItemVersion) ||
        sourceItemVersion < 1
      )
        throw new InteractionInputError(
          "Imported provenance requires a positive source version.",
        );
      if (
        typeof source.sourceItemId !== "string" ||
        !source.sourceItemId.trim()
      )
        throw new InteractionInputError(
          "Imported provenance requires a source item ID.",
        );
      const fieldKey = source.fieldKey?.normalize("NFKC").trim() ?? "";
      const sourceLocator = source.sourceLocator?.trim() ?? "";
      const importBatchKey = source.importBatchKey?.trim() || null;
      if (fieldKey.length > 200 || sourceLocator.length > 500)
        throw new InteractionInputError("Provenance evidence is too long.");
      return {
        fieldName: source.fieldName,
        fieldKey,
        sourceItemId: source.sourceItemId.toLowerCase(),
        sourceItemVersion,
        sourceLocator,
        importBatchKey,
      };
    })
    .filter((source) => {
      const key = [
        source.fieldName,
        source.fieldKey,
        source.sourceItemId,
        source.sourceItemVersion,
        source.sourceLocator,
        source.importBatchKey ?? "",
      ].join("\u001f");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function provenanceKey(source: {
  fieldName: string;
  fieldKey?: string | null;
  sourceItemId: string;
  sourceItemVersion: number;
  sourceLocator?: string | null;
  importBatchKey?: string | null;
}) {
  return [
    source.fieldName,
    source.fieldKey ?? "",
    source.sourceItemId,
    source.sourceItemVersion,
    source.sourceLocator ?? "",
    source.importBatchKey ?? "",
  ].join("\u001f");
}

function createPayloadHash(values: {
  ownerKey: string;
  personId: string;
  occurredAt: string;
  summary: string;
  channel: string;
  followUpOn: string | null;
  source: SourcePair;
  provenance: NormalizedProvenance[];
}) {
  const normalized = {
    ownerKey: values.ownerKey,
    personId: values.personId.toLowerCase(),
    occurredAt: values.occurredAt,
    summary: values.summary,
    channel: values.channel,
    followUpOn: values.followUpOn,
    sourceItemId: values.source.id?.toLowerCase() ?? null,
    sourceItemVersion: values.source.version,
    provenance: values.provenance.map((source) => provenanceKey(source)).sort(),
  };
  return createHash("sha256")
    .update(JSON.stringify(normalized), "utf8")
    .digest("hex");
}

function timestamp(value: unknown) {
  return value instanceof Date ? value.toISOString() : String(value);
}

async function requirePerson(
  tx: SqlClient,
  personId: string,
  ownerKey: string,
  lock = false,
) {
  const people = lock
    ? await tx`SELECT id FROM people WHERE id=${personId} AND owner_key=${ownerKey} FOR UPDATE`
    : await tx`SELECT id FROM people WHERE id=${personId} AND owner_key=${ownerKey}`;
  const [person] = people;
  if (!person)
    throw new InteractionInputError(
      "The person is not in this owner's records.",
    );
}

async function requireSource(
  tx: SqlClient,
  ownerKey: string,
  sourceItemId: string,
  sourceItemVersion: number,
) {
  const [source] = await tx`
    SELECT id,version FROM content_items
    WHERE id=${sourceItemId} AND owner_key=${ownerKey} AND kind <> 'Review'
  `;
  if (!source)
    throw new InteractionInputError(
      "The source item is not in this owner's Library.",
    );
  if (Number(source.version) !== sourceItemVersion)
    throw new InteractionConflictError("source_stale");
}

async function validateProvenance(
  tx: SqlClient,
  ownerKey: string,
  provenance: InteractionProvenanceInput[],
) {
  const canonical = canonicalProvenance(provenance);
  for (const source of canonical)
    await requireSource(
      tx,
      ownerKey,
      source.sourceItemId,
      source.sourceItemVersion,
    );
  return canonical;
}

function mapInteraction(
  row: Record<string, unknown>,
  provenance: Record<string, unknown>[],
): InteractionView {
  const followUpOn =
    row.follow_up_on === null ? null : String(row.follow_up_on);
  const followUpStatus =
    row.follow_up_status === undefined || row.follow_up_status === null
      ? followUpOn === null
        ? "none"
        : "pending"
      : String(row.follow_up_status);
  return {
    id: String(row.id),
    ownerKey: String(row.owner_key),
    requestId: String(row.request_id),
    personId: String(row.person_id),
    occurredAt: timestamp(row.occurred_at),
    summary: String(row.summary),
    channel: String(row.channel),
    followUpOn,
    followUpStatus: followUpStatus as InteractionView["followUpStatus"],
    followUpSnoozedUntil:
      row.follow_up_snoozed_until === null ||
      row.follow_up_snoozed_until === undefined
        ? null
        : String(row.follow_up_snoozed_until),
    followUpCompletedAt:
      row.follow_up_completed_at === null ||
      row.follow_up_completed_at === undefined
        ? null
        : new Date(String(row.follow_up_completed_at)).toISOString(),
    sourceItemId: row.source_item_id ? String(row.source_item_id) : null,
    sourceItemVersion:
      row.source_item_version === null ? null : Number(row.source_item_version),
    version: Number(row.version),
    createdAt: timestamp(row.created_at),
    updatedAt: timestamp(row.updated_at),
    provenance: provenance.map((source) => ({
      id: String(source.id),
      fieldName: String(source.field_name),
      fieldKey: String(source.field_key ?? ""),
      sourceItemId: String(source.source_item_id),
      sourceItemVersion: Number(source.source_item_version),
      sourceLocator: String(source.source_locator ?? ""),
      importBatchKey:
        source.import_batch_key === null
          ? null
          : String(source.import_batch_key),
      recordedAt: timestamp(source.recorded_at),
    })),
  };
}

async function readInteraction(
  tx: SqlClient,
  interactionId: string,
  ownerKey: string,
) {
  const [row] = await tx`
    SELECT * FROM person_interactions
    WHERE id=${interactionId} AND owner_key=${ownerKey}
  `;
  if (!row) return null;
  const provenance = await tx`
    SELECT * FROM person_interaction_sources
    WHERE interaction_id=${interactionId} AND owner_key=${ownerKey}
    ORDER BY recorded_at, id
  `;
  return mapInteraction(row, provenance);
}

async function writeSnapshot(
  tx: SqlClient,
  interaction: InteractionView,
  recordedAt: string,
  followUpSchemaActive = false,
) {
  if (followUpSchemaActive) {
    await tx`
    INSERT INTO person_interaction_versions
      (id, owner_key, interaction_id, version, occurred_at, summary, channel,
       follow_up_on, follow_up_status, follow_up_snoozed_until,
       follow_up_completed_at, source_item_id, source_item_version, recorded_at)
    VALUES
      (${crypto.randomUUID()}, ${interaction.ownerKey}, ${interaction.id},
       ${interaction.version}, ${interaction.occurredAt}, ${interaction.summary},
       ${interaction.channel}, ${interaction.followUpOn},
       ${interaction.followUpStatus}, ${interaction.followUpSnoozedUntil},
       ${interaction.followUpCompletedAt},
       ${interaction.sourceItemId}, ${interaction.sourceItemVersion}, ${recordedAt})
  `;
    return;
  }
  await tx`
    INSERT INTO person_interaction_versions
      (id, owner_key, interaction_id, version, occurred_at, summary, channel,
       follow_up_on, source_item_id, source_item_version, recorded_at)
    VALUES
      (${crypto.randomUUID()}, ${interaction.ownerKey}, ${interaction.id},
       ${interaction.version}, ${interaction.occurredAt}, ${interaction.summary},
       ${interaction.channel}, ${interaction.followUpOn}, ${interaction.sourceItemId},
       ${interaction.sourceItemVersion}, ${recordedAt})
  `;
}

async function appendProvenance(
  tx: SqlClient,
  interactionId: string,
  ownerKey: string,
  provenance: NormalizedProvenance[],
) {
  for (const source of provenance) {
    await tx`
      INSERT INTO person_interaction_sources
        (id, owner_key, interaction_id, field_name, field_key, source_item_id,
         source_item_version, source_locator, import_batch_key, recorded_at)
      VALUES
        (${crypto.randomUUID()}, ${ownerKey}, ${interactionId}, ${source.fieldName},
         ${source.fieldKey ?? ""}, ${source.sourceItemId},
         ${source.sourceItemVersion}, ${source.sourceLocator ?? ""},
         ${source.importBatchKey ?? null}, ${new Date().toISOString()})
      ON CONFLICT DO NOTHING
    `;
  }
}

export async function createInteraction(input: CreateInteractionInput) {
  const ownerKey = owner(input.ownerKey);
  const source = sourcePair(input, false) ?? { id: null, version: null };
  const occurredAt = iso(input.occurredAt, "occurredAt");
  const summary = text(input.summary, "summary", 10000);
  const channel = text(input.channel, "channel", 80);
  const followUpOn = dateOnly(input.followUpOn);
  const normalizedProvenance = canonicalProvenance(input.provenance ?? []);
  const requestPayloadHash = createPayloadHash({
    ownerKey,
    personId: input.personId,
    occurredAt,
    summary,
    channel,
    followUpOn,
    source,
    provenance: normalizedProvenance,
  });
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const followUpSchemaActive = Boolean(
      (
        await tx`SELECT 1 FROM schema_migrations WHERE id='0039_people_followups_privacy'`
      )[0],
    );
    if (followUpSchemaActive && followUpOn !== null)
      await tx.unsafe("SET LOCAL momentum.follow_up_writer='m25'");
    await requirePerson(tx, input.personId, ownerKey);
    const [existing] =
      await tx`SELECT id, request_payload_hash FROM person_interactions WHERE request_id=${input.requestId} AND owner_key=${ownerKey}`;
    if (existing) {
      const current = await readInteraction(tx, String(existing.id), ownerKey);
      if (
        current &&
        String(existing.request_payload_hash) === requestPayloadHash
      )
        return { interaction: current, created: false as const };
      throw new InteractionConflictError(
        "This request ID was already used for a different interaction.",
      );
    }
    if (source.id && source.version)
      await requireSource(tx, ownerKey, source.id, source.version);
    const provenance = await validateProvenance(
      tx,
      ownerKey,
      normalizedProvenance,
    );
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    if (followUpSchemaActive) {
      await tx`
      INSERT INTO person_interactions
        (id, owner_key, request_id, request_payload_hash, person_id, occurred_at,
         summary, channel, follow_up_on, follow_up_status,
         follow_up_snoozed_until, follow_up_completed_at,
         source_item_id, source_item_version, version, created_at, updated_at)
      VALUES
        (${id}, ${ownerKey}, ${input.requestId}, ${requestPayloadHash},
         ${input.personId}, ${occurredAt}, ${summary}, ${channel}, ${followUpOn},
         ${followUpOn === null ? "none" : "pending"}, NULL, NULL,
         ${source.id}, ${source.version}, 1, ${now}, ${now})
    `;
    } else {
      await tx`
      INSERT INTO person_interactions
        (id, owner_key, request_id, request_payload_hash, person_id, occurred_at,
         summary, channel, follow_up_on, source_item_id, source_item_version,
         version, created_at, updated_at)
      VALUES
        (${id}, ${ownerKey}, ${input.requestId}, ${requestPayloadHash},
         ${input.personId}, ${occurredAt}, ${summary}, ${channel}, ${followUpOn},
         ${source.id}, ${source.version}, 1, ${now}, ${now})
    `;
    }
    const current = await readInteraction(tx, id, ownerKey);
    if (!current) throw new Error("Interaction was not created.");
    await writeSnapshot(tx, current, now, followUpSchemaActive);
    await appendProvenance(tx, id, ownerKey, provenance);
    const created = await readInteraction(tx, id, ownerKey);
    if (!created) throw new Error("Interaction was not readable after create.");
    return { interaction: created, created: true as const };
  });
}

export async function getInteraction(
  interactionId: string,
  ownerKey = "local",
) {
  const key = owner(ownerKey);
  return readInteraction(getDb().sql, interactionId, key);
}

export async function listInteractions(personId: string, ownerKey = "local") {
  const key = owner(ownerKey);
  await requirePerson(getDb().sql, personId, key);
  const rows = await getDb().sql`
    SELECT id FROM person_interactions
    WHERE person_id=${personId} AND owner_key=${key}
    ORDER BY occurred_at DESC, id
  `;
  const values: InteractionView[] = [];
  for (const row of rows) {
    const value = await readInteraction(getDb().sql, String(row.id), key);
    if (value) values.push(value);
  }
  return values;
}

export async function updateInteraction(
  interactionId: string,
  input: UpdateInteractionInput,
) {
  const ownerKey = owner(input.ownerKey);
  if (!Number.isSafeInteger(input.version) || input.version < 1)
    throw new InteractionInputError(
      "A positive interaction version is required.",
    );
  const suppliedSource = sourcePair(input, false);
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const followUpSchemaActive = Boolean(
      (
        await tx`SELECT 1 FROM schema_migrations WHERE id='0039_people_followups_privacy'`
      )[0],
    );
    if (followUpSchemaActive)
      await tx.unsafe("SET LOCAL momentum.follow_up_writer='m25'");
    const [row] = await tx`
      SELECT * FROM person_interactions
      WHERE id=${interactionId} AND owner_key=${ownerKey}
      FOR UPDATE
    `;
    if (!row) return null;
    const current = await readInteraction(tx, interactionId, ownerKey);
    if (!current) return null;
    if (current.version !== input.version)
      return { interaction: current, conflict: true as const };
    const source = suppliedSource ?? {
      id: current.sourceItemId,
      version: current.sourceItemVersion,
    };
    if (source.id && source.version)
      await requireSource(tx, ownerKey, source.id, source.version);
    const occurredAt =
      input.occurredAt === undefined
        ? current.occurredAt
        : iso(input.occurredAt, "occurredAt");
    const summary =
      input.summary === undefined
        ? current.summary
        : text(input.summary, "summary", 10000);
    const channel =
      input.channel === undefined
        ? current.channel
        : text(input.channel, "channel", 80);
    const followUpOn =
      input.followUpOn === undefined
        ? current.followUpOn
        : dateOnly(input.followUpOn);
    if (
      followUpSchemaActive &&
      input.followUpOn !== undefined &&
      followUpOn !== current.followUpOn
    )
      throw new InteractionInputError(
        "Use the follow-up action endpoint to change follow-up dates.",
      );
    const provenance = await validateProvenance(
      tx,
      ownerKey,
      input.provenance ?? [],
    );
    const currentKeys = new Set(current.provenance.map(provenanceKey));
    const provenanceChanged = provenance.some(
      (entry) => !currentKeys.has(provenanceKey(entry)),
    );
    const changed =
      occurredAt !== current.occurredAt ||
      summary !== current.summary ||
      channel !== current.channel ||
      followUpOn !== current.followUpOn ||
      source.id !== current.sourceItemId ||
      source.version !== current.sourceItemVersion ||
      provenanceChanged;
    if (!changed) return { interaction: current, conflict: false as const };
    const now = new Date().toISOString();
    await tx`
      UPDATE person_interactions
      SET occurred_at=${occurredAt}, summary=${summary}, channel=${channel},
          follow_up_on=${followUpOn}, source_item_id=${source.id},
          source_item_version=${source.version}, version=version+1,
          updated_at=${now}
      WHERE id=${interactionId} AND owner_key=${ownerKey} AND version=${input.version}
    `;
    const next = await readInteraction(tx, interactionId, ownerKey);
    if (!next) throw new Error("Interaction was not readable after update.");
    await writeSnapshot(tx, next, now, followUpSchemaActive);
    await appendProvenance(tx, interactionId, ownerKey, provenance);
    const updated = await readInteraction(tx, interactionId, ownerKey);
    if (!updated) throw new Error("Interaction was not readable after update.");
    return { interaction: updated, conflict: false as const };
  });
}

function targetColumn(kind: RelationshipTargetKind) {
  if (kind === "library") return "library_item_id" as const;
  if (kind === "project") return "project_id" as const;
  if (kind === "quest") return "quest_id" as const;
  throw new InteractionInputError("Unsupported relationship target.");
}

async function requireTarget(
  tx: SqlClient,
  ownerKey: string,
  kind: RelationshipTargetKind,
  id: string,
  lock = false,
) {
  const rows =
    kind === "library"
      ? lock
        ? await tx`SELECT id,status FROM content_items WHERE id=${id} AND owner_key=${ownerKey} AND kind <> 'Review' FOR UPDATE`
        : await tx`SELECT id,status FROM content_items WHERE id=${id} AND owner_key=${ownerKey} AND kind <> 'Review'`
      : kind === "project"
        ? lock
          ? await tx`SELECT id,state FROM projects WHERE id=${id} AND owner_key=${ownerKey} FOR UPDATE`
          : await tx`SELECT id,state FROM projects WHERE id=${id} AND owner_key=${ownerKey}`
        : lock
          ? await tx`SELECT q.id,q.project_id,p.state AS project_state FROM quests q LEFT JOIN projects p ON p.id=q.project_id AND p.owner_key=${ownerKey} WHERE q.id=${id} AND q.owner_key=${ownerKey} AND (q.project_id IS NULL OR p.id IS NOT NULL) FOR UPDATE OF q`
          : await tx`SELECT q.id,q.project_id,p.state AS project_state FROM quests q LEFT JOIN projects p ON p.id=q.project_id AND p.owner_key=${ownerKey} WHERE q.id=${id} AND q.owner_key=${ownerKey} AND (q.project_id IS NULL OR p.id IS NOT NULL)`;
  if (!rows.length)
    throw new InteractionInputError("The relationship target is unavailable.");
  if (
    lock &&
    ((kind === "library" && rows[0].status === "archived") ||
      (kind === "project" && rows[0].state === "archived") ||
      (kind === "quest" && rows[0].project_state === "archived"))
  )
    throw new InteractionConflictError(
      "Restore the relationship target before changing links.",
    );
  if (lock && kind === "quest" && rows[0].project_id) {
    const [project] =
      await tx`SELECT id,state FROM projects WHERE id=${rows[0].project_id} AND owner_key=${ownerKey} FOR UPDATE`;
    if (!project)
      throw new InteractionInputError(
        "The relationship target is unavailable.",
      );
    if (project.state === "archived")
      throw new InteractionConflictError(
        "Restore the relationship target before changing links.",
      );
  }
}

function mapRelationship(row: Record<string, unknown>): RelationshipView {
  const target = row.library_item_id
    ? ["library", row.library_item_id]
    : row.project_id
      ? ["project", row.project_id]
      : ["quest", row.quest_id];
  return {
    id: String(row.id),
    ownerKey: String(row.owner_key),
    requestId: String(row.request_id),
    personId: String(row.person_id),
    targetKind: target[0] as RelationshipTargetKind,
    targetId: String(target[1]),
    targetTitle: String(row.target_title ?? ""),
    targetStatus: row.target_status ? String(row.target_status) : null,
    targetState: row.target_state ? String(row.target_state) : null,
    version: Number(row.version),
    removedAt: row.removed_at ? timestamp(row.removed_at) : null,
    removedRequestId: row.removed_request_id
      ? String(row.removed_request_id)
      : null,
    createdAt: timestamp(row.created_at),
    updatedAt: timestamp(row.updated_at),
  };
}

async function readRelationship(
  tx: SqlClient,
  relationshipId: string,
  ownerKey: string,
) {
  const [row] = await tx`
    SELECT r.*, COALESCE(c.title, p.name, q.title) AS target_title,
      COALESCE(c.status, q.status) AS target_status,
      p.state AS target_state
    FROM person_relationships r
    LEFT JOIN content_items c ON c.id=r.library_item_id AND c.owner_key=r.owner_key
    LEFT JOIN projects p ON p.id=r.project_id AND p.owner_key=r.owner_key
    LEFT JOIN quests q ON q.id=r.quest_id AND q.owner_key=r.owner_key
    WHERE r.id=${relationshipId} AND r.owner_key=${ownerKey}
  `;
  return row ? mapRelationship(row) : null;
}

export async function createRelationship(input: CreateRelationshipInput) {
  const ownerKey = owner(input.ownerKey);
  const column = targetColumn(input.targetKind);
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const [replayed] =
      await tx`SELECT id FROM person_relationships WHERE request_id=${input.requestId} AND owner_key=${ownerKey}`;
    if (replayed) {
      const current = await readRelationship(tx, String(replayed.id), ownerKey);
      if (!current) throw new Error("Relationship replay was not readable.");
      if (
        current.personId !== input.personId ||
        current.targetKind !== input.targetKind ||
        current.targetId !== input.targetId
      )
        throw new InteractionConflictError(
          "This request ID was already used for a different relationship.",
        );
      return { relationship: current, created: false as const };
    }
    await requirePerson(tx, input.personId, ownerKey, true);
    await requireTarget(tx, ownerKey, input.targetKind, input.targetId, true);
    const duplicate =
      column === "library_item_id"
        ? await tx`SELECT * FROM person_relationships WHERE owner_key=${ownerKey} AND person_id=${input.personId} AND library_item_id=${input.targetId} AND removed_at IS NULL`
        : column === "project_id"
          ? await tx`SELECT * FROM person_relationships WHERE owner_key=${ownerKey} AND person_id=${input.personId} AND project_id=${input.targetId} AND removed_at IS NULL`
          : await tx`SELECT * FROM person_relationships WHERE owner_key=${ownerKey} AND person_id=${input.personId} AND quest_id=${input.targetId} AND removed_at IS NULL`;
    if (duplicate.length) {
      const current = await readRelationship(
        tx,
        String(duplicate[0].id),
        ownerKey,
      );
      if (!current) throw new Error("Duplicate relationship was not readable.");
      return { relationship: current, created: false as const };
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    if (input.targetKind === "library") {
      await tx`
        INSERT INTO person_relationships
          (id, owner_key, request_id, person_id, library_item_id, version,
           created_at, updated_at)
        VALUES
          (${id}, ${ownerKey}, ${input.requestId}, ${input.personId},
           ${input.targetId}, 1, ${now}, ${now})
      `;
    } else if (input.targetKind === "project") {
      await tx`
        INSERT INTO person_relationships
          (id, owner_key, request_id, person_id, project_id, version,
           created_at, updated_at)
        VALUES
          (${id}, ${ownerKey}, ${input.requestId}, ${input.personId},
           ${input.targetId}, 1, ${now}, ${now})
      `;
    } else {
      await tx`
        INSERT INTO person_relationships
          (id, owner_key, request_id, person_id, quest_id, version,
           created_at, updated_at)
        VALUES
          (${id}, ${ownerKey}, ${input.requestId}, ${input.personId},
           ${input.targetId}, 1, ${now}, ${now})
      `;
    }
    const relationship = await readRelationship(tx, id, ownerKey);
    if (!relationship) throw new Error("Relationship was not created.");
    return { relationship, created: true as const };
  });
}

export async function listRelationships(personId: string, ownerKey = "local") {
  const key = owner(ownerKey);
  await requirePerson(getDb().sql, personId, key);
  const rows = await getDb().sql`
    SELECT r.*, COALESCE(c.title, p.name, q.title) AS target_title,
      COALESCE(c.status, q.status) AS target_status,
      p.state AS target_state
    FROM person_relationships r
    LEFT JOIN content_items c ON c.id=r.library_item_id AND c.owner_key=r.owner_key
    LEFT JOIN projects p ON p.id=r.project_id AND p.owner_key=r.owner_key
    LEFT JOIN quests q ON q.id=r.quest_id AND q.owner_key=r.owner_key
    WHERE r.owner_key=${key} AND r.person_id=${personId} AND r.removed_at IS NULL
    ORDER BY r.created_at, r.id
  `;
  return rows.map(mapRelationship);
}

export async function removeRelationship(input: {
  ownerKey?: string;
  personId: string;
  relationshipId: string;
  requestId: string;
  version: number;
}) {
  const ownerKey = owner(input.ownerKey);
  if (!Number.isSafeInteger(input.version) || input.version < 1)
    throw new InteractionInputError(
      "A positive relationship version is required.",
    );
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    await requirePerson(tx, input.personId, ownerKey, true);
    const [prior] =
      await tx`SELECT * FROM person_relationship_removals WHERE request_id=${input.requestId} AND owner_key=${ownerKey}`;
    if (prior) {
      if (
        String(prior.relationship_id) !== input.relationshipId ||
        Number(prior.relationship_version) !== input.version + 1
      )
        throw new InteractionConflictError(
          "This removal request ID was already used for a different relationship.",
        );
      const current = await readRelationship(
        tx,
        input.relationshipId,
        ownerKey,
      );
      return current
        ? { relationship: current, removed: false as const }
        : null;
    }
    const [row] = await tx`
      SELECT * FROM person_relationships
      WHERE id=${input.relationshipId} AND person_id=${input.personId}
        AND owner_key=${ownerKey}
      FOR UPDATE
    `;
    if (!row) return null;
    const current = mapRelationship(row);
    if (current.removedAt)
      throw new InteractionConflictError(
        "This relationship is already removed.",
      );
    if (current.version !== input.version)
      throw new InteractionConflictError(
        "This relationship changed. Reload before retrying.",
      );
    await requireTarget(
      tx,
      ownerKey,
      current.targetKind,
      current.targetId,
      true,
    );
    const now = new Date().toISOString();
    const nextVersion = input.version + 1;
    await tx`
      UPDATE person_relationships
      SET removed_at=${now}, removed_request_id=${input.requestId},
          version=${nextVersion}, updated_at=${now}
      WHERE id=${input.relationshipId} AND owner_key=${ownerKey} AND version=${input.version}
    `;
    await tx`
      INSERT INTO person_relationship_removals
        (id, owner_key, relationship_id, relationship_version, request_id, removed_at)
      VALUES
        (${crypto.randomUUID()}, ${ownerKey}, ${input.relationshipId},
         ${nextVersion}, ${input.requestId}, ${now})
    `;
    const relationship = await readRelationship(
      tx,
      input.relationshipId,
      ownerKey,
    );
    if (!relationship)
      throw new Error("Relationship was not readable after removal.");
    return { relationship, removed: true as const };
  });
}
