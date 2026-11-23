import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { admitCoordinatorInTransaction } from "../lib/db/coordinator-admission.ts";
import { withDisposableDatabase } from "./disposable-database.mjs";

import {
  admissionInput,
  fixtureIds,
  seedCoordinatorSources,
} from "./fixtures/m17-coordinator-db.mjs";

test(
  "migrated coordinator schema persists MockAdapter rows and replays",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    await withDisposableDatabase(
      "momentum_m17_coordinator",
      async (database) => {
        const [sparseMigration] = await database.sql`
        SELECT id FROM schema_migrations
        WHERE id = '0033_m17_coordinator_schema'
      `;
        if (!sparseMigration) {
          const heldSchema = await readFile(
            new URL(
              "../held-migrations/0033_m17_coordinator_schema.sql",
              import.meta.url,
            ),
            "utf8",
          );
          await database.sql.unsafe(heldSchema);
        }
        const [constraint] = await database.sql`
        SELECT conname
        FROM pg_constraint
        WHERE conname = 'agent_runs_assistant_kind_fk'
      `;
        assert.equal(constraint.conname, "agent_runs_assistant_kind_fk");
        await seedCoordinatorSources(database.sql);
        const input = admissionInput();
        const first = await database.sql.begin(
          "isolation level repeatable read",
          (tx) => admitCoordinatorInTransaction(tx, input),
        );
        assert.equal(first.created, true);
        assert.equal(first.recipe.request.destination, "mock");
        assert.equal(first.recipe.run.runKind, "assistant_coordinator");

        const replay = await database.sql.begin(
          "isolation level repeatable read",
          (tx) => admitCoordinatorInTransaction(tx, input),
        );
        assert.equal(replay.created, false);
        assert.equal(replay.recipe.run.id, first.recipe.run.id);
        assert.equal(
          replay.recipe.artifact.checksum,
          first.recipe.artifact.checksum,
        );

        const [counts] = await database.sql`
        SELECT
          (SELECT count(*)::int FROM assistant_requests WHERE kind='coordinator') AS requests,
          (SELECT count(*)::int FROM agent_runs WHERE run_kind='assistant_coordinator') AS runs,
          (SELECT count(*)::int FROM run_events WHERE run_id=${first.recipe.run.id}) AS events,
          (SELECT count(*)::int FROM run_artifacts WHERE run_id=${first.recipe.run.id}) AS artifacts
      `;
        assert.deepEqual(
          { ...counts },
          { requests: 1, runs: 1, events: 2, artifacts: 1 },
        );

        await database.sql`
        UPDATE projects SET version = 5 WHERE id = ${fixtureIds.project}
      `;
        await assert.rejects(
          database.sql.begin("isolation level repeatable read", (tx) =>
            admitCoordinatorInTransaction(tx, input),
          ),
          /has changed version/,
        );
        const [after] = await database.sql`
        SELECT count(*)::int AS count
        FROM agent_runs WHERE run_kind='assistant_coordinator'
      `;
        assert.equal(after.count, 1);

        const coordinatorScope = first.recipe.request.scope;
        const coordinatorRequest = randomUUID();
        await database.sql`
        INSERT INTO assistant_requests
          (id, owner_key, request_id, kind, question, scope, fingerprint, destination)
        VALUES
          (${coordinatorRequest}, 'local', ${randomUUID()}, 'coordinator',
           ${first.recipe.request.question},
           ${JSON.stringify(coordinatorScope)}::text::jsonb,
           ${first.recipe.request.fingerprint}, 'mock')
      `;
        await assert.rejects(
          database.sql`
          INSERT INTO agent_runs
            (id, owner_key, assistant_request_id, agent_id, request_id,
             quest_id, content_item_id, run_kind, scenario, scope, status,
             review_state, version, adapter_id)
          SELECT ${randomUUID()}, 'local', ${coordinatorRequest}, id, ${randomUUID()},
                 ${fixtureIds.quest}, NULL, 'assistant_coordinator', 'draft',
                 ${JSON.stringify(first.recipe.run.scope)}::text::jsonb,
                 'queued', NULL, 1, 'mock'
          FROM agents WHERE template_id = 'movement'
        `,
          /agent_runs_kind_target_check/,
        );

        await assert.rejects(
          database.sql`
          INSERT INTO assistant_requests
            (id, owner_key, request_id, kind, question, scope, fingerprint, destination)
          VALUES
            (${randomUUID()}, 'local', ${randomUUID()}, 'coordinator',
             ${coordinatorScope.goal},
             ${JSON.stringify(coordinatorScope)}::text::jsonb,
             ${first.recipe.request.fingerprint}, 'remote')
        `,
          /assistant_requests_destination_check/,
        );

        const guideRequest = randomUUID();
        await database.sql`
        INSERT INTO assistant_requests
          (id, owner_key, request_id, kind, question, scope, fingerprint, destination)
        VALUES
          (${guideRequest}, 'local', ${randomUUID()}, 'guide', 'Guide request',
           '{}'::jsonb, ${"b".repeat(64)}, 'mock')
      `;
        await assert.rejects(
          database.sql`
          INSERT INTO agent_runs
            (id, owner_key, assistant_request_id, agent_id, request_id,
             quest_id, content_item_id, run_kind, scenario, scope, status,
             review_state, version, adapter_id)
          SELECT ${randomUUID()}, 'local', ${guideRequest}, id, ${randomUUID()},
                 NULL, NULL, 'assistant_coordinator', 'draft',
                 ${JSON.stringify(first.recipe.run.scope)}::text::jsonb,
                 'queued', NULL, 1, 'mock'
          FROM agents WHERE template_id = 'movement'
        `,
          /agent_runs_assistant_kind_fk/,
        );

        const insertCoordinatorRequest = async (
          id,
          scope = coordinatorScope,
        ) => {
          await database.sql`
          INSERT INTO assistant_requests
            (id, owner_key, request_id, kind, question, scope, fingerprint, destination)
          VALUES
            (${id}, 'local', ${randomUUID()}, 'coordinator', ${scope.goal},
             ${JSON.stringify(scope)}::text::jsonb,
             ${first.recipe.request.fingerprint}, 'mock')
        `;
        };
        await assert.rejects(
          insertCoordinatorRequest(randomUUID(), {
            ...coordinatorScope,
            proposalVersion: null,
          }),
          /assistant_requests_coordinator_scope_check/,
        );
        await assert.rejects(
          insertCoordinatorRequest(randomUUID(), {
            ...coordinatorScope,
            sourceRefs: [
              {
                ...coordinatorScope.sourceRefs[0],
                version: null,
              },
            ],
          }),
          /assistant_requests_coordinator_scope_check/,
        );
        await assert.rejects(
          database.sql`
          INSERT INTO assistant_requests
            (id, owner_key, request_id, kind, question, scope, fingerprint, destination)
          VALUES
            (${randomUUID()}, 'local', ${randomUUID()}, 'coordinator',
             'Different question', ${JSON.stringify(coordinatorScope)}::text::jsonb,
             ${first.recipe.request.fingerprint}, 'mock')
        `,
          /assistant_requests_coordinator_scope_check/,
        );

        const acceptedRequest = randomUUID();
        await insertCoordinatorRequest(acceptedRequest);
        await assert.rejects(
          database.sql`
          INSERT INTO agent_runs
            (id, owner_key, assistant_request_id, agent_id, request_id,
             quest_id, content_item_id, run_kind, scenario, scope, status,
             review_state, version, adapter_id)
          SELECT ${randomUUID()}, 'local', ${acceptedRequest}, id, ${randomUUID()},
                 NULL, NULL, 'assistant_coordinator', 'draft',
                 ${JSON.stringify(first.recipe.run.scope)}::text::jsonb,
                 'completed', 'accepted', 2, 'mock'
          FROM agents WHERE template_id = 'movement'
        `,
          /coordinator accepted run requires an immutable acceptance event/i,
        );

        const queuedRequest = randomUUID();
        await insertCoordinatorRequest(queuedRequest);
        const [queuedRun] = await database.sql`
        INSERT INTO agent_runs
          (id, owner_key, assistant_request_id, agent_id, request_id,
           quest_id, content_item_id, run_kind, scenario, scope, status,
           review_state, version, adapter_id)
        SELECT ${randomUUID()}, 'local', ${queuedRequest}, id, ${randomUUID()},
               NULL, NULL, 'assistant_coordinator', 'draft',
               ${JSON.stringify(first.recipe.run.scope)}::text::jsonb,
               'queued', NULL, 1, 'mock'
        FROM agents WHERE template_id = 'movement'
        RETURNING id
      `;
        assert.ok(queuedRun.id);

        // Restore the source version so the following replay reaches artifact
        // integrity rather than being masked by the earlier stale-source case.
        await database.sql`
        UPDATE projects SET version = 4 WHERE id = ${fixtureIds.project}
      `;
        await database.sql`
        UPDATE run_artifacts
        SET body = 'tampered'
        WHERE run_id = ${first.recipe.run.id}
      `;
        await assert.rejects(
          database.sql.begin("isolation level repeatable read", (tx) =>
            admitCoordinatorInTransaction(tx, input),
          ),
          /artifact|integrity|different persisted/i,
        );
      },
    );
  },
);
