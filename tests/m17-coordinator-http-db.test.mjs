import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createJiti } from "jiti";
import { fileURLToPath } from "node:url";
import { withDisposableDatabase } from "./disposable-database.mjs";
import {
  admissionInput,
  fixtureIds,
  seedCoordinatorSources,
} from "./fixtures/m17-coordinator-db.mjs";

async function applyHeldSql(sql, path) {
  const id = path.includes("0034")
    ? "0034_m17_coordinator_apply_receipts"
    : "0033_m17_coordinator_schema";
  const [applied] = await sql`SELECT 1 FROM schema_migrations WHERE id=${id}`;
  if (applied) return;
  await sql.unsafe(await readFile(new URL(path, import.meta.url), "utf8"));
}

function request(url, body) {
  return new Request(`http://momentum.test${url}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      host: "momentum.test",
      origin: "http://momentum.test",
      "sec-fetch-site": "same-origin",
    },
    body: JSON.stringify(body),
  });
}

function params() {
  return { params: Promise.resolve({ runId: fixtureIds.run }) };
}

test(
  "held coordinator HTTP routes fail closed, then use real review/accept/apply DAL",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 120_000 },
  async () => {
    const previousDatabaseUrl = process.env.DATABASE_URL;
    const previousEnabled = process.env.MOMENTUM_ENABLE_COORDINATOR_HTTP;
    const previousMarker = process.env.MOMENTUM_COORDINATOR_SCHEMA_MARKER;
    process.env.MOMENTUM_ENABLE_COORDINATOR_HTTP = "1";
    process.env.MOMENTUM_COORDINATOR_SCHEMA_MARKER = "held-0033-0034";

    try {
      await withDisposableDatabase(
        "m17_coordinator_http",
        async (database) => {
          process.env.DATABASE_URL = database.url;
          const jiti = createJiti(fileURLToPath(import.meta.url), {
            interopDefault: false,
            alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
          });
          const { POST: accept } = await jiti.import(
            "../app/api/movement/coordinator/[runId]/accept/route.ts",
          );
          const { POST: apply } = await jiti.import(
            "../app/api/movement/coordinator/[runId]/apply/route.ts",
          );
          const { GET: read } = await jiti.import(
            "../app/api/movement/coordinator/[runId]/route.ts",
          );
          const validAcceptanceBody = {
            requestId: "30000000-0000-4000-8000-000000000051",
            expectedVersion: 2,
            proposalVersion: 1,
            immutableArtifactChecksum: "a".repeat(64),
            selectionFingerprint: "b".repeat(64),
            selectedItemIds: ["10000000-0000-4000-8000-00000000000a"],
          };

          const [beforeEvents] = await database.sql`
          SELECT count(*)::int AS count FROM run_events
        `;
          const unavailable = await accept(
            request(
              `/api/movement/coordinator/${fixtureIds.run}/accept`,
              validAcceptanceBody,
            ),
            params(),
          );
          assert.equal(unavailable.status, 503);
          assert.deepEqual(await unavailable.json(), {
            error: "Workspace unavailable. Try again in a moment.",
          });
          const [afterEvents] = await database.sql`
          SELECT count(*)::int AS count FROM run_events
        `;
          assert.equal(afterEvents.count, beforeEvents.count);

          await applyHeldSql(
            database.sql,
            "../held-migrations/0033_m17_coordinator_schema.sql",
          );
          await applyHeldSql(
            database.sql,
            "../held-migrations/0034_m17_coordinator_apply_receipts.sql",
          );
          await seedCoordinatorSources(database.sql);
          const { admitCoordinatorInTransaction } = await jiti.import(
            "../lib/db/coordinator-admission.ts",
          );
          const admitted = await database.sql.begin(
            "isolation level repeatable read",
            (tx) => admitCoordinatorInTransaction(tx, admissionInput()),
          );
          const scope = admitted.recipe.request.scope;
          const selectedItemIds = [
            "10000000-0000-4000-8000-00000000000a",
            "10000000-0000-4000-8000-00000000000b",
          ];
          const acceptanceBody = {
            requestId: "30000000-0000-4000-8000-000000000051",
            expectedVersion: admitted.recipe.run.version,
            proposalVersion: scope.proposalVersion,
            immutableArtifactChecksum: scope.immutableArtifactChecksum,
            selectionFingerprint: scope.selectionFingerprint,
            selectedItemIds,
          };

          const reviewResponse = await read(
            new Request(
              `http://momentum.test/api/movement/coordinator/${fixtureIds.run}`,
            ),
            params(),
          );
          assert.equal(reviewResponse.status, 200);
          const review = await reviewResponse.json();
          assert.equal(review.run.id, fixtureIds.run);
          assert.equal(review.selection.proposalVersion, 1);
          assert.equal(review.events, undefined);
          assert.doesNotMatch(
            JSON.stringify(review),
            /Source text for the fixture\./,
          );

          const beforeAccept = await apply(
            request(`/api/movement/coordinator/${fixtureIds.run}/apply`, {
              requestId: "30000000-0000-4000-8000-000000000061",
            }),
            params(),
          );
          assert.equal(beforeAccept.status, 409);
          assert.match((await beforeAccept.json()).error, /accepted/i);

          const staleAcceptance = await accept(
            request(`/api/movement/coordinator/${fixtureIds.run}/accept`, {
              ...acceptanceBody,
              requestId: "30000000-0000-4000-8000-000000000052",
              expectedVersion: 1,
            }),
            params(),
          );
          assert.equal(staleAcceptance.status, 409);

          const accepted = await accept(
            request(
              `/api/movement/coordinator/${fixtureIds.run}/accept`,
              acceptanceBody,
            ),
            params(),
          );
          assert.equal(accepted.status, 201);
          const acceptedBody = await accepted.json();
          assert.equal(acceptedBody.created, true);

          const acceptedReplay = await accept(
            request(
              `/api/movement/coordinator/${fixtureIds.run}/accept`,
              acceptanceBody,
            ),
            params(),
          );
          assert.equal(acceptedReplay.status, 200);
          assert.deepEqual(await acceptedReplay.json(), acceptedBody);

          const applyBody = {
            requestId: "30000000-0000-4000-8000-000000000061",
          };
          const applied = await apply(
            request(
              `/api/movement/coordinator/${fixtureIds.run}/apply`,
              applyBody,
            ),
            params(),
          );
          assert.equal(applied.status, 201);
          const appliedBody = await applied.json();
          assert.equal(appliedBody.created, true);

          const appliedReplay = await apply(
            request(
              `/api/movement/coordinator/${fixtureIds.run}/apply`,
              applyBody,
            ),
            params(),
          );
          assert.equal(appliedReplay.status, 200);
          assert.deepEqual(await appliedReplay.json(), appliedBody);

          const [counts] = await database.sql`
          SELECT
            (SELECT count(*)::int FROM run_events WHERE run_id=${fixtureIds.run}) AS event_count,
            (SELECT count(*)::int FROM coordinator_apply_results WHERE run_id=${fixtureIds.run}) AS result_count
        `;
          assert.equal(counts.event_count, 3);
          assert.equal(counts.result_count, 1);
        },
        { migrate: true },
      );
    } finally {
      if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousDatabaseUrl;
      if (previousEnabled === undefined)
        delete process.env.MOMENTUM_ENABLE_COORDINATOR_HTTP;
      else process.env.MOMENTUM_ENABLE_COORDINATOR_HTTP = previousEnabled;
      if (previousMarker === undefined)
        delete process.env.MOMENTUM_COORDINATOR_SCHEMA_MARKER;
      else process.env.MOMENTUM_COORDINATOR_SCHEMA_MARKER = previousMarker;
    }
  },
);
