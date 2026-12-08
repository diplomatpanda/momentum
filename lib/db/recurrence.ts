import { createHash, randomUUID } from "node:crypto";
import { getDb } from "./client";
import { openRunPredicate } from "./run-state";
import {
  insertProjectTx,
  insertQuestTx,
  type TemplateProvenance,
} from "./workspace";
import { WorkspaceError } from "../workspace";
import { generatedRecurrenceRequestId } from "../recurrence-generated-request.mjs";
import {
  calculateOccurrences,
  CivilScheduleError,
  civilDateInTimezone,
  effectiveDueDate,
  normalizeCivilSchedule,
  RECURRENCE_LIMITS,
  type CivilPreview,
  type CivilSchedule,
  type CivilScheduleInput,
} from "../recurrence-civil";
import { civilDaysBetween } from "../civil-date";

type Row = Record<string, unknown>;
type Sql = ReturnType<typeof getDb>["sql"];

const OWNER = "local";
const MAX_INT32 = 2147483647;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export {
  OWNER,
  type Sql,
  hash,
  uuid,
  positiveVersion,
  recurrenceRow,
  normalizeReference,
  normalizedReference,
  readTemplate,
  readTarget,
  existingReceipt,
  lockedRecurrence,
};

export type RecurrenceMode = "project" | "quest";

export type Recurrence = {
  id: string;
  ownerKey: "local";
  requestId: string;
  mode: RecurrenceMode;
  templateId: string;
  templateKind: RecurrenceMode;
  templateVersion: number;
  targetProjectId: string | null;
  targetProjectVersion: number | null;
  schedule: CivilSchedule;
  state: "active" | "paused" | "archived";
  version: number;
};

export type RecurrenceCreateInput = {
  requestId: string;
  mode: RecurrenceMode;
  templateId: string;
  templateVersion: number;
  targetProjectId?: string | null;
  targetProjectVersion?: number | null;
  schedule: CivilScheduleInput;
  previewFingerprint?: string;
};

export type RecurrencePreviewInput = Omit<
  RecurrenceCreateInput,
  "requestId" | "previewFingerprint"
> & {
  recurrenceId?: string;
  evaluationDate: string;
  count?: number;
  horizonDays?: number;
};

export type RecurrencePreview = CivilPreview & {
  fingerprint: string;
  mode: RecurrenceMode;
  templateId: string;
  templateVersion: number;
  targetProjectId: string | null;
  targetProjectVersion: number | null;
};

function stable(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean")
    return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new Error("Non-finite recurrence value.");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
      .join(",")}}`;
  throw new Error("Unsupported recurrence value.");
}

function hash(value: unknown) {
  return createHash("sha256").update(stable(value), "utf8").digest("hex");
}

function uuid(value: unknown, label: string) {
  if (typeof value !== "string" || !UUID.test(value))
    throw new WorkspaceError(`Invalid ${label}.`, 400);
  return value;
}

function positiveVersion(value: unknown, label: string) {
  if (
    !Number.isSafeInteger(value) ||
    Number(value) < 1 ||
    Number(value) > MAX_INT32
  )
    throw new WorkspaceError(`Invalid ${label}.`, 400);
  return Number(value);
}

export async function isRecurrenceRuntimeEnabled() {
  const { sql } = getDb();
  try {
    const rows = await sql`
      SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE id='0028_recurrence')
        AND to_regclass('public.recurrences') IS NOT NULL
        AND to_regclass('public.recurrence_occurrences') IS NOT NULL
        AND to_regclass('public.recurrence_receipts') IS NOT NULL
        AND to_regclass('public.recurrence_events') IS NOT NULL AS enabled
    `;
    return rows[0]?.enabled === true;
  } catch {
    return false;
  }
}

function dateOnly(value: unknown) {
  return String(value).slice(0, 10);
}

function recurrenceRow(row: Row): Recurrence {
  const weekdays = Array.isArray(row.weekdays) ? row.weekdays.map(String) : [];
  return {
    id: String(row.id),
    ownerKey: OWNER,
    requestId: String(row.request_id),
    mode: String(row.mode) as RecurrenceMode,
    templateId: String(row.template_id),
    templateKind: String(row.template_kind) as RecurrenceMode,
    templateVersion: Number(row.template_version),
    targetProjectId:
      row.target_project_id == null ? null : String(row.target_project_id),
    targetProjectVersion:
      row.target_project_version == null
        ? null
        : Number(row.target_project_version),
    schedule: {
      timezone: String(row.timezone),
      startDate: dateOnly(row.start_date),
      endDate: row.end_date == null ? null : dateOnly(row.end_date),
      frequency: String(row.frequency) as CivilSchedule["frequency"],
      interval: Number(row.interval),
      ...(weekdays.length
        ? { weekdays: weekdays as CivilSchedule["weekdays"] }
        : {}),
      ...(row.month_day != null
        ? {
            monthDay:
              String(row.month_day) === "last" ? "last" : Number(row.month_day),
          }
        : {}),
      dueOffsetDays: Number(row.due_offset_days),
    },
    state: String(row.state) as Recurrence["state"],
    version: Number(row.version),
  };
}

function normalizedReference(input: {
  mode: RecurrenceMode;
  templateId: string;
  templateVersion: number;
  targetProjectId?: string | null;
  targetProjectVersion?: number | null;
  schedule: CivilSchedule;
}) {
  return {
    mode: input.mode,
    templateId: input.templateId,
    templateVersion: input.templateVersion,
    targetProjectId: input.targetProjectId ?? null,
    targetProjectVersion: input.targetProjectVersion ?? null,
    schedule: input.schedule,
  };
}

function referenceFingerprint(
  input: Parameters<typeof normalizedReference>[0],
) {
  return hash(normalizedReference(input));
}

function normalizeReference(input: {
  mode: RecurrenceMode;
  templateId: string;
  templateVersion: number;
  targetProjectId?: string | null;
  targetProjectVersion?: number | null;
  schedule: CivilScheduleInput;
}) {
  if (input.mode !== "project" && input.mode !== "quest")
    throw new WorkspaceError("Unsupported recurrence mode.", 400);
  const templateId = uuid(input.templateId, "template ID");
  const templateVersion = positiveVersion(
    input.templateVersion,
    "template version",
  );
  const targetProjectId =
    input.targetProjectId == null
      ? null
      : uuid(input.targetProjectId, "target project ID");
  const targetProjectVersion =
    input.targetProjectVersion == null
      ? null
      : positiveVersion(input.targetProjectVersion, "target project version");
  if (input.mode === "project" && (targetProjectId || targetProjectVersion))
    throw new WorkspaceError(
      "Project recurrence cannot target a project.",
      400,
    );
  if (
    input.mode === "quest" &&
    targetProjectVersion != null &&
    !targetProjectId
  )
    throw new WorkspaceError(
      "A target project version requires a target project.",
      400,
    );
  if (input.mode === "quest" && targetProjectId && targetProjectVersion == null)
    throw new WorkspaceError(
      "A target project requires its current version.",
      400,
    );
  return {
    mode: input.mode,
    templateId,
    templateVersion,
    targetProjectId,
    targetProjectVersion,
    schedule: normalizeCivilSchedule(input.schedule),
  };
}

async function readTemplate(
  tx: Sql,
  reference: ReturnType<typeof normalizeReference>,
  lock: "share" | "update",
) {
  const clause = lock === "update" ? tx`FOR UPDATE` : tx``;
  if (reference.mode === "project") {
    const rows = await tx`
      SELECT id,owner_key,version
      FROM project_templates
      WHERE owner_key=${OWNER} AND id=${reference.templateId}
      ${clause}
    `;
    if (!rows[0]) throw new WorkspaceError("Project template not found.", 404);
    if (Number(rows[0].version) !== reference.templateVersion)
      throw new WorkspaceError(
        "This template changed. Review the latest version.",
        409,
      );
    return;
  }
  const rows = await tx`
    SELECT id,owner_key,version,project_template_id
    FROM quest_templates
    WHERE owner_key=${OWNER} AND id=${reference.templateId}
      AND project_template_id IS NULL
    ${clause}
  `;
  if (!rows[0]) throw new WorkspaceError("Quest template not found.", 404);
  if (Number(rows[0].version) !== reference.templateVersion)
    throw new WorkspaceError(
      "This template changed. Review the latest version.",
      409,
    );
}

async function readTarget(
  tx: Sql,
  reference: ReturnType<typeof normalizeReference>,
  lock: "share" | "update",
  requirePinnedVersion = true,
) {
  if (!reference.targetProjectId) return null;
  const clause = lock === "update" ? tx`FOR UPDATE` : tx``;
  const rows = await tx`
    SELECT id,state,version
    FROM projects
    WHERE owner_key=${OWNER} AND id=${reference.targetProjectId}
    ${clause}
  `;
  if (!rows[0]) throw new WorkspaceError("Target project not found.", 404);
  if (["archived", "done"].includes(String(rows[0].state)))
    throw new WorkspaceError("Template target project is closed.", 409);
  if (
    requirePinnedVersion &&
    Number(rows[0].version) !== reference.targetProjectVersion
  )
    throw new WorkspaceError(
      "The target project changed. Review the latest version.",
      409,
    );
  return { id: String(rows[0].id), version: Number(rows[0].version) };
}

async function existingReceipt(
  tx: Sql,
  requestId: string,
  payloadHash: string,
) {
  const rows = await tx`
    SELECT payload_hash,normalized_payload,result_json
    FROM recurrence_receipts
    WHERE owner_key=${OWNER} AND request_id=${requestId}
    FOR UPDATE
  `;
  if (!rows[0]) return null;
  if (String(rows[0].payload_hash) !== payloadHash)
    throw new WorkspaceError(
      "This request ID was reused with different inputs.",
      409,
    );
  return {
    result: (rows[0].result_json ?? {}) as Record<string, unknown>,
    normalizedPayload: (rows[0].normalized_payload ?? {}) as Record<
      string,
      unknown
    >,
  };
}

async function lockedRecurrence(tx: Sql, id: string) {
  const rows = await tx`
    SELECT * FROM recurrences
    WHERE owner_key=${OWNER} AND id=${id}
    FOR UPDATE
  `;
  if (!rows[0])
    throw new WorkspaceError("Recurrence receipt target is missing.", 409);
  return recurrenceRow(rows[0]);
}

function requireActiveRecurrence(recurrence: Recurrence) {
  if (recurrence.state !== "active")
    throw new WorkspaceError("This recurrence is inactive.", 409);
}

function assertReplayMatches(
  recurrence: Recurrence,
  result: Record<string, unknown>,
  reference: ReturnType<typeof normalizeReference>,
  normalizedPayload: Record<string, unknown>,
) {
  const expectedFingerprint = referenceFingerprint(reference);
  if (
    String(result.recurrenceId) !== recurrence.id ||
    Number(result.recurrenceVersion) !== 1 ||
    recurrence.requestId !== String(result.requestId) ||
    String(result.previewFingerprint) !== expectedFingerprint ||
    String(normalizedPayload.previewFingerprint) !== expectedFingerprint ||
    hash(
      normalizedReference(
        normalizedPayload as ReturnType<typeof normalizeReference>,
      ),
    ) !== expectedFingerprint
  )
    throw new WorkspaceError(
      "The recurrence row changed after its receipt.",
      409,
    );
}

export async function previewRecurrence(
  input: RecurrencePreviewInput,
): Promise<RecurrencePreview> {
  const reference = normalizeReference(input);
  const evaluationDate = String(input.evaluationDate);
  const recurrenceId = input.recurrenceId
    ? uuid(input.recurrenceId, "recurrence ID")
    : "preview";
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    await readTemplate(tx, reference, "share");
    await readTarget(tx, reference, "share");
    const preview = calculateOccurrences({
      recurrenceId,
      schedule: reference.schedule,
      evaluationDate,
      count: input.count,
      horizonDays: input.horizonDays,
    });
    return {
      ...preview,
      fingerprint: referenceFingerprint(reference),
      mode: reference.mode,
      templateId: reference.templateId,
      templateVersion: reference.templateVersion,
      targetProjectId: reference.targetProjectId,
      targetProjectVersion: reference.targetProjectVersion,
    };
  });
}

export async function createRecurrence(input: RecurrenceCreateInput) {
  const requestId = uuid(input.requestId, "request ID");
  const reference = normalizeReference(input);
  const fingerprint = referenceFingerprint(reference);
  if (
    input.previewFingerprint != null &&
    input.previewFingerprint !== fingerprint
  )
    throw new WorkspaceError(
      "The recurrence preview is stale. Review it again.",
      409,
    );
  const normalizedPayload = {
    action: "create",
    requestId,
    ...normalizedReference(reference),
    previewFingerprint: input.previewFingerprint ?? fingerprint,
  };
  const payloadHash = hash(normalizedPayload);
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`${OWNER}:${requestId}`}, 280))`;
    const replayRecord = await existingReceipt(tx, requestId, payloadHash);
    if (replayRecord) {
      const replay = replayRecord.result;
      const recurrenceId = uuid(replay.recurrenceId, "receipt recurrence ID");
      const recurrence = await lockedRecurrence(tx, recurrenceId);
      assertReplayMatches(
        recurrence,
        replay,
        reference,
        replayRecord.normalizedPayload,
      );
      return { replayed: true, receipt: replay, recurrence };
    }
    await readTemplate(tx, reference, "update");
    await readTarget(tx, reference, "update");
    const recurrenceId = randomUUID();
    const rows = await tx`
      INSERT INTO recurrences
        (id,owner_key,request_id,mode,template_id,template_kind,template_version,
         target_project_id,target_project_version,timezone,start_date,end_date,
         frequency,interval,weekdays,month_day,due_offset_days,state,version)
      VALUES
        (${recurrenceId},${OWNER},${requestId},${reference.mode},${reference.templateId},
         ${reference.mode},${reference.templateVersion},${reference.targetProjectId},
         ${reference.targetProjectVersion},${reference.schedule.timezone},
         ${reference.schedule.startDate},${reference.schedule.endDate},
         ${reference.schedule.frequency},${reference.schedule.interval},
         ${tx.array(reference.schedule.weekdays ?? [])},
         ${reference.schedule.monthDay == null ? null : String(reference.schedule.monthDay)},
         ${reference.schedule.dueOffsetDays},'active',1)
      RETURNING *
    `;
    if (!rows[0]) throw new Error("Recurrence was not created.");
    const recurrence = recurrenceRow(rows[0]);
    const result = {
      recurrenceId,
      requestId,
      recurrenceVersion: recurrence.version,
      previewFingerprint: fingerprint,
    };
    await tx`
      INSERT INTO recurrence_receipts
        (owner_key,request_id,command,payload_hash,normalized_payload,result_json)
      VALUES
        (${OWNER},${requestId},'create',${payloadHash},
         ${JSON.stringify(normalizedPayload)}::jsonb,${JSON.stringify(result)}::jsonb)
    `;
    await tx`
      INSERT INTO recurrence_events
        (id,owner_key,recurrence_id,occurrence_id,request_id,event_type,
         recurrence_version,occurrence_version,template_id,template_kind,
         template_version,payload_hash,details)
      VALUES
        (${randomUUID()},${OWNER},${recurrenceId},NULL,${requestId},'recurrence_created',
         ${recurrence.version},NULL,${reference.templateId},${reference.mode},
         ${reference.templateVersion},${payloadHash},${JSON.stringify({ schedule: reference.schedule })}::jsonb)
    `;
    return { replayed: false, receipt: result, recurrence };
  });
}

type OccurrenceActionBase = {
  requestId: string;
  recurrenceId: string;
  recurrenceVersion: number;
  occurrenceKey: string;
  occurrenceVersion: number | null;
  previewFingerprint: string;
};

export type SkipRecurrenceOccurrenceInput = OccurrenceActionBase & {
  reason: string;
};

export type RescheduleRecurrenceOccurrenceInput = OccurrenceActionBase & {
  effectiveScheduledOn: string;
  instanceVersion?: number | null;
};

export type RecurrenceOccurrenceActionPreviewInput = {
  action: "skip" | "reschedule";
  recurrenceId: string;
  occurrenceKey: string;
  reason?: string;
  effectiveScheduledOn?: string;
  instanceVersion?: number | null;
};

export type RecurrenceOccurrenceActionPreview = {
  action: "skip" | "reschedule";
  recurrenceId: string;
  occurrenceId: string | null;
  occurrenceKey: string;
  recurrenceVersion: number;
  occurrenceVersion: number | null;
  originalScheduledOn: string;
  effectiveScheduledOn: string;
  effectiveDueOn: string;
  proposedEffectiveScheduledOn: string | null;
  proposedEffectiveDueOn: string | null;
  instanceVersion: number | null;
  fingerprint: string;
};

function occurrenceKey(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.length > 200)
    throw new WorkspaceError("Invalid occurrence key.", 400);
  return value;
}

function actionReason(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.length > 2000)
    throw new WorkspaceError("Invalid skip reason.", 400);
  return value.trim();
}

function actionDate(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new WorkspaceError("Invalid effective scheduled date.", 400);
  return value;
}

function actionFingerprint(value: unknown) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value))
    throw new WorkspaceError("Invalid recurrence action preview.", 400);
  return value;
}

function safeEffectiveDueDate(schedule: CivilSchedule, value: string) {
  try {
    return effectiveDueDate(schedule, value);
  } catch (error) {
    if (error instanceof CivilScheduleError)
      throw new WorkspaceError(error.message, 400);
    throw error;
  }
}

function actionBase(input: OccurrenceActionBase) {
  return {
    requestId: uuid(input.requestId, "request ID"),
    recurrenceId: uuid(input.recurrenceId, "recurrence ID"),
    recurrenceVersion: positiveVersion(
      input.recurrenceVersion,
      "recurrence version",
    ),
    occurrenceKey: occurrenceKey(input.occurrenceKey),
    occurrenceVersion:
      input.occurrenceVersion === null
        ? null
        : positiveVersion(input.occurrenceVersion, "occurrence version"),
    previewFingerprint: actionFingerprint(input.previewFingerprint),
  };
}

function occurrenceRow(row: Row) {
  return {
    id: String(row.id),
    recurrenceId: String(row.recurrence_id),
    occurrenceKey: String(row.occurrence_key),
    originalScheduledOn: dateOnly(row.original_scheduled_on),
    effectiveScheduledOn: dateOnly(row.effective_scheduled_on),
    effectiveDueOn: dateOnly(row.effective_due_on),
    state: String(row.state) as "pending" | "materialized" | "skipped",
    version: Number(row.version),
    instanceProjectId:
      row.instance_project_id == null ? null : String(row.instance_project_id),
    instanceQuestId:
      row.instance_quest_id == null ? null : String(row.instance_quest_id),
    generatedProjectRequestId:
      row.generated_project_request_id == null
        ? null
        : String(row.generated_project_request_id),
    generatedQuestRequestId:
      row.generated_quest_request_id == null
        ? null
        : String(row.generated_quest_request_id),
  };
}

type SavedOccurrence = ReturnType<typeof occurrenceRow>;
type ActionOccurrence = Omit<SavedOccurrence, "id" | "version"> & {
  id: string | null;
  version: number | null;
};

function prospectiveOccurrence(
  recurrence: Recurrence,
  key: string,
): ActionOccurrence {
  const original = key.slice(recurrence.id.length + 1);
  if (
    key !== `${recurrence.id}:${original}` ||
    !/^\d{4}-\d{2}-\d{2}$/.test(original)
  )
    throw new WorkspaceError("Occurrence not found.", 404);
  const today = civilDateInTimezone(new Date(), recurrence.schedule.timezone);
  let distance: number;
  try {
    distance = civilDaysBetween(today, original);
  } catch {
    throw new WorkspaceError("Occurrence not found.", 404);
  }
  if (
    distance < -RECURRENCE_LIMITS.missedLookbackDays ||
    distance > RECURRENCE_LIMITS.maxPreviewHorizonDays
  )
    throw new WorkspaceError("Occurrence is outside the review window.", 409);
  const [date] = calculateOccurrences({
    recurrenceId: recurrence.id,
    schedule: recurrence.schedule,
    evaluationDate: original,
    count: 1,
    horizonDays: 0,
  }).upcoming;
  if (!date) throw new WorkspaceError("Occurrence not found.", 404);
  return {
    id: null,
    version: null,
    recurrenceId: recurrence.id,
    occurrenceKey: key,
    originalScheduledOn: date.originalScheduledOn,
    effectiveScheduledOn: date.effectiveScheduledOn,
    effectiveDueOn: date.effectiveDueOn,
    state: "pending",
    instanceProjectId: null,
    instanceQuestId: null,
    generatedProjectRequestId: null,
    generatedQuestRequestId: null,
  };
}

function actionPreviewPayload(
  recurrence: Recurrence,
  occurrence: ActionOccurrence,
  input: {
    action: "skip" | "reschedule";
    reason?: string;
    effectiveScheduledOn?: string;
    instanceVersion?: number | null;
  },
) {
  return {
    action: input.action,
    recurrenceId: recurrence.id,
    occurrenceId: occurrence.id,
    occurrenceKey: occurrence.occurrenceKey,
    recurrenceVersion: recurrence.version,
    occurrenceVersion: occurrence.version,
    state: occurrence.state,
    originalScheduledOn: occurrence.originalScheduledOn,
    effectiveScheduledOn: occurrence.effectiveScheduledOn,
    effectiveDueOn: occurrence.effectiveDueOn,
    templateId: recurrence.templateId,
    templateKind: recurrence.templateKind,
    templateVersion: recurrence.templateVersion,
    reason: input.reason ?? null,
    requestedEffectiveScheduledOn: input.effectiveScheduledOn ?? null,
    instanceVersion: input.instanceVersion ?? null,
  };
}

function actionPreviewFingerprint(
  recurrence: Recurrence,
  occurrence: ActionOccurrence,
  input: Parameters<typeof actionPreviewPayload>[2],
) {
  return hash(actionPreviewPayload(recurrence, occurrence, input));
}

async function readActionOccurrence(
  tx: Sql,
  recurrence: Recurrence,
  key: string,
  lock = false,
): Promise<ActionOccurrence> {
  const rows = await tx`
    SELECT * FROM recurrence_occurrences
    WHERE owner_key=${OWNER} AND recurrence_id=${recurrence.id}
      AND occurrence_key=${key}
    ${lock ? tx`FOR UPDATE` : tx``}
  `;
  return rows[0]
    ? occurrenceRow(rows[0])
    : prospectiveOccurrence(recurrence, key);
}

async function occurrenceReference(
  tx: Sql,
  recurrence: Recurrence,
  occurrence: ActionOccurrence,
): Promise<Recurrence> {
  if (occurrence.id === null) return recurrence;
  // The first reviewed action pins this date independently of later series edits.
  const [event] = await tx`
    SELECT template_id,template_version,details FROM recurrence_events
    WHERE owner_key=${OWNER} AND recurrence_id=${recurrence.id} AND occurrence_id=${occurrence.id}
    ORDER BY occurrence_version,id LIMIT 1
  `;
  if (!event) return recurrence;
  const details = event.details as {
    targetProjectId?: string | null;
    targetProjectVersion?: number | null;
  };
  return {
    ...recurrence,
    templateId: String(event.template_id),
    templateVersion: Number(event.template_version),
    targetProjectId:
      details.targetProjectId === undefined
        ? recurrence.targetProjectId
        : details.targetProjectId,
    targetProjectVersion:
      details.targetProjectVersion === undefined
        ? recurrence.targetProjectVersion
        : details.targetProjectVersion,
    schedule: {
      ...recurrence.schedule,
      dueOffsetDays: civilDaysBetween(
        occurrence.effectiveScheduledOn,
        occurrence.effectiveDueOn,
      ),
    },
  };
}

async function insertReviewedOccurrence(
  tx: Sql,
  occurrence: ActionOccurrence,
  state: "pending" | "skipped",
  scheduledOn = occurrence.effectiveScheduledOn,
  dueOn = occurrence.effectiveDueOn,
) {
  const id = generatedRecurrenceRequestId([
    OWNER,
    occurrence.recurrenceId,
    occurrence.occurrenceKey,
    "occurrence",
  ]);
  try {
    const rows = await tx`
      INSERT INTO recurrence_occurrences
        (id,owner_key,recurrence_id,occurrence_key,original_scheduled_on,
         effective_scheduled_on,effective_due_on,state)
      VALUES
        (${id},${OWNER},${occurrence.recurrenceId},${occurrence.occurrenceKey},
         ${occurrence.originalScheduledOn},${scheduledOn},${dueOn},${state})
      RETURNING *
    `;
    return occurrenceRow(rows[0]);
  } catch (error) {
    if ((error as { code?: string }).code === "23505")
      throw new WorkspaceError(
        "The effective occurrence date is already used.",
        409,
      );
    throw error;
  }
}

type MaterializationChild = {
  id: string;
  title: string;
  notes: string;
  estimateMinutes: number | null;
  blockedReason: string | null;
  position: number;
  version: number;
};

type MaterializationTemplate =
  | {
      mode: "project";
      id: string;
      name: string;
      description: string;
      version: number;
      children: MaterializationChild[];
    }
  | {
      mode: "quest";
      id: string;
      title: string;
      notes: string;
      estimateMinutes: number | null;
      blockedReason: string | null;
      position: number;
      version: number;
    };

async function readMaterializationTemplate(
  tx: Sql,
  recurrence: Recurrence,
  lock: "share" | "update",
): Promise<MaterializationTemplate> {
  const clause = lock === "update" ? tx`FOR UPDATE` : tx``;
  if (recurrence.mode === "project") {
    const rows = await tx`
      SELECT id,name,description,version
      FROM project_templates
      WHERE owner_key=${OWNER} AND id=${recurrence.templateId}
        AND version=${recurrence.templateVersion}
      ${clause}
    `;
    if (!rows[0])
      throw new WorkspaceError("Project template not found or changed.", 409);
    const children = await tx`
      SELECT id,title,notes,estimate_minutes,blocked_reason,position,version
      FROM quest_templates
      WHERE owner_key=${OWNER} AND project_template_id=${recurrence.templateId}
      ORDER BY position,id
      ${clause}
    `;
    return {
      mode: "project",
      id: String(rows[0].id),
      name: String(rows[0].name),
      description: String(rows[0].description ?? ""),
      version: Number(rows[0].version),
      children: children.map((row) => ({
        id: String(row.id),
        title: String(row.title),
        notes: String(row.notes ?? ""),
        estimateMinutes:
          row.estimate_minutes == null ? null : Number(row.estimate_minutes),
        blockedReason:
          row.blocked_reason == null ? null : String(row.blocked_reason),
        position: Number(row.position),
        version: Number(row.version),
      })),
    };
  }
  const rows = await tx`
    SELECT id,title,notes,estimate_minutes,blocked_reason,position,version
    FROM quest_templates
    WHERE owner_key=${OWNER} AND id=${recurrence.templateId}
      AND project_template_id IS NULL AND version=${recurrence.templateVersion}
    ${clause}
  `;
  if (!rows[0])
    throw new WorkspaceError("Quest template not found or changed.", 409);
  return {
    mode: "quest",
    id: String(rows[0].id),
    title: String(rows[0].title),
    notes: String(rows[0].notes ?? ""),
    estimateMinutes:
      rows[0].estimate_minutes == null
        ? null
        : Number(rows[0].estimate_minutes),
    blockedReason:
      rows[0].blocked_reason == null ? null : String(rows[0].blocked_reason),
    position: Number(rows[0].position),
    version: Number(rows[0].version),
  };
}

function materializationPreviewPayload(
  recurrence: Recurrence,
  occurrence: ActionOccurrence,
  template: MaterializationTemplate,
) {
  return {
    action: "materialize",
    recurrenceId: recurrence.id,
    occurrenceId: occurrence.id,
    occurrenceKey: occurrence.occurrenceKey,
    recurrenceVersion: recurrence.version,
    occurrenceVersion: occurrence.version,
    state: occurrence.state,
    originalScheduledOn: occurrence.originalScheduledOn,
    effectiveScheduledOn: occurrence.effectiveScheduledOn,
    effectiveDueOn: occurrence.effectiveDueOn,
    mode: recurrence.mode,
    templateId: recurrence.templateId,
    templateVersion: recurrence.templateVersion,
    targetProjectId: recurrence.targetProjectId,
    targetProjectVersion: recurrence.targetProjectVersion,
    template,
  };
}

function materializationPreviewFingerprint(
  recurrence: Recurrence,
  occurrence: ActionOccurrence,
  template: MaterializationTemplate,
) {
  return hash(materializationPreviewPayload(recurrence, occurrence, template));
}

function recurrenceReference(recurrence: Recurrence) {
  return {
    mode: recurrence.mode,
    templateId: recurrence.templateId,
    templateVersion: recurrence.templateVersion,
    targetProjectId: recurrence.targetProjectId,
    targetProjectVersion: recurrence.targetProjectVersion,
    schedule: recurrence.schedule,
  };
}

export type RecurrenceMaterializationPreviewInput = {
  recurrenceId: string;
  occurrenceKey: string;
};

export type RecurrenceMaterializationPreview = {
  recurrenceId: string;
  occurrenceId: string | null;
  occurrenceKey: string;
  recurrenceVersion: number;
  occurrenceVersion: number | null;
  originalScheduledOn: string;
  effectiveScheduledOn: string;
  effectiveDueOn: string;
  fingerprint: string;
};

export async function previewRecurrenceMaterialization(
  input: RecurrenceMaterializationPreviewInput,
): Promise<RecurrenceMaterializationPreview> {
  const recurrenceId = uuid(input.recurrenceId, "recurrence ID");
  const key = occurrenceKey(input.occurrenceKey);
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const rows = await tx`
      SELECT * FROM recurrences
      WHERE owner_key=${OWNER} AND id=${recurrenceId}
    `;
    if (!rows[0]) throw new WorkspaceError("Recurrence not found.", 404);
    const recurrence = recurrenceRow(rows[0]);
    requireActiveRecurrence(recurrence);
    const occurrence = await readActionOccurrence(tx, recurrence, key);
    if (occurrence.state !== "pending")
      throw new WorkspaceError(
        "Only a pending occurrence can be materialized.",
        409,
      );
    const reference = await occurrenceReference(tx, recurrence, occurrence);
    const template = await readMaterializationTemplate(tx, reference, "share");
    const target = await readTarget(
      tx,
      recurrenceReference(reference),
      "share",
      false,
    );
    return {
      recurrenceId: recurrence.id,
      occurrenceId: occurrence.id,
      occurrenceKey: occurrence.occurrenceKey,
      recurrenceVersion: recurrence.version,
      occurrenceVersion: occurrence.version,
      originalScheduledOn: occurrence.originalScheduledOn,
      effectiveScheduledOn: occurrence.effectiveScheduledOn,
      effectiveDueOn: occurrence.effectiveDueOn,
      fingerprint: materializationPreviewFingerprint(
        { ...reference, targetProjectVersion: target?.version ?? null },
        occurrence,
        template,
      ),
    };
  });
}

async function readMaterializedInstanceVersion(
  tx: Sql,
  occurrence: ActionOccurrence,
) {
  if (occurrence.instanceQuestId) {
    const rows = await tx`
      SELECT version,archived_at FROM quests
      WHERE owner_key=${OWNER} AND id=${occurrence.instanceQuestId}
    `;
    if (!rows[0])
      throw new WorkspaceError("Materialized quest not found.", 409);
    if (rows[0].archived_at != null)
      throw new WorkspaceError(
        "Restore the materialized task before rescheduling it.",
        409,
      );
    return Number(rows[0].version);
  }
  if (occurrence.instanceProjectId) {
    const rows = await tx`
      SELECT version FROM projects
      WHERE owner_key=${OWNER} AND id=${occurrence.instanceProjectId}
    `;
    if (!rows[0])
      throw new WorkspaceError("Materialized project not found.", 409);
    return Number(rows[0].version);
  }
  throw new WorkspaceError("Materialized occurrence has no instance.", 409);
}

export async function previewRecurrenceOccurrenceAction(
  input: RecurrenceOccurrenceActionPreviewInput,
): Promise<RecurrenceOccurrenceActionPreview> {
  if (input.action !== "skip" && input.action !== "reschedule")
    throw new WorkspaceError("Unsupported recurrence occurrence action.", 400);
  const recurrenceId = uuid(input.recurrenceId, "recurrence ID");
  const key = occurrenceKey(input.occurrenceKey);
  const reason =
    input.action === "skip" ? actionReason(input.reason) : undefined;
  const requestedDate =
    input.action === "reschedule"
      ? actionDate(input.effectiveScheduledOn)
      : undefined;
  const requestedInstanceVersion =
    input.instanceVersion == null
      ? null
      : positiveVersion(input.instanceVersion, "instance version");
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const recurrenceRows = await tx`
      SELECT * FROM recurrences
      WHERE owner_key=${OWNER} AND id=${recurrenceId}
    `;
    if (!recurrenceRows[0])
      throw new WorkspaceError("Recurrence not found.", 404);
    const recurrence = recurrenceRow(recurrenceRows[0]);
    requireActiveRecurrence(recurrence);
    const occurrence = await readActionOccurrence(tx, recurrence, key);
    const reference = await occurrenceReference(tx, recurrence, occurrence);
    if (input.action === "skip" && occurrence.state !== "pending")
      throw new WorkspaceError(
        "Only a pending occurrence can be skipped.",
        409,
      );
    if (input.action === "reschedule" && occurrence.state === "skipped")
      throw new WorkspaceError(
        "A skipped occurrence cannot be rescheduled.",
        409,
      );
    const currentInstanceVersion =
      occurrence.state === "materialized"
        ? await readMaterializedInstanceVersion(tx, occurrence)
        : null;
    if (
      requestedInstanceVersion != null &&
      requestedInstanceVersion !== currentInstanceVersion
    )
      throw new WorkspaceError(
        "The materialized instance changed. Review the latest version.",
        409,
      );
    const instanceVersion =
      currentInstanceVersion ?? requestedInstanceVersion ?? null;
    if (
      input.action === "reschedule" &&
      occurrence.state === "pending" &&
      instanceVersion != null
    )
      throw new WorkspaceError(
        "A pending reschedule cannot include an instance version.",
        400,
      );
    const proposedDueOn = requestedDate
      ? safeEffectiveDueDate(reference.schedule, requestedDate)
      : null;
    const fingerprint = actionPreviewFingerprint(reference, occurrence, {
      action: input.action,
      reason,
      effectiveScheduledOn: requestedDate,
      instanceVersion,
    });
    return {
      action: input.action,
      recurrenceId: recurrence.id,
      occurrenceId: occurrence.id,
      occurrenceKey: occurrence.occurrenceKey,
      recurrenceVersion: recurrence.version,
      occurrenceVersion: occurrence.version,
      originalScheduledOn: occurrence.originalScheduledOn,
      effectiveScheduledOn: occurrence.effectiveScheduledOn,
      effectiveDueOn: occurrence.effectiveDueOn,
      proposedEffectiveScheduledOn: requestedDate ?? null,
      proposedEffectiveDueOn: proposedDueOn,
      instanceVersion,
      fingerprint,
    };
  });
}

async function lockMaterializedQuest(
  tx: Sql,
  occurrence: ActionOccurrence,
  instanceVersion: number | null,
) {
  if (!occurrence.instanceQuestId) return null;
  if (instanceVersion == null)
    throw new WorkspaceError(
      "A materialized reschedule requires the current quest version.",
      400,
    );
  const rows = await tx`
    SELECT id,project_id,status,version,archived_at,recurrence_id,
           recurrence_occurrence_key,recurrence_generated_request_id
    FROM quests
    WHERE owner_key=${OWNER} AND id=${occurrence.instanceQuestId}
    FOR UPDATE
  `;
  if (!rows[0]) throw new WorkspaceError("Materialized quest not found.", 409);
  if (rows[0].archived_at != null)
    throw new WorkspaceError(
      "Restore the materialized task before rescheduling it.",
      409,
    );
  if (
    String(rows[0].recurrence_id) !== occurrence.recurrenceId ||
    String(rows[0].recurrence_occurrence_key) !== occurrence.occurrenceKey ||
    String(rows[0].recurrence_generated_request_id) !==
      String(occurrence.generatedQuestRequestId)
  )
    throw new WorkspaceError(
      "The materialized quest provenance does not match the occurrence.",
      409,
    );
  if (Number(rows[0].version) !== instanceVersion)
    throw new WorkspaceError(
      "The materialized quest changed. Review the latest version.",
      409,
    );
  const runRows = await tx`
    SELECT 1 FROM agent_runs
    WHERE owner_key=${OWNER} AND quest_id=${occurrence.instanceQuestId}
      AND ${openRunPredicate(tx)}
    LIMIT 1
  `;
  if (runRows[0])
    throw new WorkspaceError("The materialized quest has an active run.", 409);
  if (rows[0].project_id != null) {
    const projectRows = await tx`
      SELECT id,state FROM projects
      WHERE owner_key=${OWNER} AND id=${rows[0].project_id}
      FOR UPDATE
    `;
    if (!projectRows[0])
      throw new WorkspaceError("Materialized target project not found.", 409);
    if (["archived", "done"].includes(String(projectRows[0].state)))
      throw new WorkspaceError("Materialized target project is closed.", 409);
  }
  return Number(rows[0].version);
}

async function prelockMaterializedQuests(
  tx: Sql,
  recurrenceId: string,
  key: string,
) {
  // Run admission acquires the quest row before the project row. A recurrence
  // reschedule takes the same fence up front, in ID order for a project bundle.
  const rows = await tx`
    SELECT q.id FROM recurrence_occurrences o
    JOIN quests q ON q.owner_key=o.owner_key
      AND (q.id=o.instance_quest_id OR q.project_id=o.instance_project_id OR
        (o.instance_project_id IS NOT NULL AND q.recurrence_id=o.recurrence_id
          AND q.recurrence_occurrence_key=o.occurrence_key))
    WHERE o.owner_key=${OWNER} AND o.recurrence_id=${recurrenceId} AND o.occurrence_key=${key}
      AND o.state='materialized'
    ORDER BY q.id FOR UPDATE OF q
  `;
  return rows.map((row) => String(row.id));
}

async function lockMaterializedProject(
  tx: Sql,
  occurrence: ActionOccurrence,
  instanceVersion: number | null,
  lockedQuestIds: string[],
) {
  if (!occurrence.instanceProjectId) return;
  if (instanceVersion == null)
    throw new WorkspaceError(
      "A materialized reschedule requires the current project version.",
      400,
    );
  const rows = await tx`
    SELECT id,state,version,recurrence_id,recurrence_occurrence_key,
           recurrence_generated_request_id
    FROM projects
    WHERE owner_key=${OWNER} AND id=${occurrence.instanceProjectId}
    FOR UPDATE
  `;
  if (!rows[0])
    throw new WorkspaceError("Materialized project not found.", 409);
  if (
    String(rows[0].recurrence_id) !== occurrence.recurrenceId ||
    String(rows[0].recurrence_occurrence_key) !== occurrence.occurrenceKey ||
    String(rows[0].recurrence_generated_request_id) !==
      String(occurrence.generatedProjectRequestId)
  )
    throw new WorkspaceError(
      "The materialized project provenance does not match the occurrence.",
      409,
    );
  if (Number(rows[0].version) !== instanceVersion)
    throw new WorkspaceError(
      "The materialized project changed. Review the latest version.",
      409,
    );
  if (["archived", "done"].includes(String(rows[0].state)))
    throw new WorkspaceError("Materialized target project is closed.", 409);
  const children = await tx`
    SELECT q.id,q.archived_at
    FROM quests q
    WHERE q.owner_key=${OWNER} AND (q.project_id=${occurrence.instanceProjectId}
      OR (q.recurrence_id=${occurrence.recurrenceId}
        AND q.recurrence_occurrence_key=${occurrence.occurrenceKey}))
  `;
  const locked = new Set(lockedQuestIds);
  const childIds = children.map((child) => String(child.id));
  if (children.some((child) => child.archived_at != null))
    throw new WorkspaceError(
      "Restore the materialized project tasks before rescheduling it.",
      409,
    );
  if (childIds.some((id) => !locked.has(id)))
    throw new WorkspaceError(
      "The materialized project quests changed. Review again.",
      409,
    );
  const openChildRuns = await tx`
    SELECT r.id
    FROM agent_runs r
    WHERE r.owner_key=${OWNER} AND r.quest_id=ANY(${childIds}::uuid[])
      AND ${openRunPredicate(tx, "r")}
    LIMIT 1
  `;
  if (openChildRuns[0])
    throw new WorkspaceError(
      "A materialized project has a child quest with an active run.",
      409,
    );
  return childIds;
}

function actionReplay(
  replayRecord: NonNullable<Awaited<ReturnType<typeof existingReceipt>>>,
  recurrence: Recurrence,
  occurrence: ActionOccurrence,
  normalizedPayload: Record<string, unknown>,
  payloadHash: string,
) {
  const result = replayRecord.result;
  if (
    hash(replayRecord.normalizedPayload) !== payloadHash ||
    String(result.recurrenceId) !== recurrence.id ||
    String(result.requestId) !== String(normalizedPayload.requestId) ||
    String(result.occurrenceId) !== occurrence.id ||
    String(result.occurrenceKey) !== occurrence.occurrenceKey
  )
    throw new WorkspaceError(
      "The recurrence occurrence changed after its receipt.",
      409,
    );
  if (
    normalizedPayload.action === "skip" &&
    String(result.reason) !== String(normalizedPayload.reason)
  )
    throw new WorkspaceError(
      "The recurrence occurrence receipt changed after its receipt.",
      409,
    );
  return { replayed: true, receipt: result, occurrence, recurrence };
}

async function insertOccurrenceActionReceipt(
  tx: Sql,
  requestId: string,
  command: "materialize" | "skip" | "reschedule",
  payloadHash: string,
  normalizedPayload: Record<string, unknown>,
  result: Record<string, unknown>,
  recurrence: Recurrence,
  occurrence: ReturnType<typeof occurrenceRow>,
  fields: {
    previousEffectiveScheduledOn?: string;
    previousEffectiveDueOn?: string;
    instanceVersion?: number | null;
    details: Record<string, unknown>;
  },
) {
  await tx`
    INSERT INTO recurrence_receipts
      (owner_key,request_id,command,payload_hash,normalized_payload,result_json)
    VALUES
      (${OWNER},${requestId},${command},${payloadHash},
       ${JSON.stringify(normalizedPayload)}::jsonb,${JSON.stringify(result)}::jsonb)
  `;
  await tx`
    INSERT INTO recurrence_events
      (id,owner_key,recurrence_id,occurrence_id,request_id,event_type,
       recurrence_version,occurrence_version,instance_version,
       original_scheduled_on,previous_effective_scheduled_on,effective_scheduled_on,
       previous_effective_due_on,effective_due_on,template_id,template_kind,
       template_version,payload_hash,details)
    VALUES
      (${randomUUID()},${OWNER},${recurrence.id},${occurrence.id},${requestId},
       ${
         command === "materialize"
           ? "recurrence_occurrence_materialized"
           : command === "skip"
             ? "recurrence_occurrence_skipped"
             : "recurrence_occurrence_rescheduled"
       },
       ${recurrence.version},${occurrence.version},${fields.instanceVersion ?? null},
       ${occurrence.originalScheduledOn},${fields.previousEffectiveScheduledOn ?? null},
       ${occurrence.effectiveScheduledOn},${fields.previousEffectiveDueOn ?? null},
       ${occurrence.effectiveDueOn},${recurrence.templateId},${recurrence.mode},
       ${recurrence.templateVersion},${payloadHash},${JSON.stringify({
         ...fields.details,
         targetProjectId: recurrence.targetProjectId,
         targetProjectVersion: recurrence.targetProjectVersion,
       })}::jsonb)
  `;
}

export type MaterializeRecurrenceOccurrenceInput = OccurrenceActionBase;

export async function materializeRecurrenceOccurrence(
  input: MaterializeRecurrenceOccurrenceInput,
) {
  const base = actionBase(input);
  const normalizedPayload = { action: "materialize", ...base };
  const payloadHash = hash(normalizedPayload);
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`${OWNER}:${base.requestId}`}, 280))`;
    const replayRecord = await existingReceipt(tx, base.requestId, payloadHash);
    const recurrence = await lockedRecurrence(tx, base.recurrenceId);
    const candidate = await readActionOccurrence(
      tx,
      recurrence,
      base.occurrenceKey,
      true,
    );
    if (replayRecord)
      return actionReplay(
        replayRecord,
        recurrence,
        candidate,
        normalizedPayload,
        payloadHash,
      );
    if (recurrence.version !== base.recurrenceVersion)
      throw new WorkspaceError("The recurrence changed. Review it again.", 409);
    if (candidate.version !== base.occurrenceVersion)
      throw new WorkspaceError("The occurrence changed. Review it again.", 409);
    requireActiveRecurrence(recurrence);
    if (candidate.state !== "pending")
      throw new WorkspaceError(
        "Only a pending occurrence can be materialized.",
        409,
      );
    const reference = await occurrenceReference(tx, recurrence, candidate);
    const template = await readMaterializationTemplate(tx, reference, "update");
    const target = await readTarget(
      tx,
      recurrenceReference(reference),
      "update",
      false,
    );
    const expectedPreviewFingerprint = materializationPreviewFingerprint(
      { ...reference, targetProjectVersion: target?.version ?? null },
      candidate,
      template,
    );
    if (base.previewFingerprint !== expectedPreviewFingerprint)
      throw new WorkspaceError(
        "The recurrence occurrence preview is stale. Review it again.",
        409,
      );
    // A reviewed calendar date and all its generated work commit together.
    const occurrenceId =
      candidate.id ??
      (await insertReviewedOccurrence(tx, candidate, "pending")).id;
    const recurrenceProvenance: TemplateProvenance = {
      id: reference.templateId,
      kind: recurrence.mode,
      version: reference.templateVersion,
    };
    let projectId: string | null = null;
    let questIds: string[] = [];
    let generatedProjectRequestId: string | null = null;
    let generatedQuestRequestId: string | null = null;
    let instanceVersion = 1;
    if (template.mode === "project") {
      generatedProjectRequestId = generatedRecurrenceRequestId([
        OWNER,
        recurrence.id,
        occurrenceId,
        "project",
      ]);
      const projectResult = await insertProjectTx(
        tx,
        {
          requestId: generatedProjectRequestId,
          name: template.name,
          description: template.description,
        },
        OWNER,
        recurrenceProvenance,
      );
      if (!projectResult.created)
        throw new WorkspaceError(
          "The generated project request ID is already in use.",
          409,
        );
      projectId = projectResult.entity.id;
      instanceVersion = Number(projectResult.entity.version);
      for (const child of template.children) {
        const childRequestId = generatedRecurrenceRequestId([
          OWNER,
          recurrence.id,
          occurrenceId,
          "project-child",
          child.id,
          String(child.version),
          String(child.position),
        ]);
        const childResult = await insertQuestTx(
          tx,
          {
            requestId: childRequestId,
            projectId,
            title: child.title,
            notes: child.notes,
            estimateMinutes: child.estimateMinutes,
            blockedReason: child.blockedReason,
          },
          OWNER,
          {
            id: child.id,
            kind: "quest",
            version: child.version,
          },
        );
        if (!childResult.created)
          throw new WorkspaceError(
            "The generated quest request ID is already in use.",
            409,
          );
        questIds.push(childResult.entity.id);
        await tx`
          UPDATE quests
          SET recurrence_id=${recurrence.id},
              recurrence_occurrence_key=${candidate.occurrenceKey},
              recurrence_generated_request_id=${childRequestId},
              updated_at=now()
          WHERE owner_key=${OWNER} AND id=${childResult.entity.id}
        `;
      }
      await tx`
        UPDATE projects
        SET recurrence_id=${recurrence.id},
            recurrence_occurrence_key=${candidate.occurrenceKey},
            recurrence_generated_request_id=${generatedProjectRequestId},
            updated_at=now()
        WHERE owner_key=${OWNER} AND id=${projectId}
      `;
    } else {
      generatedQuestRequestId = generatedRecurrenceRequestId([
        OWNER,
        recurrence.id,
        occurrenceId,
        "quest",
        template.id,
        String(template.version),
        String(template.position),
      ]);
      const questResult = await insertQuestTx(
        tx,
        {
          requestId: generatedQuestRequestId,
          projectId: target?.id ?? null,
          title: template.title,
          notes: template.notes,
          estimateMinutes: template.estimateMinutes,
          blockedReason: template.blockedReason,
        },
        OWNER,
        {
          id: template.id,
          kind: "quest",
          version: template.version,
        },
      );
      if (!questResult.created)
        throw new WorkspaceError(
          "The generated quest request ID is already in use.",
          409,
        );
      questIds = [questResult.entity.id];
      instanceVersion = Number(questResult.entity.version);
      await tx`
        UPDATE quests
        SET recurrence_id=${recurrence.id},
            recurrence_occurrence_key=${candidate.occurrenceKey},
            recurrence_generated_request_id=${generatedQuestRequestId},
            updated_at=now()
        WHERE owner_key=${OWNER} AND id=${questResult.entity.id}
      `;
    }
    const updatedRows = await tx`
      UPDATE recurrence_occurrences
      SET state='materialized',
          instance_project_id=${projectId},
          instance_quest_id=${template.mode === "quest" ? questIds[0] : null},
          generated_project_request_id=${generatedProjectRequestId},
          generated_quest_request_id=${generatedQuestRequestId},
          version=version+1, updated_at=now()
      WHERE owner_key=${OWNER} AND id=${occurrenceId}
      RETURNING *
    `;
    const updated = occurrenceRow(updatedRows[0]);
    const result = {
      requestId: base.requestId,
      recurrenceId: recurrence.id,
      occurrenceId: updated.id,
      occurrenceKey: updated.occurrenceKey,
      recurrenceVersion: recurrence.version,
      occurrenceVersion: updated.version,
      instanceVersion,
      state: updated.state,
      originalScheduledOn: updated.originalScheduledOn,
      effectiveScheduledOn: updated.effectiveScheduledOn,
      effectiveDueOn: updated.effectiveDueOn,
      projectId,
      questIds,
      generatedProjectRequestId,
      generatedQuestRequestId,
    };
    await insertOccurrenceActionReceipt(
      tx,
      base.requestId,
      "materialize",
      payloadHash,
      normalizedPayload,
      result,
      reference,
      updated,
      {
        instanceVersion,
        details: {
          projectId,
          questIds,
          generatedProjectRequestId,
          generatedQuestRequestId,
          reviewedTargetProjectVersion: target?.version ?? null,
        },
      },
    );
    return {
      replayed: false,
      receipt: result,
      occurrence: updated,
      recurrence,
    };
  });
}

export async function skipRecurrenceOccurrence(
  input: SkipRecurrenceOccurrenceInput,
) {
  const base = actionBase(input);
  const reason = actionReason(input.reason);
  const normalizedPayload = { action: "skip", ...base, reason };
  const payloadHash = hash(normalizedPayload);
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`${OWNER}:${base.requestId}`}, 280))`;
    const replayRecord = await existingReceipt(tx, base.requestId, payloadHash);
    const recurrence = await lockedRecurrence(tx, base.recurrenceId);
    const occurrence = await readActionOccurrence(
      tx,
      recurrence,
      base.occurrenceKey,
      true,
    );
    if (replayRecord)
      return actionReplay(
        replayRecord,
        recurrence,
        occurrence,
        normalizedPayload,
        payloadHash,
      );
    if (recurrence.version !== base.recurrenceVersion)
      throw new WorkspaceError("The recurrence changed. Review it again.", 409);
    requireActiveRecurrence(recurrence);
    if (occurrence.version !== base.occurrenceVersion)
      throw new WorkspaceError("The occurrence changed. Review it again.", 409);
    if (occurrence.state !== "pending")
      throw new WorkspaceError(
        "Only a pending occurrence can be skipped.",
        409,
      );
    const reference = await occurrenceReference(tx, recurrence, occurrence);
    const expectedPreviewFingerprint = actionPreviewFingerprint(
      reference,
      occurrence,
      { action: "skip", reason },
    );
    if (base.previewFingerprint !== expectedPreviewFingerprint)
      throw new WorkspaceError(
        "The recurrence occurrence preview is stale. Review it again.",
        409,
      );
    const updated =
      occurrence.id === null
        ? await insertReviewedOccurrence(tx, occurrence, "skipped")
        : occurrenceRow(
            (
              await tx`
          UPDATE recurrence_occurrences
          SET state='skipped', version=version+1, updated_at=now()
          WHERE owner_key=${OWNER} AND id=${occurrence.id}
          RETURNING *
        `
            )[0],
          );
    const result = {
      requestId: base.requestId,
      recurrenceId: recurrence.id,
      occurrenceId: updated.id,
      occurrenceKey: updated.occurrenceKey,
      recurrenceVersion: recurrence.version,
      occurrenceVersion: updated.version,
      state: updated.state,
      originalScheduledOn: updated.originalScheduledOn,
      effectiveScheduledOn: updated.effectiveScheduledOn,
      effectiveDueOn: updated.effectiveDueOn,
      reason,
    };
    await insertOccurrenceActionReceipt(
      tx,
      base.requestId,
      "skip",
      payloadHash,
      normalizedPayload,
      result,
      reference,
      updated,
      { details: { reason } },
    );
    return {
      replayed: false,
      receipt: result,
      occurrence: updated,
      recurrence,
    };
  });
}

export async function rescheduleRecurrenceOccurrence(
  input: RescheduleRecurrenceOccurrenceInput,
) {
  const base = actionBase(input);
  const effectiveScheduledOn = actionDate(input.effectiveScheduledOn);
  const instanceVersion =
    input.instanceVersion == null
      ? null
      : positiveVersion(input.instanceVersion, "instance version");
  const normalizedPayload = {
    action: "reschedule",
    ...base,
    effectiveScheduledOn,
    instanceVersion,
  };
  const payloadHash = hash(normalizedPayload);
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`${OWNER}:${base.requestId}`}, 280))`;
    const replayRecord = await existingReceipt(tx, base.requestId, payloadHash);
    const lockedQuestIds = replayRecord
      ? []
      : await prelockMaterializedQuests(
          tx,
          base.recurrenceId,
          base.occurrenceKey,
        );
    const recurrence = await lockedRecurrence(tx, base.recurrenceId);
    const occurrence = await readActionOccurrence(
      tx,
      recurrence,
      base.occurrenceKey,
      true,
    );
    if (replayRecord)
      return actionReplay(
        replayRecord,
        recurrence,
        occurrence,
        normalizedPayload,
        payloadHash,
      );
    if (recurrence.version !== base.recurrenceVersion)
      throw new WorkspaceError("The recurrence changed. Review it again.", 409);
    requireActiveRecurrence(recurrence);
    if (occurrence.version !== base.occurrenceVersion)
      throw new WorkspaceError("The occurrence changed. Review it again.", 409);
    if (occurrence.state === "skipped")
      throw new WorkspaceError(
        "A skipped occurrence cannot be rescheduled.",
        409,
      );
    if (occurrence.state !== "pending" && occurrence.state !== "materialized")
      throw new WorkspaceError("This occurrence cannot be rescheduled.", 409);
    if (occurrence.state === "pending" && instanceVersion != null)
      throw new WorkspaceError(
        "A pending reschedule cannot include an instance version.",
        400,
      );
    let materializedQuestVersion: number | null = null;
    let materializedProjectQuests: string[] | undefined;
    if (occurrence.state === "materialized") {
      if (!occurrence.instanceQuestId && !occurrence.instanceProjectId)
        throw new WorkspaceError(
          "Materialized occurrence has no instance.",
          409,
        );
      if (occurrence.instanceQuestId)
        materializedQuestVersion = await lockMaterializedQuest(
          tx,
          occurrence,
          instanceVersion,
        );
      else {
        materializedProjectQuests = await lockMaterializedProject(
          tx,
          occurrence,
          instanceVersion,
          lockedQuestIds,
        );
      }
    }
    const reference = await occurrenceReference(tx, recurrence, occurrence);
    const effectiveDueOn = safeEffectiveDueDate(
      reference.schedule,
      effectiveScheduledOn,
    );
    const expectedPreviewFingerprint = actionPreviewFingerprint(
      reference,
      occurrence,
      {
        action: "reschedule",
        effectiveScheduledOn,
        instanceVersion,
      },
    );
    if (base.previewFingerprint !== expectedPreviewFingerprint)
      throw new WorkspaceError(
        "The recurrence occurrence preview is stale. Review it again.",
        409,
      );
    if (effectiveScheduledOn === occurrence.effectiveScheduledOn)
      throw new WorkspaceError("The occurrence already uses that date.", 409);
    const collision = await tx`
      SELECT 1 FROM recurrence_occurrences
      WHERE owner_key=${OWNER} AND recurrence_id=${recurrence.id}
        AND effective_scheduled_on=${effectiveScheduledOn}
        AND state IN ('pending','materialized') AND id IS DISTINCT FROM ${occurrence.id}::uuid
      LIMIT 1
    `;
    if (collision[0])
      throw new WorkspaceError(
        "The effective occurrence date is already used.",
        409,
      );
    if (materializedQuestVersion != null) {
      const questRows = await tx`
        UPDATE quests
        SET version=version+1, updated_at=now()
        WHERE owner_key=${OWNER} AND id=${occurrence.instanceQuestId}
        RETURNING version
      `;
      materializedQuestVersion = Number(questRows[0].version);
    }
    if (materializedProjectQuests) {
      await tx`
        UPDATE projects SET version=version+1,updated_at=now()
        WHERE owner_key=${OWNER} AND id=${occurrence.instanceProjectId}
      `;
      await tx`
        UPDATE quests SET version=version+1,updated_at=now()
        WHERE owner_key=${OWNER} AND id=ANY(${materializedProjectQuests}::uuid[])
      `;
    }
    let updated;
    try {
      updated =
        occurrence.id === null
          ? await insertReviewedOccurrence(
              tx,
              occurrence,
              "pending",
              effectiveScheduledOn,
              effectiveDueOn,
            )
          : occurrenceRow(
              (
                await tx`
            UPDATE recurrence_occurrences
            SET effective_scheduled_on=${effectiveScheduledOn},
                effective_due_on=${effectiveDueOn}, version=version+1, updated_at=now()
            WHERE owner_key=${OWNER} AND id=${occurrence.id}
            RETURNING *
          `
              )[0],
            );
    } catch (error) {
      if (String((error as { code?: string }).code) === "23505")
        throw new WorkspaceError(
          "The effective occurrence date is already used.",
          409,
        );
      if (String((error as { code?: string }).code) === "55000")
        throw new WorkspaceError(
          "The materialized quest has an active run.",
          409,
        );
      throw error;
    }
    const result = {
      requestId: base.requestId,
      recurrenceId: recurrence.id,
      occurrenceId: updated.id,
      occurrenceKey: updated.occurrenceKey,
      recurrenceVersion: recurrence.version,
      occurrenceVersion: updated.version,
      instanceVersion:
        materializedQuestVersion ??
        (materializedProjectQuests && instanceVersion != null
          ? instanceVersion + 1
          : instanceVersion),
      state: updated.state,
      originalScheduledOn: updated.originalScheduledOn,
      previousEffectiveScheduledOn: occurrence.effectiveScheduledOn,
      effectiveScheduledOn: updated.effectiveScheduledOn,
      previousEffectiveDueOn: occurrence.effectiveDueOn,
      effectiveDueOn: updated.effectiveDueOn,
    };
    await insertOccurrenceActionReceipt(
      tx,
      base.requestId,
      "reschedule",
      payloadHash,
      normalizedPayload,
      result,
      reference,
      updated,
      {
        previousEffectiveScheduledOn: occurrence.effectiveScheduledOn,
        previousEffectiveDueOn: occurrence.effectiveDueOn,
        instanceVersion: result.instanceVersion,
        details: {
          previousEffectiveScheduledOn: occurrence.effectiveScheduledOn,
          previousEffectiveDueOn: occurrence.effectiveDueOn,
          instanceVersion,
        },
      },
    );
    return {
      replayed: false,
      receipt: result,
      occurrence: updated,
      recurrence,
    };
  });
}

const DEFAULT_PAGE_LIMIT = 50;
const MAX_PAGE_LIMIT = 100;
type PageCursor = { value: string; id: string };
type HistoryCursor = {
  occurrence: PageCursor | "done" | null;
  event: PageCursor | "done" | null;
};

function pageLimit(value: number | undefined) {
  if (value === undefined) return DEFAULT_PAGE_LIMIT;
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_PAGE_LIMIT)
    throw new WorkspaceError("Page limit must be from 1 through 100.", 400);
  return value;
}

function encodeCursor(scope: string, value: unknown) {
  return Buffer.from(
    JSON.stringify({ version: 1, scope, value }),
    "utf8",
  ).toString("base64url");
}

function decodeCursor(value: unknown, scope: string): unknown {
  if (
    typeof value !== "string" ||
    value.length > 512 ||
    !/^[A-Za-z0-9_-]+$/.test(value)
  )
    throw new WorkspaceError("Invalid continuation cursor.", 400);
  try {
    const decoded = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    );
    if (
      !decoded ||
      decoded.version !== 1 ||
      decoded.scope !== scope ||
      !Object.prototype.hasOwnProperty.call(decoded, "value")
    )
      throw new Error("cursor shape");
    return decoded.value;
  } catch {
    throw new WorkspaceError("Invalid continuation cursor.", 400);
  }
}

function decodePageCursor(value: string | null | undefined, scope: string) {
  if (value == null) return null;
  const decoded = decodeCursor(value, scope);
  if (
    !decoded ||
    typeof decoded !== "object" ||
    typeof (decoded as { value?: unknown }).value !== "string" ||
    typeof (decoded as { id?: unknown }).id !== "string"
  )
    throw new WorkspaceError("Invalid continuation cursor.", 400);
  const cursor = decoded as { value: string; id: string };
  uuid(cursor.id, "cursor ID");
  if (!cursor.value.trim())
    throw new WorkspaceError("Invalid continuation cursor.", 400);
  return cursor;
}

function decodeHistoryCursor(
  value: string | null | undefined,
): HistoryCursor | null {
  if (value == null) return null;
  const decoded = decodeCursor(value, "m13:recurrence-history:v1");
  if (!decoded || typeof decoded !== "object")
    throw new WorkspaceError("Invalid continuation cursor.", 400);
  const input = decoded as Record<string, unknown>;
  const parsePart = (part: unknown) => {
    if (part === null || part === "done") return part;
    if (!part || typeof part !== "object")
      throw new WorkspaceError("Invalid continuation cursor.", 400);
    const cursor = part as Record<string, unknown>;
    if (typeof cursor.value !== "string" || typeof cursor.id !== "string")
      throw new WorkspaceError("Invalid continuation cursor.", 400);
    uuid(cursor.id, "cursor ID");
    if (!cursor.value.trim())
      throw new WorkspaceError("Invalid continuation cursor.", 400);
    return { value: cursor.value, id: cursor.id };
  };
  return {
    occurrence: parsePart(input.occurrence),
    event: parsePart(input.event),
  } as HistoryCursor;
}

function recurrenceEventRow(row: Row) {
  return {
    id: String(row.id),
    recurrenceId: String(row.recurrence_id),
    occurrenceId: row.occurrence_id == null ? null : String(row.occurrence_id),
    requestId: String(row.request_id),
    eventType: String(row.event_type),
    recurrenceVersion: Number(row.recurrence_version),
    occurrenceVersion:
      row.occurrence_version == null ? null : Number(row.occurrence_version),
    instanceVersion:
      row.instance_version == null ? null : Number(row.instance_version),
    originalScheduledOn:
      row.original_scheduled_on == null
        ? null
        : dateOnly(row.original_scheduled_on),
    previousEffectiveScheduledOn:
      row.previous_effective_scheduled_on == null
        ? null
        : dateOnly(row.previous_effective_scheduled_on),
    effectiveScheduledOn:
      row.effective_scheduled_on == null
        ? null
        : dateOnly(row.effective_scheduled_on),
    previousEffectiveDueOn:
      row.previous_effective_due_on == null
        ? null
        : dateOnly(row.previous_effective_due_on),
    effectiveDueOn:
      row.effective_due_on == null ? null : dateOnly(row.effective_due_on),
    templateId: String(row.template_id),
    templateKind: String(row.template_kind) as RecurrenceMode,
    templateVersion: Number(row.template_version),
    payloadHash: String(row.payload_hash),
    details: (row.details ?? {}) as Record<string, unknown>,
    createdAt: String(row.created_at_utc),
  };
}

export async function listRecurrences(
  options: {
    limit?: number;
    cursor?: string | null;
  } = {},
) {
  const limit = pageLimit(options.limit);
  const cursor = decodePageCursor(
    options.cursor,
    "m13:recurrences:v1",
  ) as PageCursor | null;
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const rows = await tx`
      SELECT *,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_utc
      FROM recurrences
      WHERE owner_key=${OWNER}
        ${cursor ? tx`AND (created_at,id) > (${cursor.value}::text::timestamptz,${cursor.id}::uuid)` : tx``}
        AND NOT EXISTS (
          SELECT 1 FROM recurring_tasks moved
          WHERE moved.owner_key=recurrences.owner_key
            AND moved.legacy_recurrence_id=recurrences.id
        )      ORDER BY created_at,id
      LIMIT ${limit + 1}
    `;
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    return {
      items: page.map(recurrenceRow),
      nextCursor: hasMore
        ? encodeCursor("m13:recurrences:v1", {
            value: String(page[page.length - 1].created_at_utc),
            id: String(page[page.length - 1].id),
          })
        : null,
    };
  });
}

export async function getRecurrenceHistory(
  recurrenceIdInput: string,
  options: { limit?: number; cursor?: string | null } = {},
) {
  const recurrenceId = uuid(recurrenceIdInput, "recurrence ID");
  const limit = pageLimit(options.limit);
  const cursor = decodeHistoryCursor(options.cursor);
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const recurrenceRows = await tx`
      SELECT * FROM recurrences
      WHERE owner_key=${OWNER} AND id=${recurrenceId}
    `;
    if (!recurrenceRows[0])
      throw new WorkspaceError("Recurrence not found.", 404);
    const recurrence = recurrenceRow(recurrenceRows[0]);
    const dates = cursor ? [] : await upcomingRecurrenceDates(tx, recurrence);
    const occurrenceRows = await tx`
      SELECT * FROM recurrence_occurrences
      WHERE owner_key=${OWNER} AND recurrence_id=${recurrenceId}
        ${cursor?.occurrence === "done" ? tx`AND FALSE` : tx``}
        ${cursor?.occurrence && cursor.occurrence !== "done" ? tx`AND (original_scheduled_on,id) > (${cursor.occurrence.value}::date,${cursor.occurrence.id}::uuid)` : tx``}
      ORDER BY original_scheduled_on,id
      LIMIT ${limit + 1}
    `;
    const eventRows = await tx`
      SELECT *,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_utc
      FROM recurrence_events
      WHERE owner_key=${OWNER} AND recurrence_id=${recurrenceId}
        ${cursor?.event === "done" ? tx`AND FALSE` : tx``}
        ${cursor?.event && cursor.event !== "done" ? tx`AND (created_at,id) > (${cursor.event.value}::text::timestamptz,${cursor.event.id}::uuid)` : tx``}
      ORDER BY created_at,id
      LIMIT ${limit + 1}
    `;
    const occurrenceHasMore = occurrenceRows.length > limit;
    const eventHasMore = eventRows.length > limit;
    const occurrences = occurrenceRows.slice(0, limit);
    const events = eventRows.slice(0, limit);
    const nextCursor =
      occurrenceHasMore || eventHasMore
        ? encodeCursor("m13:recurrence-history:v1", {
            occurrence: occurrenceHasMore
              ? {
                  value: dateOnly(
                    occurrences[occurrences.length - 1].original_scheduled_on,
                  ),
                  id: String(occurrences[occurrences.length - 1].id),
                }
              : "done",
            event: eventHasMore
              ? {
                  value: String(events[events.length - 1].created_at_utc),
                  id: String(events[events.length - 1].id),
                }
              : "done",
          })
        : null;
    return {
      recurrence,
      dates,
      occurrences: occurrences.map(occurrenceRow),
      events: events.map(recurrenceEventRow),
      continuation: { nextCursor },
    };
  });
}

async function upcomingRecurrenceDates(tx: Sql, recurrence: Recurrence) {
  if (recurrence.state !== "active") return [];
  const today = civilDateInTimezone(new Date(), recurrence.schedule.timezone);
  const stored = await tx`
    SELECT * FROM recurrence_occurrences
    WHERE owner_key=${OWNER} AND recurrence_id=${recurrence.id}
      AND (original_scheduled_on BETWEEN ${today}::date - ${RECURRENCE_LIMITS.missedLookbackDays}::int
          AND ${today}::date + ${RECURRENCE_LIMITS.defaultPreviewHorizonDays}::int
        OR (state IN ('pending','materialized') AND effective_scheduled_on BETWEEN
          ${today}::date - ${RECURRENCE_LIMITS.missedLookbackDays}::int
          AND ${today}::date + ${RECURRENCE_LIMITS.defaultPreviewHorizonDays}::int))
  `;
  const excludeDates = new Set(
    stored.flatMap((row) =>
      row.state === "skipped"
        ? [dateOnly(row.original_scheduled_on)]
        : [
            dateOnly(row.original_scheduled_on),
            dateOnly(row.effective_scheduled_on),
          ],
    ),
  );
  const { occurrences } = calculateOccurrences({
    recurrenceId: recurrence.id,
    schedule: recurrence.schedule,
    evaluationDate: today,
    excludeDates,
  });
  const pending = stored
    .filter((row) => row.state === "pending")
    .map(occurrenceRow);
  return [...occurrences, ...pending]
    .map(
      ({
        occurrenceKey,
        originalScheduledOn,
        effectiveScheduledOn,
        effectiveDueOn,
      }) => ({
        occurrenceKey,
        originalScheduledOn,
        effectiveScheduledOn,
        effectiveDueOn,
        timing:
          effectiveScheduledOn < today
            ? "missed"
            : effectiveScheduledOn === today
              ? "today"
              : "upcoming",
      }),
    )
    .sort((left, right) =>
      left.effectiveScheduledOn.localeCompare(right.effectiveScheduledOn),
    );
}
