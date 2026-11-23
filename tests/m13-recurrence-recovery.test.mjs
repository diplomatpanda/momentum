import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  canonicalJson,
  deterministicGeneratedRequestId,
  deserializeRecurrenceProfile,
  readRecurrenceProfileFromDatabase,
  serializeRecurrenceProfile,
  sha256,
} from "../scripts/m13-recurrence-profile.mjs";
import { withRecurrenceDatabase } from "./m13-recurrence-fixture.mjs";

const runDisposable = Boolean(process.env.TEST_DATABASE_URL);

test(
  "read-only recurrence projection round-trips one materialized database closure",
  { skip: !runDisposable, timeout: 90_000 },
  async () => {
    await withRecurrenceDatabase("m13_recur_recovery", async ({ sql }) => {
      const now = "2026-03-01T12:00:00.000Z";
      const ownerKey = "local";
      const templateId = randomUUID();
      const childTemplateId = randomUUID();
      const recurrenceId = randomUUID();
      const recurrenceRequestId = randomUUID();
      const occurrenceId = randomUUID();
      const projectId = randomUUID();
      const childQuestId = randomUUID();
      const createRequestId = randomUUID();
      const materializeRequestId = randomUUID();
      const createEventId = randomUUID();
      const materializeEventId = randomUUID();
      const occurrenceKey = `${recurrenceId}:2026-03-02`;
      const generatedProjectRequestId = deterministicGeneratedRequestId({
        ownerKey,
        recurrenceId,
        occurrenceKey,
        processKind: "project",
        templateId,
        templateVersion: 3,
      });
      const generatedChildRequestId = deterministicGeneratedRequestId({
        ownerKey,
        recurrenceId,
        occurrenceKey,
        processKind: "quest-child",
        templateId,
        templateVersion: 3,
        childTemplateId,
        childTemplateVersion: 2,
        childPosition: 0,
      });
      const schedule = {
        timezone: "UTC",
        startDate: "2026-03-02",
        endDate: null,
        frequency: "daily",
        interval: 1,
        weekdays: [],
        monthDay: null,
        dueOffsetDays: 2,
      };
      const createPayload = {
        action: "create",
        requestId: createRequestId,
        mode: "project",
        templateId,
        templateVersion: 3,
        targetProjectId: null,
        targetProjectVersion: null,
        schedule,
        previewFingerprint: sha256(canonicalJson(schedule)),
      };
      const createPayloadHash = sha256(canonicalJson(createPayload));
      const materializePayload = {
        action: "materialize",
        requestId: materializeRequestId,
        recurrenceId,
        recurrenceVersion: 1,
        occurrenceKey,
        occurrenceVersion: 1,
        previewFingerprint: sha256(
          canonicalJson({ recurrenceId, occurrenceKey }),
        ),
      };
      const materializePayloadHash = sha256(canonicalJson(materializePayload));

      await sql`
        INSERT INTO project_templates
          (id,owner_key,request_id,name,description,version,created_at,updated_at)
        VALUES
          (${templateId},${ownerKey},${randomUUID()},'Recovery project','Details',3,${now},${now})
      `;
      await sql`
        INSERT INTO quest_templates
          (id,owner_key,request_id,project_template_id,title,notes,
           estimate_minutes,blocked_reason,position,version,created_at,updated_at)
        VALUES
          (${childTemplateId},${ownerKey},${randomUUID()},${templateId},'Child','Notes',15,NULL,0,2,${now},${now})
      `;
      await sql`
        INSERT INTO recurrences
          (id,owner_key,request_id,mode,template_id,template_kind,template_version,
           timezone,start_date,end_date,frequency,interval,weekdays,month_day,
           due_offset_days,state,version,created_at,updated_at)
        VALUES
          (${recurrenceId},${ownerKey},${recurrenceRequestId},'project',${templateId},'project',3,
           'UTC','2026-03-02',NULL,'daily',1,'{}',NULL,2,'active',1,${now},${now})
      `;
      await sql`
        INSERT INTO recurrence_occurrences
          (id,owner_key,recurrence_id,occurrence_key,original_scheduled_on,
           effective_scheduled_on,effective_due_on,state,version,
           instance_project_id,generated_project_request_id)
        VALUES
          (${occurrenceId},${ownerKey},${recurrenceId},${occurrenceKey},'2026-03-02',
           '2026-03-02','2026-03-04','materialized',2,${projectId},${generatedProjectRequestId})
      `;
      await sql`
        INSERT INTO projects
          (id,owner_key,request_id,name,description,state,created_at,updated_at,version,
           source_template_id,source_template_kind,source_template_version)
        VALUES
          (${projectId},${ownerKey},${generatedProjectRequestId},'Recovery project','Details','idea',
           ${now},${now},1,${templateId},'project',3)
      `;
      await sql`
        UPDATE projects
        SET recurrence_id=${recurrenceId},
            recurrence_occurrence_key=${occurrenceKey},
            recurrence_generated_request_id=${generatedProjectRequestId}
        WHERE owner_key=${ownerKey} AND id=${projectId}
      `;
      await sql`
        INSERT INTO quests
          (id,owner_key,request_id,project_id,title,notes,estimate_minutes,status,
           blocked_reason,created_at,updated_at,version,source_template_id,
           source_template_kind,source_template_version)
        VALUES
          (${childQuestId},${ownerKey},${generatedChildRequestId},${projectId},'Child','Notes',15,'ready',
           NULL,${now},${now},1,${childTemplateId},'quest',2)
      `;
      await sql`
        UPDATE quests
        SET recurrence_id=${recurrenceId},
            recurrence_occurrence_key=${occurrenceKey},
            recurrence_generated_request_id=${generatedChildRequestId}
        WHERE owner_key=${ownerKey} AND id=${childQuestId}
      `;
      await sql`
        INSERT INTO recurrence_receipts
          (owner_key,request_id,command,payload_hash,normalized_payload,result_json,created_at)
        VALUES
          (${ownerKey},${createRequestId},'create',${createPayloadHash},
           ${JSON.stringify(createPayload)}::jsonb,
           ${JSON.stringify({ recurrenceId, requestId: createRequestId, recurrenceVersion: 1, previewFingerprint: createPayload.previewFingerprint })}::jsonb,
           ${now}),
          (${ownerKey},${materializeRequestId},'materialize',${materializePayloadHash},
           ${JSON.stringify(materializePayload)}::jsonb,
           ${JSON.stringify({
             recurrenceId,
             occurrenceId,
             recurrenceVersion: 1,
             occurrenceVersion: 2,
             generatedProjectRequestId,
             generatedQuestRequestId: null,
             questIds: [childQuestId],
           })}::jsonb,
           ${now})
      `;
      await sql`
        INSERT INTO recurrence_events
          (id,owner_key,recurrence_id,occurrence_id,request_id,event_type,
           recurrence_version,occurrence_version,instance_version,
           original_scheduled_on,previous_effective_scheduled_on,effective_scheduled_on,
           previous_effective_due_on,effective_due_on,template_id,template_kind,
           template_version,payload_hash,details,created_at)
        VALUES
          (${createEventId},${ownerKey},${recurrenceId},NULL,${createRequestId},'recurrence_created',
           1,NULL,NULL,NULL,NULL,NULL,NULL,NULL,${templateId},'project',3,
           ${createPayloadHash},${JSON.stringify({ schedule })}::jsonb,${now}),
          (${materializeEventId},${ownerKey},${recurrenceId},${occurrenceId},${materializeRequestId},
           'recurrence_occurrence_materialized',1,2,1,'2026-03-02',NULL,'2026-03-02',
           NULL,'2026-03-04',${templateId},'project',3,${materializePayloadHash},
           ${JSON.stringify({ generatedRequestIds: [generatedProjectRequestId, generatedChildRequestId] })}::jsonb,${now})
      `;

      const profile = await readRecurrenceProfileFromDatabase(sql, {
        ownerKey,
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
      assert.deepEqual(
        profile.records.find((entry) => entry.type === "recurrence_occurrence")
          .record.generatedChildRequestIds,
        [generatedChildRequestId],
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
    });
  },
);
