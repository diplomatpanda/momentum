import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import test from "node:test";

const runDisposable = Boolean(process.env.TEST_DATABASE_URL);

test(
  "follow-up DAL applies, replays, fences stale requests, and lists safe fields",
  { skip: !runDisposable, timeout: 90_000 },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    await withDisposableDatabase(
      "momentum_m25_followup_dal",
      async ({ sql, url }) => {
        const [migration] =
          await sql`SELECT 1 FROM schema_migrations WHERE id='0039_people_followups_privacy'`;
        assert.ok(
          migration,
          "the disposable database applies the People follow-up migration",
        );
        const [dates] =
          await sql`SELECT m25_follow_up_date(transaction_timestamp(), 'UTC')::text AS today,
        (m25_follow_up_date(transaction_timestamp(), 'UTC') + 1)::text AS tomorrow,
        (m25_follow_up_date(transaction_timestamp(), 'UTC') + 6)::text AS snooze_date,
        (m25_follow_up_date(transaction_timestamp(), 'UTC') + 7)::text AS another_snooze_date`;
        const {
          today,
          tomorrow,
          snooze_date: snoozeDate,
          another_snooze_date: otherSnoozeDate,
        } = dates;
        process.env.DATABASE_URL = url;
        const { createJiti } = await import("jiti");
        const jiti = createJiti(import.meta.url, {
          alias: {
            "server-only": fileURLToPath(
              new URL("./fixtures/server-only-empty.mjs", import.meta.url),
            ),
          },
        });
        const { createInteraction, updateInteraction } = await jiti.import(
          "../lib/db/people-interactions.ts",
        );
        const { applyFollowUpAction, listFollowUps } = await jiti.import(
          "../lib/db/people-follow-ups.ts",
        );
        const [clockCheck] = await sql`SELECT
        m25_follow_up_date('2026-03-08 04:59:59+00', 'America/New_York')::text AS before_spring,
        m25_follow_up_date('2026-03-08 05:00:00+00', 'America/New_York')::text AS spring,
        m25_follow_up_date('2026-11-02 04:59:59+00', 'America/New_York')::text AS before_fall,
        m25_follow_up_date('2026-11-02 05:00:00+00', 'America/New_York')::text AS fall`;
        assert.deepEqual(clockCheck, {
          before_spring: "2026-03-07",
          spring: "2026-03-08",
          before_fall: "2026-11-01",
          fall: "2026-11-02",
        });
        const personId = randomUUID();
        const now = new Date().toISOString();
        await sql`
        INSERT INTO people
          (id, request_id, display_name, normalized_display_name,
           contact_channels, notes, created_at, updated_at)
        VALUES
          (${personId}, ${randomUUID()}, 'M25 Action Person',
           'm25 action person', '[{"kind":"email","value":"private"}]'::jsonb,
           'private note', ${now}, ${now})
      `;
        const created = await createInteraction({
          requestId: randomUUID(),
          personId,
          occurredAt: "2026-11-20T12:00:00.000Z",
          summary: "Action fixture",
          channel: "note",
        });
        await sql.begin(async (tx) => {
          await tx.unsafe("SET LOCAL momentum.follow_up_writer='m25'");
          await tx`
          UPDATE person_interactions
          SET follow_up_on=${today}, follow_up_status='pending',
              version=2, updated_at='2026-11-23T12:00:00.000Z'
          WHERE id=${created.interaction.id} AND version=1
        `;
          await tx`
          INSERT INTO person_interaction_versions
            (id, owner_key, interaction_id, version, occurred_at, summary,
             channel, follow_up_on, follow_up_status, follow_up_snoozed_until,
             follow_up_completed_at, source_item_id, source_item_version,
             recorded_at)
          SELECT gen_random_uuid(), owner_key, id, version, occurred_at,
                 summary, channel, follow_up_on, follow_up_status,
                 follow_up_snoozed_until, follow_up_completed_at,
                 source_item_id, source_item_version, now()
          FROM person_interactions WHERE id=${created.interaction.id}
        `;
        });

        const request = {
          ownerKey: "local",
          personId,
          interactionId: created.interaction.id,
          requestId: randomUUID(),
          version: 2,
          expectedFollowUpOn: today,
          expectedSnoozedUntil: null,
          action: "snooze",
          until: snoozeDate,
        };
        const delivered = await Promise.all([
          applyFollowUpAction(request),
          applyFollowUpAction(request),
        ]);
        const applied = delivered.find((entry) => !entry.replayed);
        const repeated = delivered.find((entry) => entry.replayed);
        assert.ok(applied && repeated);
        assert.deepEqual(repeated.interaction, applied.interaction);
        assert.equal(applied.replayed, false);
        assert.equal(applied.interaction.version, 3);
        assert.equal(applied.interaction.followUpStatus, "snoozed");
        assert.equal(applied.interaction.followUpSnoozedUntil, snoozeDate);
        assert.equal(applied.resultingVersion, 3);

        const replay = await applyFollowUpAction({
          ...request,
          personId: personId.toUpperCase(),
          interactionId: request.interactionId.toUpperCase(),
          requestId: request.requestId.toUpperCase(),
        });
        assert.equal(replay.replayed, true);
        assert.deepEqual(replay.interaction, applied.interaction);
        assert.equal(replay.interaction.version, 3);
        assert.equal(replay.interaction.followUpStatus, "snoozed");
        assert.equal(replay.interaction.summary, "Action fixture");
        await updateInteraction(created.interaction.id, {
          version: 3,
          summary: "Unrelated metadata edit",
        });
        const replayAfterEdit = await applyFollowUpAction(request);
        assert.equal(replayAfterEdit.replayed, true);
        assert.equal(replayAfterEdit.interaction.version, 3);
        assert.equal(replayAfterEdit.interaction.summary, "Action fixture");

        await assert.rejects(
          () =>
            sql`
            INSERT INTO person_follow_up_actions
              (id, owner_key, person_id, interaction_id, request_id, action,
               expected_version, expected_follow_up_on, resulting_version,
               from_status, to_status, from_follow_up_on, to_follow_up_on,
               requested_snoozed_until, snoozed_until, payload_hash,
               result_checksum, result_created_at, result_updated_at, calendar_on, recorded_at)
            VALUES
              (${randomUUID()}, 'local', ${personId}, ${created.interaction.id},
               ${randomUUID()}, 'snooze', 2, ${today}, 3, 'pending',
               'snoozed', ${today}, ${today}, ${snoozeDate},
               ${snoozeDate}, ${"e".repeat(64)}, ${"f".repeat(64)},
               now(), now(), m25_follow_up_date(transaction_timestamp(), 'UTC'), now())
          `,
          /current projection version does not match expected version/i,
        );

        await assert.rejects(
          () =>
            applyFollowUpAction({
              ...request,
              until: otherSnoozeDate,
            }),
          /request_conflict/i,
        );
        await assert.rejects(
          () =>
            applyFollowUpAction({
              ...request,
              requestId: randomUUID(),
            }),
          /version_conflict/i,
        );
        await assert.rejects(
          () =>
            applyFollowUpAction({ ...request, interactionId: randomUUID() }),
          /request_conflict/i,
        );
        const rescheduled = await applyFollowUpAction({
          ownerKey: "local",
          personId,
          interactionId: created.interaction.id,
          requestId: randomUUID(),
          version: 4,
          expectedFollowUpOn: today,
          expectedSnoozedUntil: snoozeDate,
          action: "reschedule",
          followUpOn: today,
        });
        assert.equal(rescheduled.interaction.followUpStatus, "pending");
        // Pre-seed a conflicting future snapshot to force the second DAL write
        // to fail after the projection update has begun. The transaction must
        // roll the projection back and append no receipt.
        await sql`
        INSERT INTO person_interaction_versions
          (id, owner_key, interaction_id, version, occurred_at, summary,
           channel, follow_up_on, follow_up_status, follow_up_snoozed_until,
           follow_up_completed_at, source_item_id, source_item_version,
           recorded_at)
        SELECT gen_random_uuid(), owner_key, id, 6, occurred_at, summary,
               channel, follow_up_on, follow_up_status,
               follow_up_snoozed_until, follow_up_completed_at,
               source_item_id, source_item_version, now()
        FROM person_interactions
        WHERE id=${created.interaction.id}
      `;
        await assert.rejects(
          () =>
            applyFollowUpAction({
              ownerKey: "local",
              personId,
              interactionId: created.interaction.id,
              requestId: randomUUID(),
              version: 5,
              expectedFollowUpOn: today,
              expectedSnoozedUntil: null,
              action: "reschedule",
              followUpOn: tomorrow,
            }),
          /duplicate key|unique constraint/i,
        );
        const [rolledBack] = await sql`
        SELECT version, to_char(follow_up_on, 'YYYY-MM-DD') AS follow_up_on
        FROM person_interactions WHERE id=${created.interaction.id}
      `;
        assert.deepEqual(rolledBack, { version: 5, follow_up_on: today });
        const [counts] = await sql`
        SELECT count(*)::int AS actions
        FROM person_follow_up_actions
        WHERE interaction_id=${created.interaction.id}
      `;
        assert.equal(counts.actions, 2);

        const completionSeed = await createInteraction({
          requestId: randomUUID(),
          personId,
          occurredAt: "2026-11-23T15:00:00.000Z",
          summary: "Completion seed",
          channel: "call",
        });
        await sql.begin(async (tx) => {
          await tx.unsafe("SET LOCAL momentum.follow_up_writer='m25'");
          await tx`
            UPDATE person_interactions
            SET follow_up_on=${today}, follow_up_status='pending',
                version=2, updated_at='2026-11-23T15:00:00.000Z'
            WHERE id=${completionSeed.interaction.id} AND version=1
          `;
          await tx`
            INSERT INTO person_interaction_versions
              (id, owner_key, interaction_id, version, occurred_at, summary,
               channel, follow_up_on, follow_up_status, follow_up_snoozed_until,
               follow_up_completed_at, source_item_id, source_item_version,
               recorded_at)
            SELECT gen_random_uuid(), owner_key, id, version, occurred_at,
                   summary, channel, follow_up_on, follow_up_status,
                   follow_up_snoozed_until, follow_up_completed_at,
                   source_item_id, source_item_version, now()
            FROM person_interactions WHERE id=${completionSeed.interaction.id}
          `;
        });
        const completionRequest = {
          ownerKey: "local",
          personId,
          interactionId: completionSeed.interaction.id,
          requestId: randomUUID(),
          version: 2,
          expectedFollowUpOn: today,
          expectedSnoozedUntil: null,
          action: "complete",
          resultingInteraction: {
            occurredAt: "2026-11-23T16:00:00.000Z",
            summary: "Sent the requested update",
            channel: "email",
          },
        };
        const completed = await applyFollowUpAction(completionRequest);
        assert.equal(completed.replayed, false);
        assert.equal(
          completed.resultingInteraction?.summary,
          "Sent the requested update",
        );
        const completedReplay = await applyFollowUpAction(completionRequest);
        assert.equal(completedReplay.replayed, true);
        assert.equal(
          completedReplay.resultingInteraction?.id,
          completed.resultingInteraction?.id,
        );
        const [linkedCount] = await sql`
          SELECT count(*)::int AS count FROM person_interactions
          WHERE request_id=${completionRequest.requestId}
        `;
        assert.equal(linkedCount.count, 1);

        const listed = await listFollowUps({ view: "all" });
        assert.equal(listed.length, 1);
        assert.equal(listed[0].personDisplayName, "M25 Action Person");
        assert.equal("contactChannels" in listed[0], false);
        assert.equal("notes" in listed[0], false);
      },
    );
  },
);

test(
  "follow-up DAL rejects non-local ownership before opening a write",
  { skip: !runDisposable },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    await withDisposableDatabase("momentum_m25_followup_owner", async () => {
      const { createJiti } = await import("jiti");
      const jiti = createJiti(import.meta.url, {
        alias: {
          "server-only": fileURLToPath(
            new URL("./fixtures/server-only-empty.mjs", import.meta.url),
          ),
        },
      });
      const { applyFollowUpAction } = await jiti.import(
        "../lib/db/people-follow-ups.ts",
      );
      await assert.rejects(
        () =>
          applyFollowUpAction({
            ownerKey: "foreign",
            personId: randomUUID(),
            interactionId: randomUUID(),
            requestId: randomUUID(),
            version: 1,
            expectedFollowUpOn: null,
            expectedSnoozedUntil: null,
            action: "reschedule",
            followUpOn: "2026-11-24",
          }),
        /local-owner/i,
      );
    });
  },
);
