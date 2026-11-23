import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";

const runDisposable = Boolean(process.env.TEST_DATABASE_URL);

async function importDal(databaseUrl) {
  const previousDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = databaseUrl;
  const jiti = createJiti(fileURLToPath(import.meta.url), {
    interopDefault: true,
    moduleCache: false,
    alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
  });
  const restore = () => {
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
  };
  try {
    return { dalModule: await jiti.import("../lib/db/recurrence.ts"), restore };
  } catch (error) {
    restore();
    throw error;
  }
}

async function seedRecurrence(
  sql,
  {
    occurrenceKey = "rec:2026-03-02",
    originalScheduledOn = "2026-03-02",
    effectiveDueOn = "2026-03-04",
  } = {},
) {
  const now = "2026-03-01T12:00:00.000Z";
  const templateId = randomUUID();
  const recurrenceId = randomUUID();
  const occurrenceId = randomUUID();
  await sql`
    INSERT INTO project_templates
      (id,owner_key,request_id,name,description,version,created_at,updated_at)
    VALUES
      (${templateId},'local',${randomUUID()},'Recurring project','',3,${now},${now})
  `;
  await sql`
    INSERT INTO recurrences
      (id,owner_key,request_id,mode,template_id,template_kind,template_version,
       timezone,start_date,frequency,interval,weekdays,due_offset_days,state,version)
    VALUES
      (${recurrenceId},'local',${randomUUID()},'project',${templateId},'project',3,
       'UTC','2026-03-02','daily',1,'{}',2,'active',1)
  `;
  await sql`
    INSERT INTO recurrence_occurrences
      (id,owner_key,recurrence_id,occurrence_key,original_scheduled_on,
       effective_scheduled_on,effective_due_on,state,version)
    VALUES
      (${occurrenceId},'local',${recurrenceId},${occurrenceKey},${originalScheduledOn},
       ${originalScheduledOn},${effectiveDueOn},'pending',1)
  `;
  return { recurrenceId, occurrenceId, occurrenceKey };
}

test(
  "recurrence actions skip and reschedule use owner CAS and durable replay",
  { skip: !runDisposable, timeout: 90_000 },
  async () => {
    const { withDisposableDatabase } = await import("./disposable-database.mjs");
    await withDisposableDatabase("m13_recur_act", async ({ sql, url }) => {
      const loaded = await importDal(url);
      try {
        const { skipRecurrenceOccurrence, rescheduleRecurrenceOccurrence } =
          loaded.dalModule;
        const seeded = await seedRecurrence(sql);
        const requestId = randomUUID();
        const skipped = await skipRecurrenceOccurrence({
          requestId,
          recurrenceId: seeded.recurrenceId,
          recurrenceVersion: 1,
          occurrenceKey: seeded.occurrenceKey,
          occurrenceVersion: 1,
          reason: "Owner reviewed: not needed this cycle.",
        });
        assert.equal(skipped.replayed, false);
        assert.equal(skipped.occurrence.state, "skipped");
        const replay = await skipRecurrenceOccurrence({
          requestId,
          recurrenceId: seeded.recurrenceId,
          recurrenceVersion: 1,
          occurrenceKey: seeded.occurrenceKey,
          occurrenceVersion: 1,
          reason: "Owner reviewed: not needed this cycle.",
        });
        assert.equal(replay.replayed, true);
        await assert.rejects(
          skipRecurrenceOccurrence({
            requestId,
            recurrenceId: seeded.recurrenceId,
            recurrenceVersion: 1,
            occurrenceKey: seeded.occurrenceKey,
            occurrenceVersion: 1,
            reason: "Changed reason",
          }),
          /reused with different inputs/i,
        );
        const [{ events, receipts }] = await sql`
          SELECT
            (SELECT count(*) FROM recurrence_events)::int AS events,
            (SELECT count(*) FROM recurrence_receipts)::int AS receipts
        `;
        assert.equal(events, 1);
        assert.equal(receipts, 1);

        const resched = await seedRecurrence(sql, {
          occurrenceKey: "rec:2026-03-03",
          originalScheduledOn: "2026-03-03",
          effectiveDueOn: "2026-03-05",
        });
        const rescheduleRequest = randomUUID();
        const moved = await rescheduleRecurrenceOccurrence({
          requestId: rescheduleRequest,
          recurrenceId: resched.recurrenceId,
          recurrenceVersion: 1,
          occurrenceKey: resched.occurrenceKey,
          occurrenceVersion: 1,
          effectiveScheduledOn: "2026-03-05",
        });
        assert.equal(moved.occurrence.effectiveScheduledOn, "2026-03-05");
        assert.equal(moved.occurrence.effectiveDueOn, "2026-03-07");
        const movedReplay = await rescheduleRecurrenceOccurrence({
          requestId: rescheduleRequest,
          recurrenceId: resched.recurrenceId,
          recurrenceVersion: 1,
          occurrenceKey: resched.occurrenceKey,
          occurrenceVersion: 1,
          effectiveScheduledOn: "2026-03-05",
        });
        assert.equal(movedReplay.replayed, true);
        await assert.rejects(
          rescheduleRecurrenceOccurrence({
            requestId: randomUUID(),
            recurrenceId: resched.recurrenceId,
            recurrenceVersion: 1,
            occurrenceKey: resched.occurrenceKey,
            occurrenceVersion: 1,
            effectiveScheduledOn: "2026-03-06",
          }),
          /occurrence changed/i,
        );
        const [{ original, effective, version }] = await sql`
          SELECT original_scheduled_on::text AS original,
                 effective_scheduled_on::text AS effective, version
          FROM recurrence_occurrences
          WHERE id=${resched.occurrenceId}
        `;
        assert.equal(original, "2026-03-03");
        assert.equal(effective, "2026-03-05");
        assert.equal(Number(version), 2);
      } finally {
        loaded.restore();
      }
    });
  },
);

test(
  "reschedule rejects effective-date collision atomically",
  { skip: !runDisposable, timeout: 90_000 },
  async () => {
    const { withDisposableDatabase } = await import("./disposable-database.mjs");
    await withDisposableDatabase("m13_recur_collision", async ({ sql, url }) => {
      const loaded = await importDal(url);
      try {
        const { rescheduleRecurrenceOccurrence } = loaded.dalModule;
        const first = await seedRecurrence(sql, { occurrenceKey: "rec:first" });
        const secondId = randomUUID();
        await sql`
          INSERT INTO recurrence_occurrences
            (id,owner_key,recurrence_id,occurrence_key,original_scheduled_on,
             effective_scheduled_on,effective_due_on,state,version)
          VALUES
            (${secondId},'local',${first.recurrenceId},'rec:second','2026-03-03',
             '2026-03-03','2026-03-05','pending',1)
        `;
        const second = {
          recurrenceId: first.recurrenceId,
          occurrenceId: secondId,
          occurrenceKey: "rec:second",
        };
        await assert.rejects(
          rescheduleRecurrenceOccurrence({
            requestId: randomUUID(),
            recurrenceId: second.recurrenceId,
            recurrenceVersion: 1,
            occurrenceKey: second.occurrenceKey,
            occurrenceVersion: 1,
            effectiveScheduledOn: "2026-03-02",
          }),
          /effective occurrence date is already used/i,
        );
        const [{ version, eventCount, receiptCount }] = await sql`
          SELECT o.version,
            (SELECT count(*) FROM recurrence_events WHERE recurrence_id=${second.recurrenceId})::int AS "eventCount",
            (SELECT count(*) FROM recurrence_receipts)::int AS "receiptCount"
          FROM recurrence_occurrences o WHERE o.id=${second.occurrenceId}
        `;
        assert.equal(Number(version), 1);
        assert.equal(eventCount, 0);
        assert.equal(receiptCount, 0);
        assert.ok(first.occurrenceId);
      } finally {
        loaded.restore();
      }
    });
  },
);

test(
  "materialized quest reschedule fences active runs and keeps the instance CAS",
  { skip: !runDisposable, timeout: 90_000 },
  async () => {
    const { withDisposableDatabase } = await import("./disposable-database.mjs");
    await withDisposableDatabase("m13_recur_run", async ({ sql, url }) => {
      const loaded = await importDal(url);
      try {
        const { rescheduleRecurrenceOccurrence } = loaded.dalModule;
        const now = "2026-03-01T12:00:00.000Z";
        const templateId = randomUUID();
        const recurrenceId = randomUUID();
        const occurrenceId = randomUUID();
        const questId = randomUUID();
        const generatedRequestId = randomUUID();
        await sql`
          INSERT INTO quest_templates
            (id,owner_key,request_id,project_template_id,title,notes,estimate_minutes,
             position,version,created_at,updated_at)
          VALUES
            (${templateId},'local',${randomUUID()},NULL,'Recurring quest','',15,0,2,${now},${now})
        `;
        await sql`
          INSERT INTO recurrences
            (id,owner_key,request_id,mode,template_id,template_kind,template_version,
             timezone,start_date,frequency,interval,weekdays,due_offset_days,state,version)
          VALUES
            (${recurrenceId},'local',${randomUUID()},'quest',${templateId},'quest',2,
             'UTC','2026-03-02','daily',1,'{}',2,'active',1)
        `;
        await sql.begin(async (tx) => {
          await tx`
            INSERT INTO quests
              (id,owner_key,request_id,project_id,title,notes,estimate_minutes,status,
               created_at,updated_at,version,recurrence_id,recurrence_occurrence_key,
               recurrence_generated_request_id)
            VALUES
              (${questId},'local',${generatedRequestId},NULL,'Generated quest','',15,'ready',
               ${now},${now},1,${recurrenceId},'rec:2026-03-02',${generatedRequestId})
          `;
          await tx`
            INSERT INTO recurrence_occurrences
              (id,owner_key,recurrence_id,occurrence_key,original_scheduled_on,
               effective_scheduled_on,effective_due_on,state,version,instance_quest_id,
               generated_quest_request_id)
            VALUES
              (${occurrenceId},'local',${recurrenceId},'rec:2026-03-02','2026-03-02',
               '2026-03-02','2026-03-04','materialized',1,${questId},${generatedRequestId})
          `;
        });
        await sql`
          INSERT INTO agent_runs
            (id,owner_key,quest_id,agent_id,request_id,scenario,status,scope)
          VALUES
            (${randomUUID()},'local',${questId},
             'b2d3b6a5-9e68-4f49-8c1d-5c2f3e0d7a01',${randomUUID()},
             'draft','running','{}'::jsonb)
        `;
        await assert.rejects(
          rescheduleRecurrenceOccurrence({
            requestId: randomUUID(),
            recurrenceId,
            recurrenceVersion: 1,
            occurrenceKey: "rec:2026-03-02",
            occurrenceVersion: 1,
            effectiveScheduledOn: "2026-03-05",
            instanceVersion: 1,
          }),
          /active run/i,
        );
        const [{ version, eventCount, receiptCount }] = await sql`
          SELECT o.version,
            (SELECT count(*) FROM recurrence_events WHERE recurrence_id=${recurrenceId})::int AS "eventCount",
            (SELECT count(*) FROM recurrence_receipts)::int AS "receiptCount"
          FROM recurrence_occurrences o WHERE o.id=${occurrenceId}
        `;
        assert.equal(Number(version), 1);
        assert.equal(eventCount, 0);
        assert.equal(receiptCount, 0);
        await sql`UPDATE agent_runs SET status='cancelled', updated_at=now()
          WHERE quest_id=${questId}`;
        const moved = await rescheduleRecurrenceOccurrence({
          requestId: randomUUID(),
          recurrenceId,
          recurrenceVersion: 1,
          occurrenceKey: "rec:2026-03-02",
          occurrenceVersion: 1,
          effectiveScheduledOn: "2026-03-05",
          instanceVersion: 1,
        });
        assert.equal(moved.receipt.instanceVersion, 2);
        const [{ questVersion }] = await sql`
          SELECT version AS "questVersion" FROM quests WHERE id=${questId}
        `;
        assert.equal(Number(questVersion), 2);
      } finally {
        loaded.restore();
      }
    });
  },
);
