import { createHash, randomUUID } from "node:crypto";
import { getDb } from "./client";
import { openRunPredicate } from "./run-state";
import {
  insertProjectTx,
  insertQuestTx,
  type TemplateProvenance,
} from "./workspace";
import { WorkspaceError } from "../workspace";
import {
  calculateOccurrences,
  CivilScheduleError,
  effectiveDueDate,
  normalizeCivilSchedule,
  type CivilPreview,
  type CivilSchedule,
  type CivilScheduleInput,
} from "../recurrence-civil";

type Row = Record<string, unknown>;
type Sql = ReturnType<typeof getDb>["sql"];

const OWNER = "local";
const MAX_INT32 = 2147483647;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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

function generatedRequestId(parts: string[]) {
  const bytes = createHash("sha256")
    .update(`momentum:m13:recurrence:${parts.join("|")}`, "utf8")
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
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
      SELECT EXISTS (
        SELECT 1
        FROM momentum_held_runtime_markers
        WHERE feature='m13-recurrence-v1'
      ) AS enabled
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
  if (Number(rows[0].version) !== reference.targetProjectVersion)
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

function assertReplayMatches(
  recurrence: Recurrence,
  result: Record<string, unknown>,
  reference: ReturnType<typeof normalizeReference>,
  normalizedPayload: Record<string, unknown>,
) {
  const expectedFingerprint = referenceFingerprint(reference);
  if (
    String(result.recurrenceId) !== recurrence.id ||
    Number(result.recurrenceVersion) !== recurrence.version ||
    recurrence.requestId !== String(result.requestId) ||
    String(result.previewFingerprint) !== expectedFingerprint ||
    String(normalizedPayload.previewFingerprint) !== expectedFingerprint ||
    hash(normalizedReference(recurrence)) !== expectedFingerprint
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
  occurrenceVersion: number;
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
  occurrenceId: string;
  occurrenceKey: string;
  recurrenceVersion: number;
  occurrenceVersion: number;
  originalScheduledOn: string;
  effectiveScheduledOn: string;
  effectiveDueOn: string;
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
    occurrenceVersion: positiveVersion(
      input.occurrenceVersion,
      "occurrence version",
    ),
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

function actionPreviewPayload(
  recurrence: Recurrence,
  occurrence: ReturnType<typeof occurrenceRow>,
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
  occurrence: ReturnType<typeof occurrenceRow>,
  input: Parameters<typeof actionPreviewPayload>[2],
) {
  return hash(actionPreviewPayload(recurrence, occurrence, input));
}

async function lockActionOccurrence(
  tx: Sql,
  recurrenceId: string,
  key: string,
) {
  const rows = await tx`
    SELECT * FROM recurrence_occurrences
    WHERE owner_key=${OWNER} AND recurrence_id=${recurrenceId}
      AND occurrence_key=${key}
    FOR UPDATE
  `;
  if (!rows[0]) throw new WorkspaceError("Occurrence not found.", 404);
  return occurrenceRow(rows[0]);
}

async function readActionOccurrence(
  tx: Sql,
  recurrenceId: string,
  key: string,
) {
  const rows = await tx`
    SELECT * FROM recurrence_occurrences
    WHERE owner_key=${OWNER} AND recurrence_id=${recurrenceId}
      AND occurrence_key=${key}
  `;
  if (!rows[0]) throw new WorkspaceError("Occurrence not found.", 404);
  return occurrenceRow(rows[0]);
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
  occurrence: ReturnType<typeof occurrenceRow>,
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
  occurrence: ReturnType<typeof occurrenceRow>,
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
  occurrenceId: string;
  occurrenceKey: string;
  recurrenceVersion: number;
  occurrenceVersion: number;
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
    const occurrence = await readActionOccurrence(tx, recurrence.id, key);
    if (occurrence.state !== "pending")
      throw new WorkspaceError(
        "Only a pending occurrence can be materialized.",
        409,
      );
    const template = await readMaterializationTemplate(tx, recurrence, "share");
    await readTarget(tx, recurrenceReference(recurrence), "share");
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
        recurrence,
        occurrence,
        template,
      ),
    };
  });
}

async function readMaterializedInstanceVersion(
  tx: Sql,
  occurrence: ReturnType<typeof occurrenceRow>,
) {
  if (occurrence.instanceQuestId) {
    const rows = await tx`
      SELECT version FROM quests
      WHERE owner_key=${OWNER} AND id=${occurrence.instanceQuestId}
    `;
    if (!rows[0])
      throw new WorkspaceError("Materialized quest not found.", 409);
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
    const occurrence = await readActionOccurrence(tx, recurrence.id, key);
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
    if (requestedDate) safeEffectiveDueDate(recurrence.schedule, requestedDate);
    const fingerprint = actionPreviewFingerprint(recurrence, occurrence, {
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
      instanceVersion,
      fingerprint,
    };
  });
}

async function lockMaterializedQuest(
  tx: Sql,
  occurrence: ReturnType<typeof occurrenceRow>,
  instanceVersion: number | null,
  targetProjectId: string | null,
) {
  if (!occurrence.instanceQuestId) return null;
  if (instanceVersion == null)
    throw new WorkspaceError(
      "A materialized reschedule requires the current quest version.",
      400,
    );
  const rows = await tx`
    SELECT id,project_id,status,version,recurrence_id,
           recurrence_occurrence_key,recurrence_generated_request_id
    FROM quests
    WHERE owner_key=${OWNER} AND id=${occurrence.instanceQuestId}
    FOR UPDATE
  `;
  if (!rows[0]) throw new WorkspaceError("Materialized quest not found.", 409);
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
    if (
      targetProjectId == null ||
      String(rows[0].project_id) !== targetProjectId
    )
      throw new WorkspaceError(
        "The materialized quest project does not match the recurrence target.",
        409,
      );
    const projectRows = await tx`
      SELECT id,state FROM projects
      WHERE owner_key=${OWNER} AND id=${rows[0].project_id}
      FOR UPDATE
    `;
    if (!projectRows[0])
      throw new WorkspaceError("Materialized target project not found.", 409);
    if (["archived", "done"].includes(String(projectRows[0].state)))
      throw new WorkspaceError("Materialized target project is closed.", 409);
  } else if (targetProjectId != null) {
    throw new WorkspaceError(
      "The materialized quest project does not match the recurrence target.",
      409,
    );
  }
  return Number(rows[0].version);
}

async function lockMaterializedProject(
  tx: Sql,
  occurrence: ReturnType<typeof occurrenceRow>,
  instanceVersion: number | null,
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
  await tx`
    SELECT q.id
    FROM quests q
    WHERE q.owner_key=${OWNER} AND q.project_id=${occurrence.instanceProjectId}
    ORDER BY q.id
    FOR UPDATE
  `;
  const openChildRuns = await tx`
    SELECT r.id
    FROM agent_runs r
    JOIN quests q ON q.owner_key=${OWNER} AND q.id=r.quest_id
    WHERE q.owner_key=${OWNER} AND q.project_id=${occurrence.instanceProjectId}
      AND ${openRunPredicate(tx, "r")}
    FOR UPDATE OF r
  `;
  if (openChildRuns[0])
    throw new WorkspaceError(
      "A materialized project has a child quest with an active run.",
      409,
    );
}

async function actionReplay(
  replayRecord: NonNullable<Awaited<ReturnType<typeof existingReceipt>>>,
  recurrence: Recurrence,
  occurrence: ReturnType<typeof occurrenceRow>,
  normalizedPayload: Record<string, unknown>,
  payloadHash: string,
) {
  const result = replayRecord.result;
  if (
    hash(replayRecord.normalizedPayload) !== payloadHash ||
    String(result.recurrenceId) !== recurrence.id ||
    String(result.requestId) !== String(normalizedPayload.requestId) ||
    Number(result.recurrenceVersion) !== recurrence.version ||
    String(result.occurrenceId) !== occurrence.id ||
    Number(result.occurrenceVersion) !== occurrence.version ||
    String(result.state) !== occurrence.state ||
    String(result.effectiveScheduledOn) !== occurrence.effectiveScheduledOn ||
    String(result.effectiveDueOn) !== occurrence.effectiveDueOn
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
       ${recurrence.templateVersion},${payloadHash},${JSON.stringify(fields.details)}::jsonb)
  `;
}

export type MaterializeRecurrenceOccurrenceInput = OccurrenceActionBase;

async function materializationReplay(
  replayRecord: NonNullable<Awaited<ReturnType<typeof existingReceipt>>>,
  recurrence: Recurrence,
  occurrence: ReturnType<typeof occurrenceRow>,
  normalizedPayload: Record<string, unknown>,
  payloadHash: string,
) {
  const result = replayRecord.result;
  if (
    hash(replayRecord.normalizedPayload) !== payloadHash ||
    String(result.requestId) !== String(normalizedPayload.requestId) ||
    String(result.recurrenceId) !== recurrence.id ||
    Number(result.recurrenceVersion) !== recurrence.version ||
    String(result.occurrenceId) !== occurrence.id ||
    Number(result.occurrenceVersion) !== occurrence.version ||
    occurrence.state !== "materialized" ||
    String(result.projectId ?? "") !==
      String(occurrence.instanceProjectId ?? "") ||
    String(result.generatedProjectRequestId ?? "") !==
      String(occurrence.generatedProjectRequestId ?? "") ||
    String(result.generatedQuestRequestId ?? "") !==
      String(occurrence.generatedQuestRequestId ?? "") ||
    !Array.isArray(result.questIds) ||
    (occurrence.instanceQuestId != null &&
      !result.questIds.map(String).includes(occurrence.instanceQuestId))
  )
    throw new WorkspaceError(
      "The materialized recurrence occurrence changed after its receipt.",
      409,
    );
  return { replayed: true, receipt: result, occurrence, recurrence };
}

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
    const occurrence = await lockActionOccurrence(
      tx,
      recurrence.id,
      base.occurrenceKey,
    );
    if (replayRecord)
      return materializationReplay(
        replayRecord,
        recurrence,
        occurrence,
        normalizedPayload,
        payloadHash,
      );
    if (recurrence.version !== base.recurrenceVersion)
      throw new WorkspaceError("The recurrence changed. Review it again.", 409);
    if (occurrence.version !== base.occurrenceVersion)
      throw new WorkspaceError("The occurrence changed. Review it again.", 409);
    if (recurrence.state === "archived")
      throw new WorkspaceError(
        "An archived recurrence cannot be materialized.",
        409,
      );
    if (occurrence.state !== "pending")
      throw new WorkspaceError(
        "Only a pending occurrence can be materialized.",
        409,
      );
    const template = await readMaterializationTemplate(
      tx,
      recurrence,
      "update",
    );
    const target = await readTarget(
      tx,
      recurrenceReference(recurrence),
      "update",
    );
    const expectedPreviewFingerprint = materializationPreviewFingerprint(
      recurrence,
      occurrence,
      template,
    );
    if (base.previewFingerprint !== expectedPreviewFingerprint)
      throw new WorkspaceError(
        "The recurrence occurrence preview is stale. Review it again.",
        409,
      );
    const recurrenceProvenance: TemplateProvenance = {
      id: recurrence.templateId,
      kind: recurrence.mode,
      version: recurrence.templateVersion,
    };
    let projectId: string | null = null;
    let questIds: string[] = [];
    let generatedProjectRequestId: string | null = null;
    let generatedQuestRequestId: string | null = null;
    let instanceVersion = 1;
    if (template.mode === "project") {
      generatedProjectRequestId = generatedRequestId([
        OWNER,
        recurrence.id,
        occurrence.id,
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
        const childRequestId = generatedRequestId([
          OWNER,
          recurrence.id,
          occurrence.id,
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
              recurrence_occurrence_key=${occurrence.occurrenceKey},
              recurrence_generated_request_id=${childRequestId},
              updated_at=now()
          WHERE owner_key=${OWNER} AND id=${childResult.entity.id}
        `;
      }
      await tx`
        UPDATE projects
        SET recurrence_id=${recurrence.id},
            recurrence_occurrence_key=${occurrence.occurrenceKey},
            recurrence_generated_request_id=${generatedProjectRequestId},
            updated_at=now()
        WHERE owner_key=${OWNER} AND id=${projectId}
      `;
    } else {
      generatedQuestRequestId = generatedRequestId([
        OWNER,
        recurrence.id,
        occurrence.id,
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
            recurrence_occurrence_key=${occurrence.occurrenceKey},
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
      WHERE owner_key=${OWNER} AND id=${occurrence.id}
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
      recurrence,
      updated,
      {
        instanceVersion,
        details: {
          projectId,
          questIds,
          generatedProjectRequestId,
          generatedQuestRequestId,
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
    const occurrence = await lockActionOccurrence(
      tx,
      recurrence.id,
      base.occurrenceKey,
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
    if (occurrence.version !== base.occurrenceVersion)
      throw new WorkspaceError("The occurrence changed. Review it again.", 409);
    if (occurrence.state !== "pending")
      throw new WorkspaceError(
        "Only a pending occurrence can be skipped.",
        409,
      );
    const expectedPreviewFingerprint = actionPreviewFingerprint(
      recurrence,
      occurrence,
      { action: "skip", reason },
    );
    if (base.previewFingerprint !== expectedPreviewFingerprint)
      throw new WorkspaceError(
        "The recurrence occurrence preview is stale. Review it again.",
        409,
      );
    const updatedRows = await tx`
      UPDATE recurrence_occurrences
      SET state='skipped', version=version+1, updated_at=now()
      WHERE owner_key=${OWNER} AND id=${occurrence.id}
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
      recurrence,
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
    const recurrence = await lockedRecurrence(tx, base.recurrenceId);
    const occurrence = await lockActionOccurrence(
      tx,
      recurrence.id,
      base.occurrenceKey,
    );
    if (replayRecord) {
      if (occurrence.state === "materialized") {
        const receiptInstanceVersion =
          replayRecord.result.instanceVersion == null
            ? null
            : positiveVersion(
                replayRecord.result.instanceVersion,
                "receipt instance version",
              );
        if (occurrence.instanceQuestId)
          await lockMaterializedQuest(
            tx,
            occurrence,
            receiptInstanceVersion,
            recurrence.targetProjectId,
          );
        else
          await lockMaterializedProject(tx, occurrence, receiptInstanceVersion);
      }
      return actionReplay(
        replayRecord,
        recurrence,
        occurrence,
        normalizedPayload,
        payloadHash,
      );
    }
    if (recurrence.version !== base.recurrenceVersion)
      throw new WorkspaceError("The recurrence changed. Review it again.", 409);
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
          recurrence.targetProjectId,
        );
      else {
        await lockMaterializedProject(tx, occurrence, instanceVersion);
      }
    }
    const effectiveDueOn = safeEffectiveDueDate(
      recurrence.schedule,
      effectiveScheduledOn,
    );
    const expectedPreviewFingerprint = actionPreviewFingerprint(
      recurrence,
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
        AND state IN ('pending','materialized') AND id <> ${occurrence.id}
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
    let updatedRows;
    try {
      updatedRows = await tx`
        UPDATE recurrence_occurrences
        SET effective_scheduled_on=${effectiveScheduledOn},
            effective_due_on=${effectiveDueOn}, version=version+1, updated_at=now()
        WHERE owner_key=${OWNER} AND id=${occurrence.id}
        RETURNING *
      `;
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
    const updated = occurrenceRow(updatedRows[0]);
    const result = {
      requestId: base.requestId,
      recurrenceId: recurrence.id,
      occurrenceId: updated.id,
      occurrenceKey: updated.occurrenceKey,
      recurrenceVersion: recurrence.version,
      occurrenceVersion: updated.version,
      instanceVersion:
        materializedQuestVersion == null
          ? instanceVersion
          : materializedQuestVersion,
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
      recurrence,
      updated,
      {
        previousEffectiveScheduledOn: occurrence.effectiveScheduledOn,
        previousEffectiveDueOn: occurrence.effectiveDueOn,
        instanceVersion:
          materializedQuestVersion == null
            ? instanceVersion
            : materializedQuestVersion,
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

function timestampValue(value: unknown) {
  return value instanceof Date ? value.toISOString() : String(value);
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
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value))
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
    createdAt: timestampValue(row.created_at),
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
      SELECT * FROM recurrences
      WHERE owner_key=${OWNER}
        ${cursor ? tx`AND (created_at,id) > (${cursor.value},${cursor.id})` : tx``}
      ORDER BY created_at,id
      LIMIT ${limit + 1}
    `;
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    return {
      items: page.map(recurrenceRow),
      nextCursor: hasMore
        ? encodeCursor("m13:recurrences:v1", {
            value: timestampValue(page[page.length - 1].created_at),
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
    const occurrenceRows = await tx`
      SELECT * FROM recurrence_occurrences
      WHERE owner_key=${OWNER} AND recurrence_id=${recurrenceId}
        ${cursor?.occurrence === "done" ? tx`AND FALSE` : tx``}
        ${cursor?.occurrence && cursor.occurrence !== "done" ? tx`AND (original_scheduled_on,id) > (${cursor.occurrence.value},${cursor.occurrence.id})` : tx``}
      ORDER BY original_scheduled_on,id
      LIMIT ${limit + 1}
    `;
    const eventRows = await tx`
      SELECT * FROM recurrence_events
      WHERE owner_key=${OWNER} AND recurrence_id=${recurrenceId}
        ${cursor?.event === "done" ? tx`AND FALSE` : tx``}
        ${cursor?.event && cursor.event !== "done" ? tx`AND (created_at,id) > (${cursor.event.value},${cursor.event.id})` : tx``}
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
                  value: timestampValue(events[events.length - 1].created_at),
                  id: String(events[events.length - 1].id),
                }
              : "done",
          })
        : null;
    return {
      recurrence,
      occurrences: occurrences.map(occurrenceRow),
      events: events.map(recurrenceEventRow),
      continuation: { nextCursor },
    };
  });
}
