import { createHash, randomUUID } from "node:crypto";
import { getDb } from "./client";
import { WorkspaceError } from "../workspace";
import {
  civilDateInTimezone,
  latestDueOccurrence,
  normalizeCivilSchedule,
  type CivilSchedule,
  type CivilScheduleInput,
} from "../recurrence-civil";

type Row = Record<string, unknown>;
type Sql = ReturnType<typeof getDb>["sql"];
export type RecurringTaskInput = {
  requestId: string; title: string; projectId?: string | null;
  questGroupId?: string | null; schedule: CivilScheduleInput;
};
export type RecurringTaskUpdateInput = RecurringTaskInput & { version: number };
export type CompleteRecurringTaskInput = {
  requestId: string; id: string; version: number;
  occurrenceId: string; occurrenceVersion: number;
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function uuid(value: string, label: string) {
  if (!uuidPattern.test(value)) throw new WorkspaceError(`Invalid ${label}.`, 400);
  return value;
}
function date(value: unknown) {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
}
function iso(value: unknown) {
  return value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
}
function hash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}
function scheduleFor(row: Row): CivilSchedule {
  const monthDay = row.month_day == null ? undefined : row.month_day === "last" ? "last" : Number(row.month_day);
  return {
    timezone: String(row.timezone), startDate: date(row.start_date),
    endDate: row.end_date == null ? null : date(row.end_date),
    frequency: String(row.frequency) as CivilSchedule["frequency"],
    interval: Number(row.schedule_interval),
    weekdays: Array.isArray(row.weekdays) ? row.weekdays.map(String) as NonNullable<CivilSchedule["weekdays"]> : [],
    ...(monthDay === undefined ? {} : { monthDay }),
    dueOffsetDays: Number(row.due_offset_days),
  };
}
function occurrenceView(row: Row) {
  return {
    id: String(row.id), scheduledOn: date(row.scheduled_on), dueOn: date(row.due_on),
    state: String(row.state) as "needs_doing" | "complete",
    completedAt: row.completed_at == null ? null : iso(row.completed_at),
    version: Number(row.version),
  };
}
function recurringTaskView(row: Row, occurrence: Row | null = null) {
  return {
    id: String(row.id), requestId: String(row.request_id), title: String(row.title),
    projectId: row.project_id == null ? null : String(row.project_id),
    questGroupId: row.quest_group_id == null ? null : String(row.quest_group_id),
    legacyRecurrenceId: row.legacy_recurrence_id == null ? null : String(row.legacy_recurrence_id),
    schedule: scheduleFor(row),
    state: String(row.state) as "waiting_to_schedule" | "needs_doing" | "archived",
    version: Number(row.version),
    archivedAt: row.archived_at == null ? null : iso(row.archived_at),
    currentOccurrence: occurrence ? occurrenceView(occurrence) : null,
    createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
  };
}
function normalize(input: RecurringTaskInput) {
  if (typeof input.title !== "string" || !input.title.trim() || input.title.trim().length > 160)
    throw new WorkspaceError("Provide a recurring task name (up to 160 characters).", 400);
  const projectId = input.projectId ? uuid(input.projectId, "project ID") : null;
  const questGroupId = input.questGroupId ? uuid(input.questGroupId, "quest ID") : null;
  return { title: input.title.trim(), projectId, questGroupId, schedule: normalizeCivilSchedule(input.schedule) };
}
async function validateParents(tx: Sql, projectId: string | null, questGroupId: string | null) {
  if (projectId) {
    const rows = await tx`SELECT id FROM projects WHERE owner_key='local' AND id=${projectId}`;
    if (!rows[0]) throw new WorkspaceError("Project not found.", 404);
  }
  if (questGroupId) {
    const rows = await tx`SELECT id FROM quest_groups WHERE owner_key='local' AND id=${questGroupId}`;
    if (!rows[0]) throw new WorkspaceError("Quest not found.", 404);
  }
}
async function receipt(tx: Sql, requestId: string, command: string, payloadHash: string) {
  const rows = await tx`SELECT command,payload_hash,result_json FROM recurring_task_receipts
    WHERE owner_key='local' AND request_id=${requestId}`;
  if (!rows[0]) return null;
  if (rows[0].command !== command || rows[0].payload_hash !== payloadHash)
    throw new WorkspaceError("This request ID was already used.", 409);
  return rows[0].result_json as Record<string, unknown>;
}
async function saveReceipt(tx: Sql, requestId: string, command: string, taskId: string, payloadHash: string, result: Record<string, unknown>) {
  await tx`INSERT INTO recurring_task_receipts
    (owner_key,request_id,command,task_id,payload_hash,result_json)
    VALUES ('local',${requestId},${command},${taskId},${payloadHash},${tx.json(result as never)})`;
}
async function openOccurrence(tx: Sql, taskId: string, lock = false) {
  const rows = await tx`SELECT * FROM recurring_task_occurrences
    WHERE owner_key='local' AND recurring_task_id=${taskId} AND state='needs_doing'
    ${lock ? tx`FOR UPDATE` : tx``}`;
  return (rows[0] as Row | undefined) ?? null;
}
async function reconcile(tx: Sql, taskId: string) {
  const rows = await tx`SELECT * FROM recurring_tasks WHERE owner_key='local' AND id=${taskId} FOR UPDATE`;
  const task = rows[0] as Row | undefined;
  if (!task || task.state === "archived") return task ?? null;
  const open = await openOccurrence(tx, taskId);
  if (open) {
    if (task.state === "needs_doing") return task;
    const updated = await tx`UPDATE recurring_tasks SET state='needs_doing',updated_at=now(),version=version+1
      WHERE owner_key='local' AND id=${taskId} RETURNING *`;
    return updated[0] as Row;
  }
  const today = civilDateInTimezone(new Date(), String(task.timezone));
  const due = latestDueOccurrence({
    recurrenceId: taskId, schedule: scheduleFor(task), evaluationDate: today,
    afterDate: task.last_satisfied_on == null ? null : date(task.last_satisfied_on),
  });
  if (due) {
    await tx`INSERT INTO recurring_task_occurrences
      (id,owner_key,recurring_task_id,occurrence_key,scheduled_on,due_on,state,version)
      VALUES (${randomUUID()},'local',${taskId},${due.occurrenceKey},
        ${due.originalScheduledOn}::date,${due.effectiveDueOn}::date,'needs_doing',1)
      ON CONFLICT (owner_key,recurring_task_id,occurrence_key) DO NOTHING`;
    const updated = await tx`UPDATE recurring_tasks SET state='needs_doing',updated_at=now(),version=version+1
      WHERE owner_key='local' AND id=${taskId} AND state<>'needs_doing' RETURNING *`;
    return (updated[0] as Row | undefined) ?? task;
  }
  if (task.state !== "waiting_to_schedule") {
    const updated = await tx`UPDATE recurring_tasks SET state='waiting_to_schedule',updated_at=now(),version=version+1
      WHERE owner_key='local' AND id=${taskId} RETURNING *`;
    return updated[0] as Row;
  }
  return task;
}
async function readTask(tx: Sql, taskId: string) {
  const rows = await tx`SELECT t.*,o.id AS occurrence_id,o.scheduled_on,o.due_on,
    o.state AS occurrence_state,o.completed_at,o.version AS occurrence_version
    FROM recurring_tasks t
    LEFT JOIN recurring_task_occurrences o
      ON o.owner_key=t.owner_key AND o.recurring_task_id=t.id AND o.state='needs_doing'
      AND t.state<>'archived'
    WHERE t.owner_key='local' AND t.id=${taskId}`;
  const row = rows[0] as Row | undefined;
  if (!row) return null;
  const occurrence = row.occurrence_id == null ? null : {
    id: row.occurrence_id, scheduled_on: row.scheduled_on, due_on: row.due_on,
    state: row.occurrence_state, completed_at: row.completed_at, version: row.occurrence_version,
  };
  return recurringTaskView(row, occurrence as Row | null);
}
async function withHistory(tx: Sql, taskId: string, row: Row) {
  const task = await readTask(tx, taskId);
  if (!task) return null;
  const history = await tx`SELECT id,scheduled_on,due_on,state,completed_at,version
    FROM recurring_task_occurrences WHERE owner_key='local' AND recurring_task_id=${taskId}
    ORDER BY scheduled_on DESC,id DESC LIMIT 20`;
  const legacyHistory = row.legacy_recurrence_id == null ? [] : await tx`
    SELECT o.id,o.original_scheduled_on,o.effective_due_on,o.state,o.instance_quest_id,
      q.title AS instance_title,q.status AS instance_status
    FROM recurrence_occurrences o
    LEFT JOIN quests q ON q.owner_key=o.owner_key AND q.id=o.instance_quest_id
    WHERE o.owner_key='local' AND o.recurrence_id=${String(row.legacy_recurrence_id)}
    ORDER BY o.original_scheduled_on DESC,o.id DESC LIMIT 20`;
  return {
    ...task,
    history: history.map((item) => ({ source: "recurring_task", ...occurrenceView(item as Row) })),
    legacyHistory: legacyHistory.map((item) => ({
      source: "legacy_recurrence", id: String(item.id),
      scheduledOn: date(item.original_scheduled_on), dueOn: date(item.effective_due_on),
      state: String(item.state), taskId: item.instance_quest_id == null ? null : String(item.instance_quest_id),
      taskTitle: item.instance_title == null ? null : String(item.instance_title),
      taskStatus: item.instance_status == null ? null : String(item.instance_status),
    })),
  };
}
export async function createRecurringTask(input: RecurringTaskInput) {
  uuid(input.requestId, "request ID");
  const value = normalize(input);
  const payloadHash = hash(value);
  const id = randomUUID();
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const replay = await receipt(tx, input.requestId, "create", payloadHash);
    if (replay) return { recurringTask: replay.recurringTask, created: false };
    await validateParents(tx, value.projectId, value.questGroupId);
    const s = value.schedule;
    await tx`INSERT INTO recurring_tasks
      (id,owner_key,request_id,title,project_id,quest_group_id,timezone,start_date,end_date,
       frequency,schedule_interval,weekdays,month_day,due_offset_days,state,version)
      VALUES (${id},'local',${input.requestId},${value.title},${value.projectId},${value.questGroupId},
       ${s.timezone},${s.startDate}::date,${s.endDate}::date,${s.frequency},${s.interval},
       ${s.weekdays ?? []},${s.monthDay == null ? null : String(s.monthDay)},${s.dueOffsetDays},
       'waiting_to_schedule',1)`;
    await reconcile(tx, id);
    const task = await readTask(tx, id);
    await saveReceipt(tx, input.requestId, "create", id, payloadHash, { recurringTask: task });
    return { recurringTask: task, created: true };
  });
}
export async function updateRecurringTask(idInput: string, input: RecurringTaskUpdateInput) {
  const id = uuid(idInput, "recurring task ID");
  uuid(input.requestId, "request ID");
  if (!Number.isSafeInteger(input.version) || input.version < 1)
    throw new WorkspaceError("Invalid recurring task version.", 400);
  const value = normalize(input);
  const payloadHash = hash({ ...value, version: input.version });
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const replay = await receipt(tx, input.requestId, "update", payloadHash);
    if (replay) return { recurringTask: replay.recurringTask, updated: false };
    const rows = await tx`SELECT * FROM recurring_tasks WHERE owner_key='local' AND id=${id} FOR UPDATE`;
    const current = rows[0] as Row | undefined;
    if (!current) throw new WorkspaceError("Recurring task not found.", 404);
    if (current.state === "archived") throw new WorkspaceError("Restore this recurring task before editing it.", 409);
    if (Number(current.version) !== input.version) throw new WorkspaceError("This recurring task changed. Reload and try again.", 409);
    await validateParents(tx, value.projectId, value.questGroupId);
    const s = value.schedule;
    await tx`UPDATE recurring_tasks SET title=${value.title},project_id=${value.projectId},
      quest_group_id=${value.questGroupId},timezone=${s.timezone},start_date=${s.startDate}::date,
      end_date=${s.endDate}::date,frequency=${s.frequency},schedule_interval=${s.interval},
      weekdays=${s.weekdays ?? []},month_day=${s.monthDay == null ? null : String(s.monthDay)},
      due_offset_days=${s.dueOffsetDays},updated_at=now(),version=version+1
      WHERE owner_key='local' AND id=${id}`;
    await reconcile(tx, id);
    const task = await readTask(tx, id);
    await saveReceipt(tx, input.requestId, "update", id, payloadHash, { recurringTask: task });
    return { recurringTask: task, updated: true };
  });
}
export async function listRecurringTasks() {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const rows = await tx`SELECT * FROM recurring_tasks WHERE owner_key='local'
      ORDER BY CASE WHEN state='needs_doing' THEN 0 WHEN state='waiting_to_schedule' THEN 1 ELSE 2 END,
      created_at,id`;
    const tasks = [];
    for (const row of rows as Row[]) {
      const id = String(row.id);
      if (row.state !== "archived") await reconcile(tx, id);
      const current = await tx`SELECT * FROM recurring_tasks WHERE owner_key='local' AND id=${id}`;
      if (current[0]) tasks.push(await withHistory(tx, id, current[0]));
    }
    return tasks;
  });
}
export async function completeRecurringTask(input: CompleteRecurringTaskInput) {
  uuid(input.requestId, "request ID");
  const id = uuid(input.id, "recurring task ID");
  uuid(input.occurrenceId, "occurrence ID");
  if (!Number.isSafeInteger(input.version) || input.version < 1 ||
      !Number.isSafeInteger(input.occurrenceVersion) || input.occurrenceVersion < 1)
    throw new WorkspaceError("Invalid recurring task version.", 400);
  const payloadHash = hash({ id, version: input.version, occurrenceId: input.occurrenceId, occurrenceVersion: input.occurrenceVersion });
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const rows = await tx`SELECT * FROM recurring_tasks WHERE owner_key='local' AND id=${id} FOR UPDATE`;
    const task = rows[0] as Row | undefined;
    if (!task) throw new WorkspaceError("Recurring task not found.", 404);
    const replay = await receipt(tx, input.requestId, "complete", payloadHash);
    if (replay) return { recurringTask: replay.recurringTask, completed: false };
    if (task.state !== "needs_doing" || Number(task.version) !== input.version)
      throw new WorkspaceError("This recurring task changed. Reload and try again.", 409);
    const occurrences = await tx`SELECT * FROM recurring_task_occurrences
      WHERE owner_key='local' AND recurring_task_id=${id} AND id=${input.occurrenceId} FOR UPDATE`;
    const occurrence = occurrences[0] as Row | undefined;
    if (!occurrence || occurrence.state !== "needs_doing" || Number(occurrence.version) !== input.occurrenceVersion)
      throw new WorkspaceError("This due item changed. Reload and try again.", 409);
    const now = new Date().toISOString();
    const satisfiedOn = civilDateInTimezone(new Date(now), String(task.timezone));
    await tx`UPDATE recurring_task_occurrences SET state='complete',completed_at=${now},
      updated_at=${now},version=version+1
      WHERE owner_key='local' AND id=${input.occurrenceId} AND version=${input.occurrenceVersion}`;
    await tx`UPDATE recurring_tasks SET state='waiting_to_schedule',last_satisfied_on=${satisfiedOn}::date,
      updated_at=${now},version=version+1
      WHERE owner_key='local' AND id=${id} AND version=${input.version}`;
    const result = await readTask(tx, id);
    await saveReceipt(tx, input.requestId, "complete", id, payloadHash, { recurringTask: result });
    return { recurringTask: result, completed: true };
  });
}
async function setArchived(
  idInput: string,
  requestIdInput: string,
  version: number,
  action: "archive" | "restore",
) {
  const id = uuid(idInput, "recurring task ID");
  const requestId = uuid(requestIdInput, "request ID");
  if (!Number.isSafeInteger(version) || version < 1) throw new WorkspaceError("Invalid recurring task version.", 400);
  const payloadHash = hash({ id, version });
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    const rows = await tx`SELECT * FROM recurring_tasks WHERE owner_key='local' AND id=${id} FOR UPDATE`;
    const task = rows[0] as Row | undefined;
    if (!task) throw new WorkspaceError("Recurring task not found.", 404);
    const replay = await receipt(tx, requestId, action, payloadHash);
    if (replay) return { recurringTask: replay.recurringTask, changed: false };
    if (Number(task.version) !== version) throw new WorkspaceError("This recurring task changed. Reload and try again.", 409);
    let changed = true;
    if (action === "archive") {
      if (task.state === "archived") changed = false;
      else await tx`UPDATE recurring_tasks SET archived_from_state=${String(task.state)},state='archived',
        archived_at=now(),updated_at=now(),version=version+1 WHERE owner_key='local' AND id=${id}`;
    } else {
      if (task.state !== "archived") throw new WorkspaceError("This recurring task is not archived.", 409);
      await tx`UPDATE recurring_tasks SET state=COALESCE(archived_from_state,'waiting_to_schedule'),
        archived_from_state=NULL,archived_at=NULL,updated_at=now(),version=version+1
        WHERE owner_key='local' AND id=${id}`;
      await reconcile(tx, id);
    }
    const result = await readTask(tx, id);
    await saveReceipt(tx, requestId, action, id, payloadHash, { recurringTask: result });
    return { recurringTask: result, changed };
  });
}
export async function archiveRecurringTask(id: string, requestId: string, version: number) {
  return setArchived(id, requestId, version, "archive");
}
export async function restoreRecurringTask(id: string, requestId: string, version: number) {
  return setArchived(id, requestId, version, "restore");
}
