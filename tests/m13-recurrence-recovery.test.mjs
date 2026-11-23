import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";
import {
  deserializeRecurrenceProfile,
  readRecurrenceProfileFromDatabase,
  serializeRecurrenceProfile,
} from "../scripts/m13-recurrence-profile.mjs";
import { withRecurrenceDatabase } from "./m13-recurrence-fixture.mjs";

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
  "read-only recurrence projection round-trips one DAL-materialized closure",
  { skip: !runDisposable, timeout: 90_000 },
  async () => {
    await withRecurrenceDatabase("m13_recur_recovery", async ({ sql, url }) => {
      const loaded = await importDal(url);
      try {
        const {
          createRecurrence,
          materializeRecurrenceOccurrence,
          previewRecurrence,
          previewRecurrenceMaterialization,
        } = loaded.dalModule;
        const now = "2026-03-01T12:00:00.000Z";
        const templateId = randomUUID();
        const childTemplateId = randomUUID();
        const childRequestId = randomUUID();
        await sql`
          INSERT INTO project_templates
            (id,owner_key,request_id,name,description,version,created_at,updated_at)
          VALUES
            (${templateId},'local',${randomUUID()},'Recovery project','Details',3,${now},${now})
        `;
        await sql`
          INSERT INTO quest_templates
            (id,owner_key,request_id,project_template_id,title,notes,
             estimate_minutes,blocked_reason,position,version,created_at,updated_at)
          VALUES
            (${childTemplateId},'local',${childRequestId},${templateId},'Child','Notes',
             15,NULL,0,2,${now},${now})
        `;

        const schedule = daily();
        const preview = await previewRecurrence({
          mode: "project",
          templateId,
          templateVersion: 3,
          schedule,
          evaluationDate: "2026-03-01",
          count: 1,
        });
        const created = await createRecurrence({
          requestId: randomUUID(),
          mode: "project",
          templateId,
          templateVersion: 3,
          schedule,
          previewFingerprint: preview.fingerprint,
        });
        const recurrenceId = created.recurrence.id;
        const occurrenceKey = `${recurrenceId}:2026-03-02`;
        const occurrenceId = randomUUID();
        await sql`
          INSERT INTO recurrence_occurrences
            (id,owner_key,recurrence_id,occurrence_key,original_scheduled_on,
             effective_scheduled_on,effective_due_on,state,version)
          VALUES
            (${occurrenceId},'local',${recurrenceId},${occurrenceKey},'2026-03-02',
             '2026-03-02','2026-03-04','pending',1)
        `;
        const materializationPreview = await previewRecurrenceMaterialization({
          recurrenceId,
          occurrenceKey,
        });
        const materialized = await materializeRecurrenceOccurrence({
          requestId: randomUUID(),
          recurrenceId,
          recurrenceVersion: materializationPreview.recurrenceVersion,
          occurrenceKey,
          occurrenceVersion: materializationPreview.occurrenceVersion,
          previewFingerprint: materializationPreview.fingerprint,
        });
        assert.equal(materialized.replayed, false);
        assert.equal(materialized.receipt.state, "materialized");
        assert.equal(materialized.receipt.questIds.length, 1);
        const sourceItemId = randomUUID();
        await sql`
          INSERT INTO content_items
            (id,owner_key,request_id,kind,title,body,original_url,user_comment,
             original_body,original_user_comment,tags,status,captured_at,created_at,updated_at,version)
          VALUES
            (${sourceItemId},'local',${randomUUID()},'Link','Linked source','Source body',
             'https://example.test/research',NULL,'Source body',NULL,${sql.array(["research"])},
             'active',${now},${now},${now},1)
        `;
        await sql`
          INSERT INTO project_library_items (project_id,item_id,created_at)
          VALUES (${materialized.receipt.projectId},${sourceItemId},${now})
        `;
        await sql`
          UPDATE quests
          SET source_item_id=${sourceItemId}
          WHERE id=${materialized.receipt.questIds[0]}
        `;
        await sql`
          UPDATE projects
          SET priority=3,target_start_date='2026-03-04',target_end_date='2026-03-10'
          WHERE id=${materialized.receipt.projectId}
        `;
        await sql`
          UPDATE quests
          SET priority=4,target_start_date='2026-03-05',target_end_date='2026-03-06'
          WHERE id=${materialized.receipt.questIds[0]}
        `;

        const profile = await readRecurrenceProfileFromDatabase(sql, {
          ownerKey: "local",
          recurrenceId,
        });
        const bytes = serializeRecurrenceProfile(profile);
        assert.deepEqual(deserializeRecurrenceProfile(bytes), profile);
        assert.deepEqual(
          profile.records
            .filter((entry) => entry.type === "recurrence_event")
            .map((entry) => entry.record.eventType),
          ["created", "materialized"],
        );
        const projectedOccurrence = profile.records.find(
          (entry) => entry.type === "recurrence_occurrence",
        ).record;
        assert.equal(
          projectedOccurrence.generatedProjectRequestId,
          materialized.receipt.generatedProjectRequestId,
        );
        assert.equal(projectedOccurrence.generatedChildRequestIds.length, 1);
        assert.equal(
          projectedOccurrence.workspace.generatedProject.id,
          materialized.receipt.projectId,
        );
        assert.equal(
          projectedOccurrence.workspace.generatedProject.requestId,
          materialized.receipt.generatedProjectRequestId,
        );
        assert.equal(
          projectedOccurrence.workspace.generatedChildren[0].requestId,
          projectedOccurrence.generatedChildRequestIds[0],
        );
        assert.deepEqual(
          projectedOccurrence.workspace.contentItems.map((item) => item.id),
          [sourceItemId],
        );
        assert.equal(
          projectedOccurrence.workspace.sourceLinks[0].itemId,
          sourceItemId,
        );
        assert.equal(
          projectedOccurrence.workspace.generatedProject.priority,
          3,
        );
        assert.equal(
          projectedOccurrence.workspace.generatedProject.targetStartDate,
          "2026-03-04",
        );
        assert.equal(
          projectedOccurrence.workspace.generatedChildren[0].priority,
          4,
        );
        assert.equal(
          projectedOccurrence.workspace.generatedChildren[0].targetEndDate,
          "2026-03-06",
        );

        await assert.rejects(
          () =>
            readRecurrenceProfileFromDatabase(sql, {
              ownerKey: "foreign",
              recurrenceId,
            }),
          /unsupported recurrence owner scope/,
        );
        await sql`UPDATE project_templates SET version=4 WHERE id=${templateId}`;
        await assert.rejects(
          () => readRecurrenceProfileFromDatabase(sql, { recurrenceId }),
          /pinned project template is missing or stale/,
        );
      } finally {
        loaded.restore();
      }
    });
  },
);
