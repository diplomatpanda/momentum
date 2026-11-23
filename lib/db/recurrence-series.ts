import { randomUUID } from "node:crypto";
import { getDb } from "./client";
import { WorkspaceError } from "../workspace";
import {
  calculateOccurrences,
  normalizeCivilSchedule,
  type CivilPreview,
  type CivilSchedule,
  type CivilScheduleInput,
} from "../recurrence-civil";
import {
  OWNER,
  existingReceipt,
  hash,
  lockedRecurrence,
  normalizeReference,
  positiveVersion,
  readTarget,
  readTemplate,
  recurrenceRow,
  uuid,
  type Recurrence,
  type RecurrenceMode,
  type Sql,
} from "./recurrence";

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

function date(value: unknown, label: string) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new WorkspaceError(`Invalid ${label}.`, 400);
  return value;
}

function normalizeInput(input: RecurrenceSeriesUpdateInput) {
  const recurrenceId = uuid(input.recurrenceId, "recurrence ID");
  const recurrenceVersion = positiveVersion(
    input.recurrenceVersion,
    "recurrence version",
  );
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
  return recurrenceRow(rows[0]);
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

function requestPayload(
  input: ReturnType<typeof normalizeInput>,
  requestId: string,
  schedule: CivilSchedule,
  previewFingerprint: string,
) {
  return {
    action: "series_update",
    requestId,
    recurrenceId: input.recurrenceId,
    recurrenceVersion: input.recurrenceVersion,
    templateId: input.templateId,
    templateVersion: input.templateVersion,
    targetProjectId: input.targetProjectId,
    targetProjectVersion: input.targetProjectVersion,
    schedule,
    effectiveFrom: input.effectiveFrom,
    previewFingerprint,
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
    const reference = normalizeReference({
      mode: series.mode,
      ...normalized,
      schedule,
    });
    await readTemplate(tx, reference, "share");
    await readTarget(tx, reference, "share");
    const preview = calculateOccurrences({
      recurrenceId: series.id,
      schedule,
      evaluationDate: normalized.effectiveFrom,
    });
    const fingerprint = hash(
      payload(series, { ...normalized, schedule }, greatest),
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
  const candidateSchedule = anchoredSchedule(
    normalized.schedule,
    normalized.effectiveFrom,
  );
  const normalizedRequest = requestPayload(
    normalized,
    requestId,
    candidateSchedule,
    input.previewFingerprint,
  );
  const requestHash = hash(normalizedRequest);
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`${OWNER}:${requestId}`}, 280))`;
    const replayRecord = await existingReceipt(tx, requestId, requestHash);
    if (replayRecord) {
      const result = replayRecord.result;
      if (
        String(result.recurrenceId) !== normalized.recurrenceId ||
        String(result.requestId) !== requestId
      )
        throw new WorkspaceError("The recurrence update receipt changed.", 409);
      const recurrence = await lockedRecurrence(tx, normalized.recurrenceId);
      return { replayed: true, receipt: result, recurrence };
    }
    const series = await lockedRecurrence(tx, normalized.recurrenceId);
    if (series.version !== normalized.recurrenceVersion)
      throw new WorkspaceError("The recurrence changed. Review it again.", 409);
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
    const reference = normalizeReference({
      mode: series.mode,
      ...normalized,
      schedule,
    });
    await readTemplate(tx, reference, "update");
    await readTarget(tx, reference, "update");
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
    const updated = recurrenceRow(rows[0]);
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
    await tx`INSERT INTO recurrence_receipts (owner_key,request_id,command,payload_hash,normalized_payload,result_json) VALUES (${OWNER},${requestId},'series_update',${requestHash},${JSON.stringify(normalizedRequest)}::jsonb,${JSON.stringify(result)}::jsonb)`;
    await tx`INSERT INTO recurrence_events (id,owner_key,recurrence_id,occurrence_id,request_id,event_type,recurrence_version,occurrence_version,instance_version,template_id,template_kind,template_version,payload_hash,details) VALUES (${randomUUID()},${OWNER},${series.id},NULL,${requestId},'recurrence_series_updated',${updated.version},NULL,NULL,${updated.templateId},${series.mode},${updated.templateVersion},${requestHash},${JSON.stringify({ previousTemplateId: series.templateId, previousTemplateVersion: series.templateVersion, previousTargetProjectId: series.targetProjectId, previousTargetProjectVersion: series.targetProjectVersion, effectiveFrom: normalized.effectiveFrom, greatestOriginalScheduledOn: greatest, schedule })}::jsonb)`;
    return { replayed: false, receipt: result, recurrence: updated };
  });
}
