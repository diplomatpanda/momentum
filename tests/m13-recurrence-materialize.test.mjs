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

async function seedProjectOccurrence(sql) {
  const now = "2026-03-01T12:00:00.000Z";
  const templateId = randomUUID();
  const recurrenceId = randomUUID();
  const occurrenceId = randomUUID();
  await sql`
    INSERT INTO project_templates
      (id,owner_key,request_id,name,description,version,created_at,updated_at)
    VALUES
      (${templateId},'local',${randomUUID()},'Bundle project','Description',3,${now},${now})
  `;
  const childOne = randomUUID();
  const childTwo = randomUUID();
  await sql`
    INSERT INTO quest_templates
      (id,owner_key,request_id,project_template_id,title,notes,estimate_minutes,
       blocked_reason,position,version,created_at,updated_at)
    VALUES
      (${childOne},'local',${randomUUID()},${templateId},'First child','one',15,NULL,0,4,${now},${now}),
      (${childTwo},'local',${randomUUID()},${templateId},'Second child','two',30,'blocked',1,5,${now},${now})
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
      (${occurrenceId},'local',${recurrenceId},'rec:2026-03-02','2026-03-02',
       '2026-03-02','2026-03-04','pending',1)
  `;
  return { templateId, recurrenceId, occurrenceId, childOne, childTwo };
}

test(
  "materialization creates one project bundle with stable provenance and replay",
  { skip: !runDisposable, timeout: 90_000 },
  async () => {
    const { withRecurrenceDatabase } =
      await import("./m13-recurrence-fixture.mjs");
    await withRecurrenceDatabase("m13_recur_mat", async ({ sql, url }) => {
      const loaded = await importDal(url);
      try {
        const {
          materializeRecurrenceOccurrence,
          previewRecurrenceMaterialization,
        } = loaded.dalModule;
        const seeded = await seedProjectOccurrence(sql);
        const preview = await previewRecurrenceMaterialization({
          recurrenceId: seeded.recurrenceId,
          occurrenceKey: "rec:2026-03-02",
        });
        const requestId = randomUUID();
        const created = await materializeRecurrenceOccurrence({
          requestId,
          recurrenceId: seeded.recurrenceId,
          recurrenceVersion: preview.recurrenceVersion,
          occurrenceKey: preview.occurrenceKey,
          occurrenceVersion: preview.occurrenceVersion,
          previewFingerprint: preview.fingerprint,
        });
        assert.equal(created.replayed, false);
        assert.equal(created.receipt.state, "materialized");
        assert.match(
          created.receipt.generatedProjectRequestId,
          /^[0-9a-f]{8}-[0-9a-f]{4}-4/,
        );
        assert.equal(created.receipt.questIds.length, 2);
        const [
          { occurrenceState, occurrenceVersion, projectId, projectRequestId },
        ] = await sql`
            SELECT state AS "occurrenceState", version AS "occurrenceVersion",
                   instance_project_id AS "projectId",
                   generated_project_request_id AS "projectRequestId"
            FROM recurrence_occurrences WHERE id=${seeded.occurrenceId}
          `;
        assert.equal(occurrenceState, "materialized");
        assert.equal(Number(occurrenceVersion), 2);
        assert.equal(String(projectId), created.receipt.projectId);
        assert.equal(
          String(projectRequestId),
          created.receipt.generatedProjectRequestId,
        );
        const projectRows = await sql`
          SELECT recurrence_id AS "recurrenceId",
                 recurrence_occurrence_key AS "occurrenceKey",
                 recurrence_generated_request_id AS "generatedRequestId",
                 source_template_id AS "sourceTemplateId",
                 source_template_version AS "sourceTemplateVersion"
          FROM projects WHERE id=${created.receipt.projectId}
        `;
        assert.deepEqual(projectRows[0], {
          recurrenceId: seeded.recurrenceId,
          occurrenceKey: "rec:2026-03-02",
          generatedRequestId: created.receipt.generatedProjectRequestId,
          sourceTemplateId: seeded.templateId,
          sourceTemplateVersion: 3,
        });
        const questRows = await sql`
          SELECT id,recurrence_id AS "recurrenceId",
                 recurrence_occurrence_key AS "occurrenceKey",
                 recurrence_generated_request_id AS "generatedRequestId",
                 project_id AS "projectId"
          FROM quests WHERE project_id=${created.receipt.projectId}
          ORDER BY id
        `;
        assert.equal(questRows.length, 2);
        for (const row of questRows) {
          assert.equal(row.recurrenceId, seeded.recurrenceId);
          assert.equal(row.occurrenceKey, "rec:2026-03-02");
          assert.equal(row.projectId, created.receipt.projectId);
          assert.match(row.generatedRequestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4/);
        }
        const [{ eventCount, receiptCount, projectEventCount }] = await sql`
          SELECT
            (SELECT count(*) FROM recurrence_events WHERE recurrence_id=${seeded.recurrenceId})::int AS "eventCount",
            (SELECT count(*) FROM recurrence_receipts WHERE request_id=${requestId})::int AS "receiptCount",
            (SELECT count(*) FROM project_events WHERE project_id=${created.receipt.projectId})::int AS "projectEventCount"
        `;
        assert.equal(eventCount, 1);
        assert.equal(receiptCount, 1);
        assert.equal(projectEventCount, 3);
        const replay = await materializeRecurrenceOccurrence({
          requestId,
          recurrenceId: seeded.recurrenceId,
          recurrenceVersion: preview.recurrenceVersion,
          occurrenceKey: preview.occurrenceKey,
          occurrenceVersion: preview.occurrenceVersion,
          previewFingerprint: preview.fingerprint,
        });
        assert.equal(replay.replayed, true);
        assert.equal(replay.receipt.projectId, created.receipt.projectId);
        const [{ projects, quests, events }] = await sql`
          SELECT
            (SELECT count(*) FROM projects WHERE recurrence_id=${seeded.recurrenceId})::int AS projects,
            (SELECT count(*) FROM quests WHERE recurrence_id=${seeded.recurrenceId})::int AS quests,
            (SELECT count(*) FROM recurrence_events WHERE recurrence_id=${seeded.recurrenceId})::int AS events
        `;
        assert.equal(projects, 1);
        assert.equal(quests, 2);
        assert.equal(events, 1);
      } finally {
        loaded.restore();
      }
    });
  },
);

test(
  "materialization rejects stale preview and closed or foreign target before writes",
  { skip: !runDisposable, timeout: 90_000 },
  async () => {
    const { withRecurrenceDatabase } =
      await import("./m13-recurrence-fixture.mjs");
    await withRecurrenceDatabase(
      "m13_recur_mat_guard",
      async ({ sql, url }) => {
        const loaded = await importDal(url);
        try {
          const {
            materializeRecurrenceOccurrence,
            previewRecurrenceMaterialization,
          } = loaded.dalModule;
          const seeded = await seedProjectOccurrence(sql);
          const preview = await previewRecurrenceMaterialization({
            recurrenceId: seeded.recurrenceId,
            occurrenceKey: "rec:2026-03-02",
          });
          await sql`UPDATE project_templates SET version=4 WHERE id=${seeded.templateId}`;
          await assert.rejects(
            materializeRecurrenceOccurrence({
              requestId: randomUUID(),
              recurrenceId: seeded.recurrenceId,
              recurrenceVersion: 1,
              occurrenceKey: "rec:2026-03-02",
              occurrenceVersion: 1,
              previewFingerprint: preview.fingerprint,
            }),
            /template not found or changed|template changed/i,
          );
          const [{ projects, quests, events, receipts }] = await sql`
          SELECT
            (SELECT count(*) FROM projects WHERE recurrence_id=${seeded.recurrenceId})::int AS projects,
            (SELECT count(*) FROM quests WHERE recurrence_id=${seeded.recurrenceId})::int AS quests,
            (SELECT count(*) FROM recurrence_events WHERE recurrence_id=${seeded.recurrenceId})::int AS events,
            (SELECT count(*) FROM recurrence_receipts)::int AS receipts
        `;
          assert.equal(projects, 0);
          assert.equal(quests, 0);
          assert.equal(events, 0);
          assert.equal(receipts, 0);
        } finally {
          loaded.restore();
        }
      },
    );
  },
);
