import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import test from "node:test";

const runDisposable = Boolean(process.env.TEST_DATABASE_URL);

test(
  "0039 preserves each historical follow-up date and fences the legacy writer",
  { skip: !runDisposable },
  async () => {
    const { createDisposableDatabase } =
      await import("./disposable-database.mjs");
    const database = await createDisposableDatabase("momentum_m25_0039", {
      migrate: false,
    });
    try {
      const migrationDirectory = fileURLToPath(
        new URL("../migrations/", import.meta.url),
      );
      const followUpMigration = new URL(
        "../migrations/0039_people_followups_privacy.sql",
        import.meta.url,
      );
      await database.sql`
        CREATE TABLE schema_migrations (
          id TEXT PRIMARY KEY,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `;
      const names = (await import("node:fs/promises")).readdir(
        migrationDirectory,
      );
      for (const name of (await names)
        .filter((value) => /^00(?:0[1-9]|1[0-9]|2[0-4])_.*\.sql$/.test(value))
        .sort()) {
        await database.sql.unsafe(
          await readFile(`${migrationDirectory}${name}`, "utf8"),
        );
        await database.sql`INSERT INTO schema_migrations (id) VALUES (${name.slice(0, -4)})`;
      }

      process.env.DATABASE_URL = database.url;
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
      const personId = randomUUID();
      const now = new Date().toISOString();
      await database.sql`
        INSERT INTO people
          (id, owner_key, request_id, display_name, normalized_display_name,
           contact_channels, notes, created_at, updated_at)
        VALUES
          (${personId}, 'local', ${randomUUID()}, 'M25 Fixture Person',
           'm25 fixture person', '[]'::jsonb, '', ${now}, ${now})
      `;

      const created = await createInteraction({
        requestId: randomUUID(),
        personId,
        occurredAt: "2026-11-20T12:00:00.000Z",
        summary: "Historical v1",
        channel: "note",
        followUpOn: "2026-11-30",
      });
      const edited = await updateInteraction(created.interaction.id, {
        version: 1,
        followUpOn: "2026-12-01",
      });
      assert.equal(edited.interaction.version, 2);

      await database.sql.unsafe(await readFile(followUpMigration, "utf8"));
      await database.sql`INSERT INTO schema_migrations (id) VALUES ('0039_people_followups_privacy')`;

      const history = await database.sql`
        SELECT version, to_char(follow_up_on, 'YYYY-MM-DD') AS follow_up_on,
               follow_up_status
        FROM person_interaction_versions
        WHERE interaction_id=${created.interaction.id}
        ORDER BY version
      `;
      assert.deepEqual(
        history.map((row) => [
          Number(row.version),
          row.follow_up_on,
          row.follow_up_status,
        ]),
        [
          [1, "2026-11-30", "pending"],
          [2, "2026-12-01", "pending"],
        ],
      );

      const metadata = await updateInteraction(created.interaction.id, {
        version: 2,
        summary: "Legacy metadata edit is allowed",
      });
      assert.equal(metadata.interaction.version, 3);
      assert.equal(metadata.interaction.followUpOn, "2026-12-01");
      await assert.rejects(
        () =>
          updateInteraction(created.interaction.id, {
            version: 3,
            followUpOn: "2026-12-02",
          }),
        /use the follow-up action endpoint/i,
      );
      await assert.rejects(
        () => database.sql`
          UPDATE person_interactions SET follow_up_on='2026-12-02'
          WHERE id=${created.interaction.id}
        `,
        /legacy follow-up state write rejected/i,
      );
      const unchanged = await database.sql`
        SELECT version, to_char(follow_up_on, 'YYYY-MM-DD') AS follow_up_on,
               follow_up_status
        FROM person_interactions
        WHERE id=${created.interaction.id}
      `;
      assert.deepEqual(unchanged[0], {
        version: 3,
        follow_up_on: "2026-12-01",
        follow_up_status: "pending",
      });

      await assert.rejects(
        () => database.sql`
          INSERT INTO person_interactions
            (id, request_id, request_payload_hash, person_id, occurred_at,
             summary, channel, follow_up_on, created_at, updated_at)
          VALUES (${randomUUID()}, ${randomUUID()}, ${"a".repeat(64)}, ${personId}, now(),
                  'Legacy dated create is blocked', 'note', '2026-12-03', now(), now())
        `,
        /legacy follow-up date write rejected/i,
      );
      assert.equal(
        Number(
          (
            await database.sql`
              SELECT count(*) AS count
              FROM person_interactions
              WHERE person_id=${personId}
                AND summary='Legacy dated create is blocked'
            `
          )[0].count,
        ),
        0,
      );
      const undated = await createInteraction({
        requestId: randomUUID(),
        personId,
        occurredAt: "2026-11-23T12:00:00.000Z",
        summary: "Legacy metadata-only create",
        channel: "note",
      });
      assert.equal(undated.interaction.followUpOn, null);

      const actionId = randomUUID();
      await database.sql.begin(async (tx) => {
        await tx.unsafe("SET LOCAL momentum.follow_up_writer='m25'");
        await tx`
          INSERT INTO person_interaction_versions
            (id, owner_key, interaction_id, version, occurred_at, summary,
             channel, follow_up_on, follow_up_status, follow_up_snoozed_until,
             follow_up_completed_at, source_item_id, source_item_version,
             recorded_at)
           SELECT gen_random_uuid(), owner_key, id, 4, occurred_at,
                  summary, channel, follow_up_on, 'completed',
                  NULL, '2026-11-23T12:00:00.000Z',
                 source_item_id, source_item_version, now()
          FROM person_interactions
          WHERE id=${created.interaction.id}
        `;
        await tx`
          INSERT INTO person_follow_up_actions
            (id, owner_key, person_id, interaction_id, request_id, action,
             expected_version, expected_follow_up_on, resulting_version,
             from_status, to_status, from_follow_up_on, to_follow_up_on,
             payload_hash, result_checksum, result_created_at,
             result_updated_at, calendar_on, recorded_at)
          VALUES
            (${actionId}, 'local', ${personId}, ${created.interaction.id},
             ${randomUUID()}, 'complete', 3, '2026-12-01', 4, 'pending',
             'completed', '2026-12-01', '2026-12-01', ${"a".repeat(64)},
             m25_follow_up_snapshot_checksum(
               'local', ${personId}, ${created.interaction.id}, 4,
               (SELECT occurred_at FROM person_interaction_versions
                 WHERE interaction_id=${created.interaction.id} AND version=4),
               (SELECT summary FROM person_interaction_versions
                 WHERE interaction_id=${created.interaction.id} AND version=4),
               (SELECT channel FROM person_interaction_versions
                 WHERE interaction_id=${created.interaction.id} AND version=4),
               '2026-12-01', 'completed', NULL,
               '2026-11-23T12:00:00.000Z', NULL, NULL
             ), '2026-11-23T12:00:00.000Z',
             '2026-11-23T12:00:00.000Z', m25_follow_up_date(transaction_timestamp(), 'UTC'), '2026-11-23T12:00:00.000Z')
        `;
        await tx`
          UPDATE person_interactions
          SET follow_up_status='completed', follow_up_snoozed_until=NULL,
              follow_up_completed_at='2026-11-23T12:00:00.000Z',
              version=4, updated_at='2026-11-23T12:00:00.000Z'
          WHERE id=${created.interaction.id} AND owner_key='local' AND version=3
        `;
      });
      await assert.rejects(
        () =>
          database.sql`
            UPDATE person_follow_up_actions
            SET to_status='pending'
            WHERE id=${actionId}
          `,
        /append-only/i,
      );
      await assert.rejects(
        () =>
          database.sql`DELETE FROM person_follow_up_actions WHERE id=${actionId}`,
        /append-only/i,
      );

      const otherPersonId = randomUUID();
      await database.sql`
        INSERT INTO people
          (id, owner_key, request_id, display_name, normalized_display_name,
           contact_channels, notes, created_at, updated_at)
        VALUES
          (${otherPersonId}, 'local', ${randomUUID()}, 'Other Fixture Person',
           'other fixture person', '[]'::jsonb, '', ${now}, ${now})
      `;
      await assert.rejects(
        () =>
          database.sql`
            INSERT INTO person_follow_up_actions
              (id, owner_key, person_id, interaction_id, request_id, action,
               expected_version, resulting_version, from_status, to_status,
               payload_hash, result_checksum, result_created_at,
               result_updated_at, calendar_on, recorded_at)
            VALUES
              (${randomUUID()}, 'local', ${otherPersonId},
               ${created.interaction.id}, ${randomUUID()}, 'complete', 3, 4,
               'pending', 'completed', ${"c".repeat(64)}, ${"d".repeat(64)},
               now(), now(), m25_follow_up_date(transaction_timestamp(), 'UTC'), now())
          `,
        (error) => {
          assert.equal(error.code, "23503");
          assert.match(error.message, /interaction is missing/i);
          return true;
        },
      );
    } finally {
      await database.close();
    }
  },
);
