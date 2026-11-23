import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";

const canUseDatabase = Boolean(process.env.TEST_DATABASE_URL);
let database;
let updateMilestone;
let commandSimulation;
let previousDatabaseUrl;

test.before(async () => {
  if (!canUseDatabase) return;
  const { createDisposableDatabase } =
    await import("./disposable-database.mjs");
  database = await createDisposableDatabase("momentum_m19_trail_accept");
  previousDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = database.url;
  const { createJiti } = await import("jiti");
  const jiti = createJiti(fileURLToPath(import.meta.url), {
    interopDefault: false,
    alias: {
      "server-only": "next/dist/compiled/server-only/empty.js",
    },
  });
  ({ updateMilestone } = await jiti.import("../lib/db/workspace.ts"));
  ({ commandSimulation } = await jiti.import("../lib/db/runs.ts"));
});

test.after(async () => {
  if (!canUseDatabase) return;
  if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousDatabaseUrl;
  await database.close();
});

async function createFixture({ checkpoint = false } = {}) {
  const sql = database.sql;
  const now = new Date("2026-11-23T12:00:00Z");
  const projectId = randomUUID();
  const milestoneId = randomUUID();
  const questId = randomUUID();
  const runId = randomUUID();
  const [agent] = await sql`SELECT id FROM agents WHERE template_id='scout'`;
  assert.ok(agent, "seeded Scout must exist in the disposable schema");
  await sql`
    INSERT INTO projects
      (id, owner_key, request_id, name, last_decision, next_action,
       checkpoint_at, created_at, updated_at)
    VALUES
      (${projectId}, 'local', ${randomUUID()}, 'M19 acceptance project',
       ${checkpoint ? "é".repeat(40000) : ""},
       ${checkpoint ? "Confirm the atomic rollback" : ""},
       ${checkpoint ? now : null}, ${now}, ${now})
  `;
  await sql`
    INSERT INTO project_milestones
      (id, owner_key, request_id, project_id, title, position, version)
    VALUES
      (${milestoneId}, 'local', ${randomUUID()}, ${projectId},
       'M19 acceptance milestone', 0, 1)
  `;
  await sql`
    INSERT INTO quests
      (id, owner_key, request_id, project_id, title, status,
       milestone_id, created_at, updated_at)
    VALUES
      (${questId}, 'local', ${randomUUID()}, ${projectId}, 'M19 done quest',
       'done', ${milestoneId}, ${now}, ${now})
  `;
  if (!checkpoint)
    await sql`
      INSERT INTO agent_runs
        (id, owner_key, quest_id, agent_id, request_id, scenario, status,
         scope, run_kind)
      VALUES
        (${runId}, 'local', ${questId}, ${agent.id}, ${randomUUID()},
         'draft', 'failed', ${sql.json({})}, 'quest')
    `;
  return { projectId, milestoneId, questId, runId: checkpoint ? null : runId };
}

async function removeFixture(fixture) {
  await database.sql.begin(async (tx) => {
    if (fixture.runId)
      await tx`DELETE FROM agent_runs WHERE id=${fixture.runId}`;
    await tx`DELETE FROM quests WHERE id=${fixture.questId}`;
    await tx`DELETE FROM projects WHERE id=${fixture.projectId}`;
  });
}

test(
  "completion waits for a run decision transaction and snapshots its committed event",
  { skip: !canUseDatabase, timeout: 30_000 },
  async () => {
    const fixture = await createFixture();
    const sql = database.sql;
    const { default: postgres } = await import("postgres");
    const blockerSql = postgres(database.url, { max: 1, prepare: false });
    let release;
    let locked;
    const lockHeld = new Promise((resolve) => {
      locked = resolve;
    });
    const releaseLock = new Promise((resolve) => {
      release = resolve;
    });
    const decisionEventId = randomUUID();
    const blocker = blockerSql.begin(async (tx) => {
      await tx`SELECT id FROM agent_runs WHERE id=${fixture.runId} FOR UPDATE`;
      locked();
      await tx`
        INSERT INTO run_events
          (id, run_id, sequence, type, payload, request_id, created_at)
        VALUES
          (${decisionEventId}, ${fixture.runId}, 1, 'changes_requested',
           ${tx.json({ note: "concurrent synthetic decision" })},
           ${randomUUID()}, now())
      `;
      await releaseLock;
    });
    let completionSettled = false;
    try {
      await lockHeld;
      const completion = updateMilestone(
        fixture.projectId,
        fixture.milestoneId,
        {
          version: 1,
          completed: true,
        },
      );
      completion.then(
        () => {
          completionSettled = true;
        },
        () => {
          completionSettled = true;
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(
        completionSettled,
        false,
        "completion must wait on the run lock",
      );
      release();
      const result = await completion;
      assert.equal(result.conflict, false);
      await blocker;
      const [event] = await sql`
        SELECT payload
        FROM project_events
        WHERE project_id=${fixture.projectId}
          AND event_type='milestone_updated'
          AND payload->'completed'->>'to'='true'
      `;
      assert.ok(event);
      assert.equal(
        event.payload.completionTrail.quests[0].decisions[0].eventId,
        decisionEventId,
      );
    } finally {
      release?.();
      await blocker.catch(() => undefined);
      await blockerSql.end({ timeout: 5 });
      await removeFixture(fixture);
    }
  },
);

test(
  "completion byte overflow rolls back milestone state and event history",
  { skip: !canUseDatabase, timeout: 30_000 },
  async () => {
    const fixture = await createFixture({ checkpoint: true });
    try {
      await assert.rejects(
        updateMilestone(fixture.projectId, fixture.milestoneId, {
          version: 1,
          completed: true,
        }),
        /UTF-8 bytes|64 KiB|limit was exceeded/,
      );
      const [milestone] = await database.sql`
        SELECT completed_at, version
        FROM project_milestones
        WHERE id=${fixture.milestoneId}
      `;
      assert.equal(milestone.completed_at, null);
      assert.equal(Number(milestone.version), 1);
      const events = await database.sql`
        SELECT id
        FROM project_events
        WHERE project_id=${fixture.projectId}
      `;
      assert.equal(events.length, 0);
    } finally {
      await removeFixture(fixture);
    }
  },
);

async function waitForBlockedQuery(pattern) {
  const deadline = Date.now() + 7000;
  while (Date.now() < deadline) {
    const [{ waiting }] = await database.sql`
      SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity
        WHERE datname=current_database() AND pid<>pg_backend_pid()
          AND wait_event_type='Lock' AND query LIKE ${pattern}
      ) AS waiting
    `;
    if (waiting) return;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.fail(`Expected a lock wait matching ${pattern}`);
}

test(
  "the real accept command racing milestone completion returns a stable retry",
  { skip: !canUseDatabase, timeout: 35_000 },
  async () => {
    const fixture = await createFixture();
    const sql = database.sql;
    const artifactBody = "Synthetic reviewed result";
    const checksum = createHash("sha256").update(artifactBody).digest("hex");
    await sql`UPDATE quests SET status='review' WHERE id=${fixture.questId}`;
    await sql`
      UPDATE agent_runs SET status='completed', review_state='pending',
        adapter_id='opencode', model='synthetic/model', finished_at=now()
      WHERE id=${fixture.runId}
    `;
    await sql`
      INSERT INTO run_artifacts (id,run_id,body,checksum)
      VALUES (${randomUUID()},${fixture.runId},${artifactBody},${checksum})
    `;
    const { default: postgres } = await import("postgres");
    const blockerSql = postgres(database.url, { max: 1, prepare: false });
    let notifyLock;
    let releaseLock;
    const lockHeld = new Promise((resolve) => (notifyLock = resolve));
    const release = new Promise((resolve) => (releaseLock = resolve));
    const blocker = blockerSql.begin(async (tx) => {
      await tx`SELECT id FROM agent_runs WHERE id=${fixture.runId} FOR UPDATE`;
      notifyLock();
      await release;
    });
    const requestId = randomUUID();
    let decision;
    let completion;
    try {
      await Promise.race([lockHeld, blocker]);
      decision = commandSimulation(fixture.runId, {
        action: "accept",
        version: 1,
        requestId,
      });
      decision.catch(() => undefined);
      await waitForBlockedQuery(
        "%SELECT * FROM agent_runs WHERE id=%FOR UPDATE%",
      );
      completion = updateMilestone(fixture.projectId, fixture.milestoneId, {
        completed: true,
        version: 1,
      });
      completion.catch(() => undefined);
      await waitForBlockedQuery("%FROM quests%FOR UPDATE%");
      releaseLock();
      await blocker;
      assert.deepEqual(await decision, { id: fixture.runId });
      assert.equal((await completion).conflict, true);
      const [unchanged] = await sql`
        SELECT completed_at, version FROM project_milestones
        WHERE id=${fixture.milestoneId}
      `;
      assert.equal(unchanged.completed_at, null);
      assert.equal(Number(unchanged.version), 1);

      const retry = await updateMilestone(
        fixture.projectId,
        fixture.milestoneId,
        {
          completed: true,
          version: 1,
        },
      );
      assert.equal(retry.conflict, false);
      const [review] =
        await sql`SELECT id FROM run_events WHERE request_id=${requestId}`;
      const [accept] = await sql`
        SELECT id FROM project_events WHERE project_id=${fixture.projectId}
        AND event_type='run_accepted'
      `;
      const events = await sql`
        SELECT payload FROM project_events WHERE project_id=${fixture.projectId}
        AND event_type='milestone_updated'
      `;
      assert.equal(events.length, 1);
      const captured = events[0].payload.completionTrail.quests[0];
      assert.equal(captured.id, fixture.questId);
      assert.equal(captured.completionEventId, accept.id);
      assert.equal(captured.decisions[0].eventId, review.id);
      assert.equal(captured.decisions[0].requestId, requestId);
      assert.equal(captured.acceptedArtifact.runId, fixture.runId);
      assert.equal(captured.acceptedArtifact.checksum, checksum);
    } finally {
      releaseLock();
      await Promise.allSettled([blocker, decision, completion]);
      await blockerSql.end({ timeout: 5 });
      await removeFixture(fixture);
    }
  },
);
