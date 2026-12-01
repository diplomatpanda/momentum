import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";
import { withDisposableDatabase } from "./disposable-database.mjs";

const enabled = Boolean(process.env.TEST_DATABASE_URL);

async function importRuns(url) {
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = url;
  const jiti = createJiti(fileURLToPath(import.meta.url), {
    interopDefault: true,
    moduleCache: false,
    alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
  });
  try {
    return {
      runs: await jiti.import("../lib/db/runs.ts"),
      restore() {
        if (previous === undefined) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = previous;
      },
    };
  } catch (error) {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
    throw error;
  }
}

test(
  "opted-in reviewed outcomes only break eligible Auto ties",
  { skip: !enabled, timeout: 90_000 },
  async () => {
    await withDisposableDatabase(
      "assignment_outcome_opt_in",
      async ({ sql, url }) => {
        const loaded = await importRuns(url);
        try {
          await sql`UPDATE agents SET enabled=true, default_harness_id='mock'
          WHERE template_id IN ('scout','muse')`;
          await sql`INSERT INTO agent_grants(agent_id, capability_id, enabled)
          SELECT id, 'write_draft', true FROM agents
          WHERE template_id IN ('scout','muse')
          ON CONFLICT (agent_id, capability_id) DO UPDATE SET enabled=true`;
          await sql`INSERT INTO worker_heartbeat(id, checked_at, harnesses)
          VALUES (1, now() + interval '30 seconds', '[]'::jsonb)`;
          const [quest] = await sql`
          INSERT INTO quests(id, request_id, title, notes, status, created_at, updated_at)
          VALUES (${randomUUID()}, ${randomUUID()}, 'Neutral assignment', '', 'ready', now(), now())
          RETURNING id, version`;
          const input = {
            selection: "auto",
            requestId: randomUUID(),
            questVersion: quest.version,
            goal: "Neutral item",
            executionMode: "simulated",
          };
          const baseline = await loaded.runs.prepareRunPreflight(
            quest.id,
            input,
          );
          const baselineId = baseline.assignment.agentId;
          const [other] = await sql`
          SELECT id FROM agents
          WHERE template_id IN ('scout','muse') AND id <> ${baselineId}
          LIMIT 1`;
          assert.ok(other, "fixture must have two eligible companions");

          await sql`
          INSERT INTO agent_runs
            (id, quest_id, agent_id, request_id, run_kind, scenario, status,
             review_state, scope)
          VALUES (${randomUUID()}, ${quest.id}, ${other.id}, ${randomUUID()}, 'quest',
            'draft', 'completed', 'accepted', '{}'::jsonb)`;
          const [workflow] = await sql`
          INSERT INTO product_workflows
            (id, workflow_kind, request_id, status, payload)
          VALUES (${randomUUID()}, 'outcomes', ${randomUUID()}, 'recorded',
            ${sql.json({ useForAuto: true })})
          RETURNING id`;
          assert.ok(workflow.id);

          const optedIn = await loaded.runs.prepareRunPreflight(quest.id, {
            ...input,
            requestId: randomUUID(),
          });
          assert.equal(
            optedIn.assignment.agentId,
            String(other.id),
            "reviewed outcomes may select the tied eligible companion",
          );

          await sql`UPDATE product_workflows SET payload=${sql.json({ useForAuto: false })}, updated_at=now()
          WHERE id=${workflow.id}`;
          const optedOut = await loaded.runs.prepareRunPreflight(quest.id, {
            ...input,
            requestId: randomUUID(),
          });
          assert.equal(
            optedOut.assignment.agentId,
            baselineId,
            "without opt-in the stable contextual tie-break remains unchanged",
          );
        } finally {
          loaded.restore();
        }
      },
    );
  },
);
