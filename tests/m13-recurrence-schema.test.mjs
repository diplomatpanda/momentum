import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

const runDisposable = Boolean(process.env.TEST_DATABASE_URL);

test(
  "0028 recurrence schema enforces owner scope, effective dates, replay identity, and history fences",
  { skip: !runDisposable },
  async () => {
    const { withRecurrenceDatabase } =
      await import("./m13-recurrence-fixture.mjs");
    await withRecurrenceDatabase("momentum_m13_recurrence", async ({ sql }) => {
      const now = "2026-03-01T12:00:00.000Z";
      const projectTemplateId = randomUUID();
      const questTemplateId = randomUUID();
      const projectId = randomUUID();
      const foreignProjectId = randomUUID();
      const foreignQuestId = randomUUID();
      const projectRecurrenceId = randomUUID();
      const questRecurrenceId = randomUUID();
      const projectRequestId = randomUUID();
      const questRequestId = randomUUID();

      const [{ count: migrationCount }] = await sql`
          SELECT count(*) AS count FROM schema_migrations WHERE id='0028_recurrence'
        `;
      assert.equal(Number(migrationCount), 1);

      await sql`
          INSERT INTO project_templates
            (id, owner_key, request_id, name, description, version, created_at, updated_at)
          VALUES
            (${projectTemplateId}, 'local', ${randomUUID()}, 'Recurring project', '', 3, ${now}, ${now})
        `;
      await sql`
          INSERT INTO quest_templates
            (id, owner_key, request_id, project_template_id, title, notes,
             estimate_minutes, position, version, created_at, updated_at)
          VALUES
            (${questTemplateId}, 'local', ${randomUUID()}, NULL, 'Standalone quest',
             '', 15, 0, 2, ${now}, ${now})
        `;
      await sql`
          INSERT INTO projects
            (id, owner_key, request_id, name, created_at, updated_at, version)
          VALUES
            (${projectId}, 'local', ${randomUUID()}, 'Target project', ${now}, ${now}, 4)
        `;
      await sql`
          INSERT INTO projects
            (id, owner_key, request_id, name, created_at, updated_at, version)
          VALUES
            (${foreignProjectId}, 'foreign', ${randomUUID()}, 'Foreign project', ${now}, ${now}, 1)
        `;
      await sql`
          INSERT INTO quests
            (id, owner_key, request_id, project_id, title, notes, status,
             created_at, updated_at, version)
          VALUES
            (${foreignQuestId}, 'foreign', ${randomUUID()}, NULL,
             'Foreign quest', '', 'ready', ${now}, ${now}, 1)
        `;

      await sql`
          INSERT INTO recurrences
            (id, owner_key, request_id, mode, template_id, template_kind,
             template_version, target_project_id, target_project_version,
             timezone, start_date, end_date, frequency, interval, weekdays,
             month_day, due_offset_days, state, version, created_at, updated_at)
          VALUES
            (${projectRecurrenceId}, 'local', ${projectRequestId}, 'project',
             ${projectTemplateId}, 'project', 3, NULL, NULL, 'UTC',
             '2026-03-02', NULL, 'weekly', 1, ${sql.array(["MO"])}, NULL, 2,
             'active', 1, ${now}, ${now})
        `;
      await sql`
          INSERT INTO recurrences
            (id, owner_key, request_id, mode, template_id, template_kind,
             template_version, target_project_id, target_project_version,
             timezone, start_date, end_date, frequency, interval, weekdays,
             month_day, due_offset_days, state, version, created_at, updated_at)
          VALUES
            (${questRecurrenceId}, 'local', ${questRequestId}, 'quest',
             ${questTemplateId}, 'quest', 2, ${projectId}, 4, 'UTC',
             '2026-03-02', NULL, 'daily', 1, ${sql.array([])}, NULL, 0,
             'active', 1, ${now}, ${now})
        `;

      await assert.rejects(
        () => sql`
            INSERT INTO recurrences
              (id, owner_key, request_id, mode, template_id, template_kind,
               template_version, timezone, start_date, frequency, interval,
               weekdays, due_offset_days)
            VALUES
              (${randomUUID()}, 'local', ${randomUUID()}, 'project',
               ${projectTemplateId}, 'quest', 3, 'UTC', '2026-03-02',
               'daily', 1, ${sql.array([])}, 0)
          `,
        /recurrences_template_mode_ck|recurrence template/i,
      );
      await assert.rejects(
        () => sql`
            INSERT INTO recurrences
              (id, owner_key, request_id, mode, template_id, template_kind,
               template_version, timezone, start_date, frequency, interval,
               weekdays, due_offset_days)
            VALUES
              (${randomUUID()}, 'foreign', ${randomUUID()}, 'project',
               ${projectTemplateId}, 'project', 3, 'UTC', '2026-03-02',
               'daily', 1, ${sql.array([])}, 0)
          `,
        /template is missing|owner\/version/i,
      );
      await assert.rejects(
        () => sql`
            INSERT INTO recurrences
              (id, owner_key, request_id, mode, template_id, template_kind,
               template_version, timezone, start_date, frequency, interval,
               weekdays, due_offset_days)
            VALUES
              (${randomUUID()}, 'local', ${randomUUID()}, 'project',
               ${projectTemplateId}, 'project', 3, 'UTC', '2026-03-02',
               'weekly', 1, ${sql.array([])}, 0)
          `,
        /recurrences_weekdays_ck/i,
      );
      await assert.rejects(
        () => sql`
            INSERT INTO recurrences
              (id, owner_key, request_id, mode, template_id, template_kind,
               template_version, target_project_id, target_project_version,
               timezone, start_date, frequency, interval, weekdays,
               due_offset_days)
            VALUES
              (${randomUUID()}, 'local', ${randomUUID()}, 'project',
               ${projectTemplateId}, 'project', 3, ${foreignProjectId}, 1,
               'UTC', '2026-03-02', 'daily', 1, ${sql.array([])}, 0)
          `,
        /foreign key/i,
      );

      const pendingOccurrenceId = randomUUID();
      await sql`
          INSERT INTO recurrence_occurrences
            (id, owner_key, recurrence_id, occurrence_key,
             original_scheduled_on, effective_scheduled_on, effective_due_on,
             state, version, created_at, updated_at)
          VALUES
            (${pendingOccurrenceId}, 'local', ${projectRecurrenceId},
             ${`${projectRecurrenceId}:2026-03-02`}, '2026-03-02',
             '2026-03-02', '2026-03-04', 'pending', 1, ${now}, ${now})
        `;
      await assert.rejects(
        () => sql`
            INSERT INTO recurrence_occurrences
              (id, owner_key, recurrence_id, occurrence_key,
               original_scheduled_on, effective_scheduled_on, effective_due_on,
               state, version, created_at, updated_at)
            VALUES
              (${randomUUID()}, 'local', ${projectRecurrenceId},
               ${`${projectRecurrenceId}:other`}, '2026-03-03',
               '2026-03-02', '2026-03-04', 'pending', 1, ${now}, ${now})
          `,
        /duplicate key|recurrence_occurrences_effective_date_uq/i,
      );
      const skippedOccurrenceId = randomUUID();
      await sql`
          INSERT INTO recurrence_occurrences
            (id, owner_key, recurrence_id, occurrence_key,
             original_scheduled_on, effective_scheduled_on, effective_due_on,
             state, version, created_at, updated_at)
          VALUES
            (${skippedOccurrenceId}, 'local', ${projectRecurrenceId},
             ${`${projectRecurrenceId}:2026-03-03`}, '2026-03-03',
             '2026-03-02', '2026-03-04', 'skipped', 1, ${now}, ${now})
        `;
      await assert.rejects(
        () => sql`
            INSERT INTO projects
              (id, owner_key, request_id, name, recurrence_id,
               recurrence_occurrence_key, created_at, updated_at)
            VALUES
              (${randomUUID()}, 'local', ${randomUUID()}, 'Incomplete provenance',
               ${projectRecurrenceId}, ${`${projectRecurrenceId}:2026-03-02`},
               ${now}, ${now})
          `,
        /projects_recurrence_provenance_ck/i,
      );

      await assert.rejects(
        () => sql`
            UPDATE recurrence_occurrences
            SET occurrence_key='changed', original_scheduled_on='2026-03-04'
            WHERE id=${pendingOccurrenceId}
          `,
        /identity and original date are immutable/i,
      );
      await assert.rejects(
        () => sql`
            INSERT INTO recurrence_occurrences
              (id, owner_key, recurrence_id, occurrence_key,
               original_scheduled_on, effective_scheduled_on, effective_due_on,
               state, version, created_at, updated_at)
            VALUES
              (${randomUUID()}, 'local', ${projectRecurrenceId},
               ${`${projectRecurrenceId}:foreign-owner`}, '2026-03-04',
               '2026-03-02', '2026-03-04', 'pending', 1, ${now}, ${now})
          `,
        /duplicate key|effective_date_uq/i,
      );

      const receiptId = randomUUID();
      await sql`
          INSERT INTO recurrence_receipts
            (owner_key, request_id, command, payload_hash, normalized_payload,
             result_json, created_at)
          VALUES
            ('local', ${receiptId}, 'create', ${"a".repeat(64)},
             ${sql.json({ recurrenceId: projectRecurrenceId })},
             ${sql.json({ recurrenceId: projectRecurrenceId })}, ${now})
        `;
      await assert.rejects(
        () => sql`
            INSERT INTO recurrence_receipts
              (owner_key, request_id, command, payload_hash,
               normalized_payload, result_json, created_at)
            VALUES
              ('local', ${receiptId}, 'create', ${"b".repeat(64)},
               ${sql.json({ changed: true })}, ${sql.json({})}, ${now})
          `,
        /duplicate key/i,
      );
      await sql`
          INSERT INTO recurrence_receipts
            (owner_key, request_id, command, payload_hash, normalized_payload,
             result_json, created_at)
          VALUES
            ('foreign', ${receiptId}, 'create', ${"c".repeat(64)},
             ${sql.json({ recurrenceId: projectRecurrenceId })},
             ${sql.json({ recurrenceId: projectRecurrenceId })}, ${now})
        `;

      const createdEventId = randomUUID();
      await sql`
          INSERT INTO recurrence_events
            (id, owner_key, recurrence_id, occurrence_id, request_id,
             event_type, recurrence_version, occurrence_version,
             instance_version, template_id, template_kind, template_version,
             payload_hash, details, created_at)
          VALUES
            (${createdEventId}, 'local', ${projectRecurrenceId}, NULL,
             ${receiptId}, 'recurrence_created', 1, NULL, NULL,
             ${projectTemplateId}, 'project', 3, ${"a".repeat(64)},
             ${sql.json({})}, ${now})
        `;
      await assert.rejects(
        () =>
          sql`UPDATE recurrence_events SET details=${sql.json({ changed: true })} WHERE id=${createdEventId}`,
        /append-only/i,
      );
      await assert.rejects(
        () => sql`DELETE FROM recurrence_events WHERE id=${createdEventId}`,
        /append-only/i,
      );

      const questId = randomUUID();
      await sql`
          INSERT INTO quests
            (id, owner_key, request_id, project_id, title, notes, status,
             created_at, updated_at, version)
          VALUES
            (${questId}, 'local', ${randomUUID()}, NULL, 'Generated quest',
             '', 'ready', ${now}, ${now}, 1)
        `;
      const materializedOccurrenceId = randomUUID();
      const materializeReceiptId = randomUUID();
      await sql`
          INSERT INTO recurrence_receipts
            (owner_key, request_id, command, payload_hash, normalized_payload,
             result_json, created_at)
          VALUES
            ('local', ${materializeReceiptId}, 'materialize', ${"d".repeat(64)},
             ${sql.json({ occurrence: materializedOccurrenceId })},
             ${sql.json({ occurrence: materializedOccurrenceId })}, ${now})
        `;
      await sql`
          INSERT INTO recurrence_occurrences
            (id, owner_key, recurrence_id, occurrence_key,
             original_scheduled_on, effective_scheduled_on, effective_due_on,
             state, version, instance_quest_id, generated_quest_request_id,
             created_at, updated_at)
          VALUES
            (${materializedOccurrenceId}, 'local', ${questRecurrenceId},
             ${`${questRecurrenceId}:2026-03-02`}, '2026-03-02',
             '2026-03-02', '2026-03-02', 'materialized', 1, ${questId},
             ${randomUUID()}, ${now}, ${now})
        `;
      const materializedEventId = randomUUID();
      await sql`
          INSERT INTO recurrence_events
            (id, owner_key, recurrence_id, occurrence_id, request_id,
             event_type, recurrence_version, occurrence_version,
             instance_version, original_scheduled_on,
             effective_scheduled_on, effective_due_on, template_id,
             template_kind, template_version, payload_hash, details, created_at)
          VALUES
            (${materializedEventId}, 'local', ${questRecurrenceId},
             ${materializedOccurrenceId}, ${materializeReceiptId},
             'recurrence_occurrence_materialized', 1, 1, 1, '2026-03-02',
             '2026-03-02', '2026-03-02', ${questTemplateId}, 'quest', 2,
             ${"d".repeat(64)}, ${sql.json({})}, ${now})
        `;
      await assert.rejects(
        () => sql`
            INSERT INTO recurrence_events
              (id, owner_key, recurrence_id, occurrence_id, request_id,
               event_type, recurrence_version, occurrence_version,
               original_scheduled_on, effective_scheduled_on,
               effective_due_on, template_id, template_kind, template_version,
               payload_hash, details, created_at)
            VALUES
              (${randomUUID()}, 'local', ${questRecurrenceId},
               ${materializedOccurrenceId}, ${materializeReceiptId},
               'recurrence_occurrence_materialized', 1, 1, '2026-03-02',
               '2026-03-02', '2026-03-02', ${questTemplateId}, 'quest', 2,
               ${"d".repeat(64)},
               ${sql.json({})}, ${now})
          `,
        /duplicate key/i,
      );

      await sql`
          INSERT INTO agent_runs
            (id, owner_key, quest_id, agent_id, request_id, scenario, status,
             scope, version, created_at, updated_at)
          VALUES
            (${randomUUID()}, 'local', ${questId},
             'b2d3b6a5-9e68-4f49-8c1d-5c2f3e0d7a01', ${randomUUID()},
             'draft', 'queued', ${sql.json({})}, 1, ${now}, ${now})
        `;
      await assert.rejects(
        () => sql`
            UPDATE recurrence_occurrences
            SET effective_scheduled_on='2026-03-03', effective_due_on='2026-03-03', version=2
            WHERE id=${materializedOccurrenceId}
          `,
        /active run/i,
      );

      await assert.rejects(
        () => sql`
            INSERT INTO recurrence_occurrences
              (id, owner_key, recurrence_id, occurrence_key,
               original_scheduled_on, effective_scheduled_on, effective_due_on,
               state, version, instance_project_id, created_at, updated_at)
            VALUES
              (${randomUUID()}, 'local', ${questRecurrenceId},
               ${`${questRecurrenceId}:wrong-mode`}, '2026-03-04',
               '2026-03-04', '2026-03-04', 'materialized', 1,
               ${projectId}, ${now}, ${now})
          `,
        /does not match recurrence mode/i,
      );

      await assert.rejects(
        () => sql`
            INSERT INTO recurrence_occurrences
              (id, owner_key, recurrence_id, occurrence_key,
               original_scheduled_on, effective_scheduled_on, effective_due_on,
               state, version, instance_quest_id, generated_quest_request_id,
               created_at, updated_at)
            VALUES
              (${randomUUID()}, 'local', ${questRecurrenceId},
               ${`${questRecurrenceId}:foreign-target`}, '2026-03-04',
               '2026-03-04', '2026-03-04', 'materialized', 1,
               ${foreignQuestId}, ${randomUUID()}, ${now}, ${now})
          `,
        /foreign key|owner/i,
      );
    });
  },
);
