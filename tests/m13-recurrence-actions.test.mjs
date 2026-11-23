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
    return {
      dalModule: await jiti.import("../lib/db/recurrence.ts"),
      loadRuns: () => jiti.import("../lib/db/runs.ts"),
      restore,
    };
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
    const { withRecurrenceDatabase } =
      await import("./m13-recurrence-fixture.mjs");
    await withRecurrenceDatabase("m13_recur_act", async ({ sql, url }) => {
      const loaded = await importDal(url);
      try {
        const {
          previewRecurrenceOccurrenceAction,
          skipRecurrenceOccurrence,
          rescheduleRecurrenceOccurrence,
        } = loaded.dalModule;
        const seeded = await seedRecurrence(sql);
        const requestId = randomUUID();
        const skipPreview = await previewRecurrenceOccurrenceAction({
          action: "skip",
          recurrenceId: seeded.recurrenceId,
          occurrenceKey: seeded.occurrenceKey,
          reason: "Owner reviewed: not needed this cycle.",
        });
        const skipped = await skipRecurrenceOccurrence({
          requestId,
          recurrenceId: seeded.recurrenceId,
          recurrenceVersion: 1,
          occurrenceKey: seeded.occurrenceKey,
          occurrenceVersion: 1,
          previewFingerprint: skipPreview.fingerprint,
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
          previewFingerprint: skipPreview.fingerprint,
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
            previewFingerprint: skipPreview.fingerprint,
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
        const reschedulePreview = await previewRecurrenceOccurrenceAction({
          action: "reschedule",
          recurrenceId: resched.recurrenceId,
          occurrenceKey: resched.occurrenceKey,
          effectiveScheduledOn: "2026-03-05",
        });
        const moved = await rescheduleRecurrenceOccurrence({
          requestId: rescheduleRequest,
          recurrenceId: resched.recurrenceId,
          recurrenceVersion: 1,
          occurrenceKey: resched.occurrenceKey,
          occurrenceVersion: 1,
          previewFingerprint: reschedulePreview.fingerprint,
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
          previewFingerprint: reschedulePreview.fingerprint,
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
            previewFingerprint: reschedulePreview.fingerprint,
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
    const { withRecurrenceDatabase } =
      await import("./m13-recurrence-fixture.mjs");
    await withRecurrenceDatabase(
      "m13_recur_collision",
      async ({ sql, url }) => {
        const loaded = await importDal(url);
        try {
          const {
            previewRecurrenceOccurrenceAction,
            rescheduleRecurrenceOccurrence,
          } = loaded.dalModule;
          const first = await seedRecurrence(sql, {
            occurrenceKey: "rec:first",
          });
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
          const collisionPreview = await previewRecurrenceOccurrenceAction({
            action: "reschedule",
            recurrenceId: second.recurrenceId,
            occurrenceKey: second.occurrenceKey,
            effectiveScheduledOn: "2026-03-02",
          });
          await assert.rejects(
            rescheduleRecurrenceOccurrence({
              requestId: randomUUID(),
              recurrenceId: second.recurrenceId,
              recurrenceVersion: 1,
              occurrenceKey: second.occurrenceKey,
              occurrenceVersion: 1,
              previewFingerprint: collisionPreview.fingerprint,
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
      },
    );
  },
);

test(
  "materialized quest reschedule fences active runs and keeps the instance CAS",
  { skip: !runDisposable, timeout: 90_000 },
  async () => {
    const { withRecurrenceDatabase } =
      await import("./m13-recurrence-fixture.mjs");
    await withRecurrenceDatabase("m13_recur_run", async ({ sql, url }) => {
      const loaded = await importDal(url);
      try {
        const {
          previewRecurrenceOccurrenceAction,
          rescheduleRecurrenceOccurrence,
        } = loaded.dalModule;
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
        const activePreview = await previewRecurrenceOccurrenceAction({
          action: "reschedule",
          recurrenceId,
          occurrenceKey: "rec:2026-03-02",
          effectiveScheduledOn: "2026-03-05",
          instanceVersion: 1,
        });
        await assert.rejects(
          rescheduleRecurrenceOccurrence({
            requestId: randomUUID(),
            recurrenceId,
            recurrenceVersion: 1,
            occurrenceKey: "rec:2026-03-02",
            occurrenceVersion: 1,
            previewFingerprint: activePreview.fingerprint,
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
        const clearPreview = await previewRecurrenceOccurrenceAction({
          action: "reschedule",
          recurrenceId,
          occurrenceKey: "rec:2026-03-02",
          effectiveScheduledOn: "2026-03-05",
          instanceVersion: 1,
        });
        const moved = await rescheduleRecurrenceOccurrence({
          requestId: randomUUID(),
          recurrenceId,
          recurrenceVersion: 1,
          occurrenceKey: "rec:2026-03-02",
          occurrenceVersion: 1,
          previewFingerprint: clearPreview.fingerprint,
          effectiveScheduledOn: "2026-03-05",
          instanceVersion: 1,
        });
        assert.equal(moved.receipt.instanceVersion, 2);
        const [{ questVersion }] = await sql`
          SELECT version AS "questVersion" FROM quests WHERE id=${questId}
        `;
        assert.equal(Number(questVersion), 2);

        const agentId = "b2d3b6a5-9e68-4f49-8c1d-5c2f3e0d7a01";
        const [{ agentVersion }] = await sql`
          UPDATE agents SET enabled=true WHERE id=${agentId} RETURNING version AS "agentVersion"
        `;
        await sql`
          INSERT INTO agent_grants (agent_id,capability_id,enabled)
          VALUES (${agentId},'write_draft',true)
          ON CONFLICT (agent_id,capability_id) DO UPDATE SET enabled=true
        `;
        const { assignSimulation, getRunPreflight } = await loaded.loadRuns();
        await sql`
          INSERT INTO worker_heartbeat (id,checked_at,harnesses) VALUES (1,now(),'[]'::jsonb)
          ON CONFLICT (id) DO UPDATE SET checked_at=now(),harnesses='[]'::jsonb
        `;
        const assignment = {
          requestId: randomUUID(),
          questVersion: 2,
          agentId,
          agentVersion,
          harnessId: "mock",
          goal: "A synthetic draft for the recurrence fence",
          includeQuestNotes: false,
          capabilityIds: ["write_draft"],
          items: [],
          scenario: "draft",
        };
        const assignmentReview = await getRunPreflight(questId, {
          action: { action: "assign" },
          assignment,
        });
        const dateReview = await previewRecurrenceOccurrenceAction({
          action: "reschedule",
          recurrenceId,
          occurrenceKey: "rec:2026-03-02",
          effectiveScheduledOn: "2026-03-06",
        });
        const [queued, rescheduled] = await Promise.allSettled([
          assignSimulation(questId, {
            ...assignment,
            preflightFingerprint: assignmentReview.fingerprint,
          }),
          rescheduleRecurrenceOccurrence({
            requestId: randomUUID(),
            recurrenceId,
            recurrenceVersion: 1,
            occurrenceKey: dateReview.occurrenceKey,
            occurrenceVersion: 2,
            instanceVersion: 2,
            previewFingerprint: dateReview.fingerprint,
            effectiveScheduledOn: "2026-03-06",
          }),
        ]);
        assert.notEqual(queued.status, rescheduled.status);
        const [committed] = await sql`
          SELECT q.version AS "questVersion",o.version AS "occurrenceVersion",
            (SELECT count(*)::int FROM recurrence_events WHERE recurrence_id=${recurrenceId}) AS "eventCount",
            (SELECT count(*)::int FROM agent_runs WHERE quest_id=${questId} AND status='queued') AS "queuedCount"
          FROM quests q JOIN recurrence_occurrences o ON o.instance_quest_id=q.id
          WHERE q.id=${questId}
        `;
        assert.equal(committed.questVersion, 3);
        if (queued.status === "fulfilled") {
          assert.match(rescheduled.reason.message, /changed|active run/i);
          assert.deepEqual(
            { ...committed },
            {
              questVersion: 3,
              occurrenceVersion: 2,
              eventCount: 1,
              queuedCount: 1,
            },
          );
        } else {
          assert.match(queued.reason.message, /quest changed/i);
          assert.deepEqual(
            { ...committed },
            {
              questVersion: 3,
              occurrenceVersion: 3,
              eventCount: 2,
              queuedCount: 0,
            },
          );
        }
      } finally {
        loaded.restore();
      }
    });
  },
);

test(
  "actions require a fresh preview and reject invalid civil dates",
  { skip: !runDisposable, timeout: 90_000 },
  async () => {
    const { withRecurrenceDatabase } =
      await import("./m13-recurrence-fixture.mjs");
    await withRecurrenceDatabase("m13_recur_preview", async ({ sql, url }) => {
      const loaded = await importDal(url);
      try {
        const {
          previewRecurrenceOccurrenceAction,
          rescheduleRecurrenceOccurrence,
        } = loaded.dalModule;
        const seeded = await seedRecurrence(sql);
        const stale = await previewRecurrenceOccurrenceAction({
          action: "reschedule",
          recurrenceId: seeded.recurrenceId,
          occurrenceKey: seeded.occurrenceKey,
          effectiveScheduledOn: "2026-03-05",
        });
        await sql`
          UPDATE recurrence_occurrences
          SET effective_scheduled_on='2026-03-03', effective_due_on='2026-03-05',
              version=version+1
          WHERE id=${seeded.occurrenceId}
        `;
        await assert.rejects(
          rescheduleRecurrenceOccurrence({
            requestId: randomUUID(),
            recurrenceId: seeded.recurrenceId,
            recurrenceVersion: 1,
            occurrenceKey: seeded.occurrenceKey,
            occurrenceVersion: 2,
            previewFingerprint: stale.fingerprint,
            effectiveScheduledOn: "2026-03-05",
          }),
          /preview is stale/i,
        );
        await assert.rejects(
          previewRecurrenceOccurrenceAction({
            action: "reschedule",
            recurrenceId: seeded.recurrenceId,
            occurrenceKey: seeded.occurrenceKey,
            effectiveScheduledOn: "2026-02-31",
          }),
          (error) =>
            error?.status === 400 &&
            /valid Gregorian civil date/i.test(error.message),
        );
      } finally {
        loaded.restore();
      }
    });
  },
);

test(
  "project recurrence reschedule fences child cleanup and verifies provenance",
  { skip: !runDisposable, timeout: 90_000 },
  async () => {
    const { withRecurrenceDatabase } =
      await import("./m13-recurrence-fixture.mjs");
    await withRecurrenceDatabase("m13_recur_child", async ({ sql, url }) => {
      const loaded = await importDal(url);
      try {
        const {
          previewRecurrenceOccurrenceAction,
          rescheduleRecurrenceOccurrence,
        } = loaded.dalModule;
        const now = "2026-03-01T12:00:00.000Z";
        const templateId = randomUUID();
        const recurrenceId = randomUUID();
        const occurrenceId = randomUUID();
        const projectId = randomUUID();
        const generatedRequestId = randomUUID();
        const childId = randomUUID();
        await sql`
          INSERT INTO project_templates
            (id,owner_key,request_id,name,description,version,created_at,updated_at)
          VALUES
            (${templateId},'local',${randomUUID()},'Generated project','',3,${now},${now})
        `;
        await sql`
          INSERT INTO recurrences
            (id,owner_key,request_id,mode,template_id,template_kind,template_version,
             timezone,start_date,frequency,interval,weekdays,due_offset_days,state,version)
          VALUES
            (${recurrenceId},'local',${randomUUID()},'project',${templateId},'project',3,
             'UTC','2026-03-02','daily',1,'{}',2,'active',1)
        `;
        await sql.begin(async (tx) => {
          await tx`
            INSERT INTO projects
              (id,owner_key,request_id,name,description,state,created_at,updated_at,version,
               recurrence_id,recurrence_occurrence_key,recurrence_generated_request_id)
            VALUES
              (${projectId},'local',${generatedRequestId},'Generated project','', 'active',
               ${now},${now},1,${recurrenceId},'rec:2026-03-02',${generatedRequestId})
          `;
          await tx`
            INSERT INTO recurrence_occurrences
              (id,owner_key,recurrence_id,occurrence_key,original_scheduled_on,
               effective_scheduled_on,effective_due_on,state,version,instance_project_id,
               generated_project_request_id)
            VALUES
              (${occurrenceId},'local',${recurrenceId},'rec:2026-03-02','2026-03-02',
               '2026-03-02','2026-03-04','materialized',1,${projectId},${generatedRequestId})
          `;
          await tx`
            INSERT INTO quests
              (id,owner_key,request_id,project_id,title,notes,estimate_minutes,status,
               created_at,updated_at,version)
            VALUES
              (${childId},'local',${randomUUID()},${projectId},'Child quest','',15,'ready',
               ${now},${now},1)
          `;
        });
        await sql`
          INSERT INTO agent_runs
            (id,owner_key,quest_id,agent_id,request_id,scenario,status,scope,
             cleanup_pending,native_session_id)
          VALUES
            (${randomUUID()},'local',${childId},
             'b2d3b6a5-9e68-4f49-8c1d-5c2f3e0d7a01',${randomUUID()},
             'draft','failed','{}'::jsonb,TRUE,'native-child-cleanup')
        `;
        const preview = await previewRecurrenceOccurrenceAction({
          action: "reschedule",
          recurrenceId,
          occurrenceKey: "rec:2026-03-02",
          effectiveScheduledOn: "2026-03-05",
          instanceVersion: 1,
        });
        await assert.rejects(
          rescheduleRecurrenceOccurrence({
            requestId: randomUUID(),
            recurrenceId,
            recurrenceVersion: 1,
            occurrenceKey: "rec:2026-03-02",
            occurrenceVersion: 1,
            previewFingerprint: preview.fingerprint,
            effectiveScheduledOn: "2026-03-05",
            instanceVersion: 1,
          }),
          /child quest with an active run/i,
        );
        await sql`UPDATE projects SET recurrence_generated_request_id=${randomUUID()}
          WHERE id=${projectId}`;
        await assert.rejects(
          rescheduleRecurrenceOccurrence({
            requestId: randomUUID(),
            recurrenceId,
            recurrenceVersion: 1,
            occurrenceKey: "rec:2026-03-02",
            occurrenceVersion: 1,
            previewFingerprint: preview.fingerprint,
            effectiveScheduledOn: "2026-03-05",
            instanceVersion: 1,
          }),
          /provenance does not match/i,
        );
      } finally {
        loaded.restore();
      }
    });
  },
);
