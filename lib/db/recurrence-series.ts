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
import type { Recurrence, RecurrenceMode } from "./recurrence";

type Row = Record<string, unknown>;
type Sql = ReturnType<typeof getDb>["sql"];
const OWNER = "local";
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type RecurrenceSeriesUpdateInput = {
  recurrenceId: string;
  recurrenceVersion: number;
  templateId: string;
  templateVersion: number;
  targetProjectId?: string | null;
  targetProjectVersion?: number | null;
  schedule: CivilScheduleInput;
  effectiveFrom: string;
};

export type RecurrenceSeriesUpdatePreview = CivilPreview & {
  recurrenceId: string;
  mode: RecurrenceMode;
  fingerprint: string;
  effectiveFrom: string;
  greatestOriginalScheduledOn: string | null;
  templateId: string;
  templateVersion: number;
  targetProjectId: string | null;
  targetProjectVersion: number | null;
  recurrenceVersion: number;
};

function stable(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string")
    return JSON.stringify(value);
  if (typeof value === "number") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value as Row)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
      .join(",")}}`;
  throw new WorkspaceError("Invalid recurrence update value.", 400);
}

function hash(value: unknown) {
  return createHash("sha256").update(stable(value), "utf8").digest("hex");
}

function uuid(value: unknown, label: string) {
  if (typeof value !== "string" || !UUID.test(value))
    throw new WorkspaceError(`Invalid ${label}.`, 400);
  return value;
}

function version(value: unknown, label: string) {
  if (
    !Number.isSafeInteger(value) ||
    Number(value) < 1 ||
    Number(value) > 2147483647
  )
    throw new WorkspaceError(`Invalid ${label}.`, 400);
  return Number(value);
}

function date(value: unknown, label: string) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new WorkspaceError(`Invalid ${label}.`, 400);
  return value;
}

function mapRecurrence(row: Row): Recurrence {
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
      startDate: String(row.start_date).slice(0, 10),
      endDate: row.end_date == null ? null : String(row.end_date).slice(0, 10),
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

function normalizeInput(input: RecurrenceSeriesUpdateInput) {
  const recurrenceId = uuid(input.recurrenceId, "recurrence ID");
  const recurrenceVersion = version(
    input.recurrenceVersion,
    "recurrence version",
  );
  const templateId = uuid(input.templateId, "template ID");
  const templateVersion = version(input.templateVersion, "template version");
  const targetProjectId =
    input.targetProjectId == null
      ? null
      : uuid(input.targetProjectId, "target project ID");
  const targetProjectVersion =
    input.targetProjectVersion == null
      ? null
      : version(input.targetProjectVersion, "target project version");
  if ((targetProjectId == null) !== (targetProjectVersion == null))
    throw new WorkspaceError(
      "A target project requires its current version.",
      400,
    );
  return {
    recurrenceId,
    recurrenceVersion,
    templateId,
    templateVersion,
    targetProjectId,
    targetProjectVersion,
    schedule: normalizeCivilSchedule(input.schedule),
    effectiveFrom: date(input.effectiveFrom, "effective-from date"),
  };
}

async function readSeries(tx: Sql, id: string, lock: boolean) {
  const rows =
    await tx`SELECT * FROM recurrences WHERE owner_key=${OWNER} AND id=${id} ${lock ? tx`FOR UPDATE` : tx``}`;
  if (!rows[0]) throw new WorkspaceError("Recurrence not found.", 404);
  return mapRecurrence(rows[0]);
}

async function readTemplate(
  tx: Sql,
  mode: RecurrenceMode,
  id: string,
  templateVersion: number,
  lock: boolean,
) {
  const clause = lock ? tx`FOR UPDATE` : tx``;
  if (mode === "project") {
    const rows =
      await tx`SELECT id,version FROM project_templates WHERE owner_key=${OWNER} AND id=${id} ${clause}`;
    if (!rows[0]) throw new WorkspaceError("Project template not found.", 404);
    if (Number(rows[0].version) !== templateVersion)
      throw new WorkspaceError(
        "This template changed. Review the latest version.",
        409,
      );
  } else {
    const rows =
      await tx`SELECT id,version FROM quest_templates WHERE owner_key=${OWNER} AND id=${id} AND project_template_id IS NULL ${clause}`;
    if (!rows[0]) throw new WorkspaceError("Quest template not found.", 404);
    if (Number(rows[0].version) !== templateVersion)
      throw new WorkspaceError(
        "This template changed. Review the latest version.",
        409,
      );
  }
}

async function readTarget(
  tx: Sql,
  id: string | null,
  targetVersion: number | null,
  lock: boolean,
) {
  if (!id) return;
  const clause = lock ? tx`FOR UPDATE` : tx``;
  const rows =
    await tx`SELECT id,state,version FROM projects WHERE owner_key=${OWNER} AND id=${id} ${clause}`;
  if (!rows[0]) throw new WorkspaceError("Target project not found.", 404);
  if (["archived", "done"].includes(String(rows[0].state)))
    throw new WorkspaceError("Template target project is closed.", 409);
  if (Number(rows[0].version) !== targetVersion)
    throw new WorkspaceError(
      "The target project changed. Review the latest version.",
      409,
    );
}

async function greatestOriginal(tx: Sql, recurrenceId: string) {
  const rows =
    await tx`SELECT max(original_scheduled_on) AS greatest FROM recurrence_occurrences WHERE owner_key=${OWNER} AND recurrence_id=${recurrenceId}`;
  return rows[0]?.greatest == null
    ? null
    : String(rows[0].greatest).slice(0, 10);
}

function anchoredSchedule(schedule: CivilSchedule, effectiveFrom: string) {
  if (schedule.endDate && schedule.endDate < effectiveFrom)
    throw new WorkspaceError(
      "Effective-from date is after the schedule end.",
      409,
    );
  return { ...schedule, startDate: effectiveFrom };
}

function payload(
  series: Recurrence,
  input: ReturnType<typeof normalizeInput>,
  greatestOriginalScheduledOn: string | null,
) {
  return {
    action: "series_update",
    recurrenceId: series.id,
    recurrenceVersion: series.version,
    currentTemplateId: series.templateId,
    currentTemplateVersion: series.templateVersion,
    currentTargetProjectId: series.targetProjectId,
    currentTargetProjectVersion: series.targetProjectVersion,
    templateId: input.templateId,
    templateVersion: input.templateVersion,
    targetProjectId: input.targetProjectId,
    targetProjectVersion: input.targetProjectVersion,
    schedule: input.schedule,
    effectiveFrom: input.effectiveFrom,
    greatestOriginalScheduledOn,
  };
}

export async function previewRecurrenceSeriesUpdate(
  input: RecurrenceSeriesUpdateInput,
): Promise<RecurrenceSeriesUpdatePreview> {
  const normalized = normalizeInput(input);
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const series = await readSeries(tx, normalized.recurrenceId, false);
    if (series.state === "archived")
      throw new WorkspaceError(
        "An archived recurrence cannot be updated.",
        409,
      );
    await readTemplate(
      tx,
      series.mode,
      normalized.templateId,
      normalized.templateVersion,
      false,
    );
    await readTarget(
      tx,
      normalized.targetProjectId,
      normalized.targetProjectVersion,
      false,
    );
    const greatest = await greatestOriginal(tx, series.id);
    if (greatest && normalized.effectiveFrom <= greatest)
      throw new WorkspaceError(
        "Effective-from date must be after existing occurrence history.",
        409,
      );
    const schedule = anchoredSchedule(
      normalized.schedule,
      normalized.effectiveFrom,
    );
    const reference = { ...normalized, schedule };
    const preview = calculateOccurrences({
      recurrenceId: series.id,
      schedule,
      evaluationDate: normalized.effectiveFrom,
    });
    const fingerprint = hash(
      payload(series, { ...reference, schedule }, greatest),
    );
    return {
      ...preview,
      recurrenceId: series.id,
      mode: series.mode,
      fingerprint,
      effectiveFrom: normalized.effectiveFrom,
      greatestOriginalScheduledOn: greatest,
      templateId: normalized.templateId,
      templateVersion: normalized.templateVersion,
      targetProjectId: normalized.targetProjectId,
      targetProjectVersion: normalized.targetProjectVersion,
      recurrenceVersion: series.version,
    };
  });
}

export async function updateRecurrenceSeries(
  input: RecurrenceSeriesUpdateInput & {
    requestId: string;
    previewFingerprint: string;
  },
) {
  const normalized = normalizeInput(input);
  const requestId = uuid(input.requestId, "request ID");
  if (!/^[a-f0-9]{64}$/.test(input.previewFingerprint))
    throw new WorkspaceError("Invalid recurrence update preview.", 400);
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`${OWNER}:${requestId}`}, 280))`;
    const receiptRows =
      await tx`SELECT payload_hash,result_json FROM recurrence_receipts WHERE owner_key=${OWNER} AND request_id=${requestId} FOR UPDATE`;
    const series = await readSeries(tx, normalized.recurrenceId, true);
    if (receiptRows[0]) {
      const result = (receiptRows[0].result_json ?? {}) as Row;
      if (
        String(result.recurrenceId) !== series.id ||
        String(result.requestId) !== requestId
      )
        throw new WorkspaceError("The recurrence update receipt changed.", 409);
      return { replayed: true, receipt: result, recurrence: series };
    }
    if (series.version !== normalized.recurrenceVersion)
      throw new WorkspaceError("The recurrence changed. Review it again.", 409);
    if (series.mode === "project" && normalized.targetProjectId)
      throw new WorkspaceError(
        "Project recurrence cannot target a project.",
        400,
      );
    await readTemplate(
      tx,
      series.mode,
      normalized.templateId,
      normalized.templateVersion,
      true,
    );
    await readTarget(
      tx,
      normalized.targetProjectId,
      normalized.targetProjectVersion,
      true,
    );
    const greatest = await greatestOriginal(tx, series.id);
    if (greatest && normalized.effectiveFrom <= greatest)
      throw new WorkspaceError(
        "Effective-from date must be after existing occurrence history.",
        409,
      );
    const schedule = anchoredSchedule(
      normalized.schedule,
      normalized.effectiveFrom,
    );
    const expected = hash(
      payload(series, { ...normalized, schedule }, greatest),
    );
    if (input.previewFingerprint !== expected)
      throw new WorkspaceError(
        "The recurrence update preview is stale. Review it again.",
        409,
      );
    const rows =
      await tx`UPDATE recurrences SET template_id=${normalized.templateId}, template_kind=${series.mode}, template_version=${normalized.templateVersion}, target_project_id=${normalized.targetProjectId}, target_project_version=${normalized.targetProjectVersion}, timezone=${schedule.timezone}, start_date=${schedule.startDate}, end_date=${schedule.endDate}, frequency=${schedule.frequency}, interval=${schedule.interval}, weekdays=${tx.array(schedule.weekdays ?? [])}, month_day=${schedule.monthDay == null ? null : String(schedule.monthDay)}, due_offset_days=${schedule.dueOffsetDays}, version=version+1, updated_at=now() WHERE owner_key=${OWNER} AND id=${series.id} AND version=${series.version} RETURNING *`;
    if (!rows[0])
      throw new WorkspaceError("The recurrence changed. Review it again.", 409);
    const updated = mapRecurrence(rows[0]);
    const result = {
      requestId,
      recurrenceId: series.id,
      recurrenceVersion: updated.version,
      previewFingerprint: expected,
      effectiveFrom: normalized.effectiveFrom,
      greatestOriginalScheduledOn: greatest,
      previousTemplateId: series.templateId,
      previousTemplateVersion: series.templateVersion,
      templateId: updated.templateId,
      templateVersion: updated.templateVersion,
      targetProjectId: updated.targetProjectId,
      targetProjectVersion: updated.targetProjectVersion,
    };
    const normalizedPayload = payload(
      series,
      { ...normalized, schedule },
      greatest,
    );
    await tx`INSERT INTO recurrence_receipts (owner_key,request_id,command,payload_hash,normalized_payload,result_json) VALUES (${OWNER},${requestId},'series_update',${hash(normalizedPayload)},${JSON.stringify(normalizedPayload)}::jsonb,${JSON.stringify(result)}::jsonb)`;
    await tx`INSERT INTO recurrence_events (id,owner_key,recurrence_id,occurrence_id,request_id,event_type,recurrence_version,occurrence_version,instance_version,template_id,template_kind,template_version,payload_hash,details) VALUES (${randomUUID()},${OWNER},${series.id},NULL,${requestId},'recurrence_series_updated',${updated.version},NULL,NULL,${updated.templateId},${series.mode},${updated.templateVersion},${hash(normalizedPayload)},${JSON.stringify({ previousTemplateId: series.templateId, previousTemplateVersion: series.templateVersion, previousTargetProjectId: series.targetProjectId, previousTargetProjectVersion: series.targetProjectVersion, effectiveFrom: normalized.effectiveFrom, greatestOriginalScheduledOn: greatest, schedule })}::jsonb)`;
    return { replayed: false, receipt: result, recurrence: updated };
  });
}
