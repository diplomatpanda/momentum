import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";
import { withDisposableDatabase } from "./disposable-database.mjs";

const canUseDatabase = Boolean(process.env.TEST_DATABASE_URL);
async function importRecurringTasks(databaseUrl) {
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = databaseUrl;
  const jiti = createJiti(fileURLToPath(import.meta.url), {
    interopDefault: true,
    moduleCache: false,
    alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
  });
  try {
    const module = await jiti.import("../lib/db/recurring-tasks.ts");
    const recurrence = await jiti.import("../lib/db/recurrence.ts");
    return {
      module,
      recurrence,
      restore() {
        if (previous === undefined) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = previous;
      },
    };
  } catch (error) {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
    throw error;
  }
}
function todayUTC() { return new Date().toISOString().slice(0, 10); }
function schedule(startDate = todayUTC()) {
  return { timezone: "UTC", startDate, endDate: null, frequency: "daily", interval: 1, dueOffsetDays: 0 };
}

test(
  "recurring tasks reconcile one due item and wait after completion",
  { skip: !canUseDatabase, timeout: 120_000 },
  async () => {
    await withDisposableDatabase("recurring_tasks", async ({ sql, url }) => {
      const loaded = await importRecurringTasks(url);
      try {
        const {
          createRecurringTask,
          listRecurringTasks,
          completeRecurringTask,
          archiveRecurringTask,
          restoreRecurringTask,
        } = loaded.module;
        const created = await createRecurringTask({
          requestId: randomUUID(), title: "Water the seedlings", schedule: schedule(),
        });
        assert.equal(created.created, true);
        assert.equal(created.recurringTask.state, "needs_doing");
        assert.equal(created.recurringTask.currentOccurrence.state, "needs_doing");

        const firstList = await listRecurringTasks();
        const secondList = await listRecurringTasks();
        assert.equal(firstList.length, 1);
        assert.equal(secondList.length, 1);
        assert.equal(firstList[0].currentOccurrence.id, secondList[0].currentOccurrence.id);
        assert.equal(
          Number((await sql`SELECT count(*) AS count FROM recurring_task_occurrences WHERE recurring_task_id=${created.recurringTask.id}`)[0].count),
          1,
        );

        const completion = {
          requestId: randomUUID(), id: created.recurringTask.id,
          version: created.recurringTask.version,
          occurrenceId: created.recurringTask.currentOccurrence.id,
          occurrenceVersion: created.recurringTask.currentOccurrence.version,
        };
        const completed = await completeRecurringTask(completion);
        assert.equal(completed.recurringTask.state, "waiting_to_schedule");
        assert.equal(completed.recurringTask.currentOccurrence, null);
        const replay = await completeRecurringTask(completion);
        assert.equal(replay.completed, false);
        assert.equal(replay.recurringTask.state, "waiting_to_schedule");

        const afterCompletion = await listRecurringTasks();
        assert.equal(afterCompletion[0].state, "waiting_to_schedule");
        assert.equal(afterCompletion[0].currentOccurrence, null);
        assert.equal(afterCompletion[0].history[0].state, "complete");
        assert.equal(
          Number((await sql`SELECT count(*) AS count FROM recurring_task_occurrences WHERE recurring_task_id=${created.recurringTask.id}`)[0].count),
          1,
        );

        const archiveRequestId = randomUUID();
        const archived = await archiveRecurringTask(
          created.recurringTask.id,
          archiveRequestId,
          completed.recurringTask.version,
        );
        assert.equal(archived.recurringTask.state, "archived");
        assert.equal(archived.recurringTask.currentOccurrence, null);
        const archiveReplay = await archiveRecurringTask(
          created.recurringTask.id,
          archiveRequestId,
          completed.recurringTask.version,
        );
        assert.equal(archiveReplay.changed, false);
        assert.equal(archiveReplay.recurringTask.state, "archived");

        const restoreRequestId = randomUUID();
        const restored = await restoreRecurringTask(
          created.recurringTask.id,
          restoreRequestId,
          archived.recurringTask.version,
        );
        assert.equal(restored.recurringTask.state, "waiting_to_schedule");
        const restoreReplay = await restoreRecurringTask(
          created.recurringTask.id,
          restoreRequestId,
          archived.recurringTask.version,
        );
        assert.equal(restoreReplay.changed, false);
        assert.equal(restoreReplay.recurringTask.state, "waiting_to_schedule");
      } finally { loaded.restore(); }
    });
  },
);
test(
  "0080 migrates quest routines with history, leaves project sequences, and is repeatable",
  { skip: !canUseDatabase, timeout: 120_000 },
  async () => {
    await withDisposableDatabase("recurring_task_migration", async ({ sql, url }) => {
      const loaded = await importRecurringTasks(url);
      try {
        const now = new Date().toISOString();
        const questTemplateId = randomUUID();
        const projectTemplateId = randomUUID();
        const activeId = randomUUID();
        const pausedId = randomUUID();
        const projectId = randomUUID();
        await sql.unsafe(
          "INSERT INTO quest_templates (id,owner_key,request_id,project_template_id,title,notes,position,version,created_at,updated_at) VALUES ($1,'local',$2,NULL,'Water the seedlings','',0,1,$3,$3)",
          [questTemplateId, randomUUID(), now],
        );
        await sql.unsafe(
          "INSERT INTO project_templates (id,owner_key,request_id,name,description,version,created_at,updated_at) VALUES ($1,'local',$2,'Quarterly garden','',1,$3,$3)",
          [projectTemplateId, randomUUID(), now],
        );
        async function insertRecurrence(id, mode, templateId, state) {
          await sql.unsafe(
            "INSERT INTO recurrences (id,owner_key,request_id,mode,template_id,template_kind,template_version,target_project_id,target_project_version,timezone,start_date,end_date,frequency,interval,weekdays,month_day,due_offset_days,state,version,created_at,updated_at) VALUES ($1,'local',$2,$3,$4,$3::text,$5,NULL,NULL,'UTC','2024-01-01',NULL,'daily',1,'{}',NULL,0,$6,1,$7,$7)",
            [id, randomUUID(), mode, templateId, 1, state, now],
          );
        }
        await insertRecurrence(activeId, "quest", questTemplateId, "active");
        await insertRecurrence(pausedId, "quest", questTemplateId, "paused");
        await insertRecurrence(projectId, "project", projectTemplateId, "active");
        await sql.unsafe(
          "INSERT INTO recurrence_occurrences (id,owner_key,recurrence_id,occurrence_key,original_scheduled_on,effective_scheduled_on,effective_due_on,state,version) VALUES ($1,'local',$2,'older-skip','2026-01-03','2026-01-03','2026-01-03','skipped',1)",
          [randomUUID(), activeId],
        );
        const scheduledOn = todayUTC();
        const occurrenceKey = "legacy-" + scheduledOn;
        const instanceQuestId = randomUUID();
        const generatedRequestId = randomUUID();
        await sql.begin(async (tx) => {
          await tx.unsafe(
            "INSERT INTO quests (id,owner_key,request_id,project_id,title,notes,status,created_at,updated_at,version,recurrence_id,recurrence_occurrence_key,recurrence_generated_request_id) VALUES ($1,'local',$2,NULL,'Water the seedlings','','ready',$3,$3,1,$4,$5,$6)",
            [instanceQuestId, randomUUID(), now, activeId, occurrenceKey, generatedRequestId],
          );
          await tx.unsafe(
            "INSERT INTO recurrence_occurrences (id,owner_key,recurrence_id,occurrence_key,original_scheduled_on,effective_scheduled_on,effective_due_on,state,version,instance_quest_id,generated_quest_request_id) VALUES ($1,'local',$2,$3,$4::date,$4::date,$4::date,'materialized',1,$5,$6)",
            [randomUUID(), activeId, occurrenceKey, scheduledOn, instanceQuestId, generatedRequestId],
          );
        });
        const { readFile } = await import("node:fs/promises");
        const migration = await readFile(
          new URL("../migrations/0080_recurring_tasks.sql", import.meta.url),
          "utf8",
        );
        const insertAt = migration.indexOf("INSERT INTO recurring_tasks (");
        assert.ok(insertAt >= 0);
        await sql.unsafe(migration.slice(insertAt));

        const migrated = await sql.unsafe(
          "SELECT legacy_recurrence_id,title,state,last_satisfied_on FROM recurring_tasks ORDER BY legacy_recurrence_id",
        );
        assert.equal(migrated.length, 2);
        const active = migrated.find((row) => row.legacy_recurrence_id === activeId);
        const paused = migrated.find((row) => row.legacy_recurrence_id === pausedId);
        assert.equal(active.title, "Water the seedlings");
        assert.equal(active.state, "waiting_to_schedule");
        assert.equal(String(active.last_satisfied_on).slice(0, 10), "2026-01-03");
        assert.equal(paused.state, "archived");
        assert.equal(Number((await sql.unsafe("SELECT count(*) AS count FROM quests WHERE id=$1 AND archived_at IS NOT NULL", [instanceQuestId]))[0].count), 1);
        assert.equal(Number((await sql.unsafe("SELECT count(*) AS count FROM recurrences WHERE mode='project'"))[0].count), 1);
        assert.equal((await loaded.recurrence.listRecurrences({ limit: 20 })).items.length, 1);

        await sql.unsafe(migration.slice(insertAt));
        assert.equal(Number((await sql.unsafe("SELECT count(*) AS count FROM recurring_tasks"))[0].count), 2);
        assert.equal(Number((await sql.unsafe("SELECT count(*) AS count FROM recurrence_occurrences WHERE recurrence_id=$1", [activeId]))[0].count), 2);
      } finally {
        loaded.restore();
      }
    });
  },
);
