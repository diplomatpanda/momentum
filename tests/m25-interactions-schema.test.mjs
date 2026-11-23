import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";

const runDisposable = Boolean(process.env.TEST_DATABASE_URL);

test(
  "M25 interaction DAL and schema preserve replay, provenance, tombstones, and restrictions",
  { skip: !runDisposable },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    await withDisposableDatabase(
      "momentum_m25_interactions",
      async ({ sql, url }) => {
        process.env.DATABASE_URL = url;
        const { createJiti } = await import("jiti");
        const jiti = createJiti(import.meta.url, {
          alias: {
            "server-only": fileURLToPath(
              new URL("./fixtures/server-only-empty.mjs", import.meta.url),
            ),
          },
        });
        const {
          createInteraction,
          createRelationship,
          getInteraction,
          removeRelationship,
          updateInteraction,
        } = await jiti.import("../lib/db/people-interactions.ts");
        const now = new Date().toISOString();
        const personId = randomUUID();
        const itemId = randomUUID();
        const projectId = randomUUID();
        const personRequestId = randomUUID();
        const itemRequestId = randomUUID();
        const projectRequestId = randomUUID();

        const [{ count: migrationCount }] = await sql`
          SELECT count(*) AS count
          FROM schema_migrations
          WHERE id='0024_people_interactions'
        `;
        assert.equal(Number(migrationCount), 1);
        for (const table of [
          "person_interactions",
          "person_interaction_versions",
          "person_interaction_sources",
          "person_relationships",
          "person_relationship_removals",
        ]) {
          const [{ present }] = await sql`
            SELECT to_regclass(${`public.${table}`}) IS NOT NULL AS present
          `;
          assert.equal(present, true, table);
        }

        await sql`
          INSERT INTO people
            (id, owner_key, request_id, display_name, normalized_display_name,
             contact_channels, notes, created_at, updated_at)
          VALUES
            (${personId}, 'local', ${personRequestId}, 'Ada Lovelace',
             'ada lovelace', '[]'::jsonb, '', ${now}, ${now})
        `;
        await sql`
          INSERT INTO content_items
            (id, owner_key, request_id, kind, title, body, captured_at,
             created_at, updated_at)
          VALUES
            (${itemId}, 'local', ${itemRequestId}, 'Note', 'Meeting note',
             'Discussed the next release.', ${now}, ${now}, ${now})
        `;
        await sql`
          INSERT INTO projects
            (id, owner_key, request_id, name, created_at, updated_at)
          VALUES
            (${projectId}, 'local', ${projectRequestId}, 'M25', ${now}, ${now})
        `;

        const createRequest = randomUUID();
        const created = await createInteraction({
          requestId: createRequest,
          personId,
          occurredAt: "2026-11-23T15:00:00.000Z",
          summary: "Reviewed the interaction schema.",
          channel: "call",
          followUpOn: "2026-11-30",
          sourceItemId: itemId,
          sourceItemVersion: 1,
          provenance: [
            {
              fieldName: "summary",
              sourceItemId: itemId,
              sourceItemVersion: 1,
              sourceLocator: "body[0:38]",
            },
            {
              fieldName: "summary",
              sourceItemId: itemId,
              sourceItemVersion: 1,
              sourceLocator: "body[0:38]",
            },
          ],
        });
        assert.equal(created.created, true);
        assert.equal(created.interaction.provenance.length, 1);
        assert.equal(
          (
            await createInteraction({
              requestId: createRequest,
              personId,
              occurredAt: "2026-11-23T15:00:00.000Z",
              summary: "Reviewed the interaction schema.",
              channel: "call",
              followUpOn: "2026-11-30",
              sourceItemId: itemId,
              sourceItemVersion: 1,
              provenance: [
                {
                  fieldName: "summary",
                  sourceItemId: itemId,
                  sourceItemVersion: 1,
                  sourceLocator: "body[0:38]",
                },
              ],
            })
          ).created,
          false,
        );
        await assert.rejects(
          () =>
            createInteraction({
              requestId: createRequest,
              personId,
              occurredAt: "2026-11-23T15:00:00.000Z",
              summary: "Different replay payload.",
              channel: "call",
              sourceItemId: itemId,
              sourceItemVersion: 1,
            }),
          /different interaction/i,
        );
        await assert.rejects(
          () =>
            createInteraction({
              requestId: randomUUID(),
              personId,
              occurredAt: "2026-11-23T15:00:00.000Z",
              summary: "Half source pair.",
              channel: "call",
              sourceItemId: itemId,
            }),
          /supplied together/i,
        );
        await assert.rejects(
          () =>
            createInteraction({
              requestId: randomUUID(),
              personId,
              occurredAt: "2026-11-23T15:00:00.000Z",
              summary: "Invalid civil date.",
              channel: "call",
              followUpOn: "2026-02-30",
            }),
          /ISO date/i,
        );

        const preserved = await updateInteraction(created.interaction.id, {
          version: 1,
          summary: "Updated summary.",
        });
        assert.equal(preserved.conflict, false);
        assert.equal(preserved.interaction.version, 2);
        assert.equal(preserved.interaction.sourceItemId, itemId);
        await assert.rejects(
          () =>
            updateInteraction(created.interaction.id, {
              version: 2,
              sourceItemId: null,
              sourceItemVersion: 1,
            }),
          /supplied together/i,
        );
        await assert.rejects(
          () =>
            updateInteraction(created.interaction.id, {
              version: 2,
              sourceItemId: itemId,
              sourceItemVersion: null,
            }),
          /supplied together/i,
        );
        const updated = await updateInteraction(created.interaction.id, {
          version: 2,
          sourceItemId: null,
          sourceItemVersion: null,
        });
        assert.equal(updated.conflict, false);
        assert.equal(updated.interaction.version, 3);
        assert.equal(updated.interaction.sourceItemId, null);
        assert.equal((await getInteraction(created.interaction.id)).version, 3);
        const replayAfterEdit = await createInteraction({
          requestId: createRequest,
          personId,
          occurredAt: "2026-11-23T15:00:00.000Z",
          summary: "Reviewed the interaction schema.",
          channel: "call",
          followUpOn: "2026-11-30",
          sourceItemId: itemId,
          sourceItemVersion: 1,
          provenance: [
            {
              fieldName: "summary",
              sourceItemId: itemId,
              sourceItemVersion: 1,
              sourceLocator: "body[0:38]",
            },
          ],
        });
        assert.equal(replayAfterEdit.created, false);
        assert.equal(replayAfterEdit.interaction.version, 3);
        await assert.rejects(
          () =>
            createInteraction({
              requestId: createRequest,
              personId,
              occurredAt: "2026-11-23T15:00:00.000Z",
              summary: "Altered after edit.",
              channel: "call",
              followUpOn: "2026-11-30",
              sourceItemId: itemId,
              sourceItemVersion: 1,
              provenance: [
                {
                  fieldName: "summary",
                  sourceItemId: itemId,
                  sourceItemVersion: 1,
                  sourceLocator: "body[0:38]",
                },
              ],
            }),
          /different interaction/i,
        );

        const relationshipRequest = randomUUID();
        const relationship = await createRelationship({
          requestId: relationshipRequest,
          personId,
          targetKind: "project",
          targetId: projectId,
        });
        assert.equal(relationship.created, true);
        const replay = await createRelationship({
          requestId: relationshipRequest,
          personId,
          targetKind: "project",
          targetId: projectId,
        });
        assert.equal(replay.created, false);
        await assert.rejects(
          () =>
            createRelationship({
              requestId: relationshipRequest,
              personId,
              targetKind: "library",
              targetId: randomUUID(),
            }),
          /different relationship/i,
        );

        await assert.rejects(
          () =>
            sql`
              INSERT INTO person_relationships
                (id, owner_key, request_id, person_id, library_item_id,
                 project_id, version, created_at, updated_at)
              VALUES
                (${randomUUID()}, 'local', ${randomUUID()}, ${personId},
                 ${itemId}, ${projectId}, 1, ${now}, ${now})
            `,
          /person_relationships_target_ck/i,
        );
        await assert.rejects(
          () =>
            sql`
              UPDATE person_relationships
              SET removed_at=${now}
              WHERE id=${relationship.relationship.id}
            `,
          /person_relationships_removal_pair_ck/i,
        );
        await assert.rejects(
          () =>
            sql`
              UPDATE person_relationships
              SET removed_request_id=${randomUUID()}
              WHERE id=${relationship.relationship.id}
            `,
          /person_relationships_removal_pair_ck/i,
        );
        await assert.rejects(
          () => sql`DELETE FROM people WHERE id=${personId}`,
          /person_relationships_person_id_fkey/i,
        );
        await assert.rejects(
          () => sql`DELETE FROM projects WHERE id=${projectId}`,
          /person_relationships_project_id_fkey/i,
        );

        const removalRequest = randomUUID();
        const removed = await removeRelationship({
          personId,
          relationshipId: relationship.relationship.id,
          requestId: removalRequest,
          version: 1,
        });
        assert.equal(removed.removed, true);
        assert.equal(removed.relationship.version, 2);
        const [{ removalCount }] = await sql`
          SELECT count(*) AS "removalCount"
          FROM person_relationship_removals
          WHERE relationship_id=${relationship.relationship.id}
        `;
        assert.equal(Number(removalCount), 1);
        const removalReplay = await removeRelationship({
          personId,
          relationshipId: relationship.relationship.id,
          requestId: removalRequest,
          version: 1,
        });
        assert.equal(removalReplay.removed, false);
        await assert.rejects(
          () =>
            removeRelationship({
              personId,
              relationshipId: relationship.relationship.id,
              requestId: removalRequest,
              version: 2,
            }),
          /different relationship/i,
        );
        await assert.rejects(
          () => sql`DELETE FROM projects WHERE id=${projectId}`,
          /person_relationships_project_id_fkey/i,
        );
        await assert.rejects(
          () =>
            sql`DELETE FROM person_relationships WHERE id=${relationship.relationship.id}`,
          /person_relationship_removals_relationship_id_fkey/i,
        );
      },
    );
  },
);
