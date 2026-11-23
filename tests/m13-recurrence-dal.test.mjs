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
    alias: {
      "server-only": "next/dist/compiled/server-only/empty.js",
    },
  });
  const restore = () => {
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
  };
  let dalModule;
  try {
    dalModule = await jiti.import("../lib/db/recurrence.ts");
  } catch (error) {
    restore();
    throw error;
  }
  return {
    dalModule,
    restore,
  };
}

function daily(startDate = "2026-03-02") {
  return {
    timezone: "UTC",
    startDate,
    endDate: null,
    frequency: "daily",
    interval: 1,
    dueOffsetDays: 2,
  };
}

test(
  "recurrence DAL previews and creates one owner-scoped schedule with exact replay",
  { skip: !runDisposable, timeout: 90_000 },
  async () => {
    const { withRecurrenceDatabase } =
      await import("./m13-recurrence-fixture.mjs");
    await withRecurrenceDatabase("m13_recur_dal", async ({ sql, url }) => {
      const loaded = await importDal(url);
      try {
        const { previewRecurrence, createRecurrence } = loaded.dalModule;
        const now = "2026-03-01T12:00:00.000Z";
        const templateId = randomUUID();
        const requestId = randomUUID();
        await sql`
        INSERT INTO project_templates
          (id,owner_key,request_id,name,description,version,created_at,updated_at)
        VALUES
          (${templateId},'local',${randomUUID()},'Recurring project','',3,${now},${now})
      `;

        const preview = await previewRecurrence({
          mode: "project",
          templateId,
          templateVersion: 3,
          schedule: daily(),
          evaluationDate: "2026-03-03",
          count: 3,
          horizonDays: 4,
        });
        assert.equal(preview.occurrences.length, 3);
        assert.equal(
          preview.occurrences[0].occurrenceKey,
          `preview:2026-03-02`,
        );
        const [{ count: beforeCount }] =
          await sql`SELECT count(*) AS count FROM recurrences`;
        assert.equal(Number(beforeCount), 0);

        const created = await createRecurrence({
          requestId,
          mode: "project",
          templateId,
          templateVersion: 3,
          schedule: daily(),
          previewFingerprint: preview.fingerprint,
        });
        assert.equal(created.replayed, false);
        assert.equal(created.recurrence.version, 1);
        assert.equal(created.recurrence.schedule.dueOffsetDays, 2);

        const replay = await createRecurrence({
          requestId,
          mode: "project",
          templateId,
          templateVersion: 3,
          schedule: daily(),
          previewFingerprint: preview.fingerprint,
        });
        assert.equal(replay.replayed, true);
        assert.equal(replay.recurrence.id, created.recurrence.id);
        const [{ recurrenceCount }] =
          await sql`SELECT count(*) AS "recurrenceCount" FROM recurrences`;
        const [{ eventCount }] =
          await sql`SELECT count(*) AS "eventCount" FROM recurrence_events`;
        const [{ receiptCount }] =
          await sql`SELECT count(*) AS "receiptCount" FROM recurrence_receipts`;
        assert.equal(Number(recurrenceCount), 1);
        assert.equal(Number(eventCount), 1);
        assert.equal(Number(receiptCount), 1);

        const changedPreview = await previewRecurrence({
          mode: "project",
          templateId,
          templateVersion: 3,
          schedule: { ...daily(), interval: 2 },
          evaluationDate: "2026-03-03",
        });
        await assert.rejects(
          createRecurrence({
            requestId,
            mode: "project",
            templateId,
            templateVersion: 3,
            schedule: { ...daily(), interval: 2 },
            previewFingerprint: changedPreview.fingerprint,
          }),
          /reused with different inputs/,
        );

        await sql`UPDATE recurrences SET version=version+1 WHERE id=${created.recurrence.id}`;
        const replayAfterChange = await createRecurrence({
          requestId,
          mode: "project",
          templateId,
          templateVersion: 3,
          schedule: daily(),
          previewFingerprint: preview.fingerprint,
        });
        assert.equal(replayAfterChange.replayed, true);
        assert.deepEqual(replayAfterChange.receipt, created.receipt);
        assert.equal(replayAfterChange.recurrence.version, 2);
      } finally {
        loaded.restore();
      }
    });
  },
);

test(
  "recurrence DAL rejects cross-owner templates and target version drift before writes",
  { skip: !runDisposable, timeout: 90_000 },
  async () => {
    const { withRecurrenceDatabase } =
      await import("./m13-recurrence-fixture.mjs");
    await withRecurrenceDatabase("m13_recur_scope", async ({ sql, url }) => {
      const loaded = await importDal(url);
      try {
        const { previewRecurrence, createRecurrence } = loaded.dalModule;
        const now = "2026-03-01T12:00:00.000Z";
        const foreignTemplateId = randomUUID();
        const questTemplateId = randomUUID();
        const projectId = randomUUID();
        await sql`
        INSERT INTO project_templates
          (id,owner_key,request_id,name,description,version,created_at,updated_at)
        VALUES
          (${foreignTemplateId},'foreign',${randomUUID()},'Foreign','',1,${now},${now})
      `;
        await sql`
        INSERT INTO quest_templates
          (id,owner_key,request_id,project_template_id,title,notes,estimate_minutes,position,version,created_at,updated_at)
        VALUES
          (${questTemplateId},'local',${randomUUID()},NULL,'Standalone','',15,0,2,${now},${now})
      `;
        await sql`
        INSERT INTO projects (id,owner_key,request_id,name,created_at,updated_at,version)
        VALUES (${projectId},'local',${randomUUID()},'Target',${now},${now},1)
      `;
        await assert.rejects(
          previewRecurrence({
            mode: "calendar",
            templateId: foreignTemplateId,
            templateVersion: 1,
            schedule: daily(),
            evaluationDate: "2026-03-03",
          }),
          /unsupported recurrence mode/i,
        );
        await assert.rejects(
          previewRecurrence({
            mode: "quest",
            templateId: questTemplateId,
            templateVersion: 2,
            targetProjectId: projectId,
            schedule: daily(),
            evaluationDate: "2026-03-03",
          }),
          /requires its current version/i,
        );
        await assert.rejects(
          previewRecurrence({
            mode: "project",
            templateId: foreignTemplateId,
            templateVersion: 1,
            schedule: daily(),
            evaluationDate: "2026-03-03",
          }),
          /not found/i,
        );

        const preview = await previewRecurrence({
          mode: "quest",
          templateId: questTemplateId,
          templateVersion: 2,
          targetProjectId: projectId,
          targetProjectVersion: 1,
          schedule: daily(),
          evaluationDate: "2026-03-03",
        });
        await sql`UPDATE projects SET version=2 WHERE id=${projectId}`;
        await assert.rejects(
          createRecurrence({
            requestId: randomUUID(),
            mode: "quest",
            templateId: questTemplateId,
            templateVersion: 2,
            targetProjectId: projectId,
            targetProjectVersion: 1,
            schedule: daily(),
            previewFingerprint: preview.fingerprint,
          }),
          /target project changed/i,
        );
        const localTemplateId = randomUUID();
        await sql`
        INSERT INTO project_templates
          (id,owner_key,request_id,name,description,version,created_at,updated_at)
        VALUES
          (${localTemplateId},'local',${randomUUID()},'Local','',1,${now},${now})
      `;
        const localPreview = await previewRecurrence({
          mode: "project",
          templateId: localTemplateId,
          templateVersion: 1,
          schedule: daily(),
          evaluationDate: "2026-03-03",
        });
        const localRequestId = randomUUID();
        const localCreated = await createRecurrence({
          requestId: localRequestId,
          mode: "project",
          templateId: localTemplateId,
          templateVersion: 1,
          schedule: daily(),
          previewFingerprint: localPreview.fingerprint,
        });
        await sql`
        UPDATE recurrence_receipts
        SET normalized_payload=jsonb_set(normalized_payload,'{previewFingerprint}','"tampered"'::jsonb),
            result_json=jsonb_set(result_json,'{previewFingerprint}','"tampered"'::jsonb)
        WHERE owner_key='local' AND request_id=${localRequestId}
      `;
        await assert.rejects(
          createRecurrence({
            requestId: localRequestId,
            mode: "project",
            templateId: localTemplateId,
            templateVersion: 1,
            schedule: daily(),
            previewFingerprint: localPreview.fingerprint,
          }),
          /row changed after its receipt/i,
        );
        assert.equal(localCreated.replayed, false);
        const [{ count }] =
          await sql`SELECT count(*) AS count FROM recurrences`;
        assert.equal(Number(count), 1);
      } finally {
        loaded.restore();
      }
    });
  },
);
