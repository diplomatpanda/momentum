import { createHash, randomUUID } from "node:crypto";
import { getDb } from "./client";
import { WorkspaceError } from "../workspace";
import {
  calculateOccurrences,
  normalizeCivilSchedule,
  type CivilPreview,
  type CivilSchedule,
  type CivilScheduleInput,
} from "../recurrence-civil";

type Row = Record<string, unknown>;
type Sql = ReturnType<typeof getDb>["sql"];

const OWNER = "local";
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

function uuid(value: unknown, label: string) {
  if (typeof value !== "string" || !UUID.test(value))
    throw new WorkspaceError(`Invalid ${label}.`, 400);
  return value;
}

function positiveVersion(value: unknown, label: string) {
  if (!Number.isSafeInteger(value) || Number(value) < 1)
    throw new WorkspaceError(`Invalid ${label}.`, 400);
  return Number(value);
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
