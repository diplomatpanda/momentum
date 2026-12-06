import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";
import { createDisposableDatabase } from "./disposable-database.mjs";

const weekStart = "2026-11-22";

function ids() {
  return Object.fromEntries(
    [
      "project",
      "standalone",
      "group",
      "memberA",
      "memberB",
      "blocked",
      "prerequisite",
      "offWeek",
      "approvalRun",
      "approvalWithoutRow",
      "returnedRun",
      "acceptedRun",
      "queuedRun",
      "runningRun",
      "failedRun",
      "olderFailedRun",
      "blockedPrerequisiteEdge",
    ].map((key) => [key, randomUUID()]),
  );
}

async function seedRuns(sql, id) {
  const now = "2026-11-27T12:00:00.000Z";
  const agentId = "b2d3b6a5-9e68-4f49-8c1d-5c2f3e0d7a01";
  const insertRun = async (runId, taskId, status, reviewState = null) =>
    sql`
      INSERT INTO agent_runs (id, quest_id, agent_id, request_id, run_kind, scenario, status, review_state, scope, created_at, updated_at)
      VALUES (${runId}, ${taskId}, ${agentId}, ${randomUUID()}, 'quest', 'approval', ${status}, ${reviewState}, ${sql.json({ goal: "Projection test" })}, ${now}, ${now})
    `;
  await insertRun(id.approvalRun, id.standalone, "awaiting_approval");
  await sql`
    INSERT INTO run_approvals (id, run_id, action, target, status, created_at)
    VALUES (${randomUUID()}, ${id.approvalRun}, 'save', 'Standalone weekly task', 'pending', ${now})
  `;
  await insertRun(id.approvalWithoutRow, id.prerequisite, "awaiting_approval");
  await insertRun(id.returnedRun, id.offWeek, "completed", "pending");
  await insertRun(id.acceptedRun, id.memberA, "completed", "accepted");
  await insertRun(id.queuedRun, id.memberA, "queued");
  await insertRun(id.runningRun, id.blocked, "running");
  await insertRun(id.olderFailedRun, id.blocked, "failed");
  await sql`UPDATE agent_runs SET created_at=${new Date("2026-11-26T12:00:00Z")}, updated_at=${new Date("2026-11-26T12:00:00Z")} WHERE id=${id.olderFailedRun}`;
  await insertRun(id.failedRun, id.offWeek, "failed");
  await sql`UPDATE agent_runs SET created_at=${new Date("2026-11-26T12:00:00Z")} WHERE id IN (${id.approvalWithoutRow}, ${id.acceptedRun}, ${id.failedRun})`;
}

test(
  "Hideout projection preserves weekly order, groups and actionable task runs",
  { skip: !process.env.TEST_DATABASE_URL },
  async () => {
    const database = await createDisposableDatabase("momentum_hideout_work");
    process.env.DATABASE_URL = database.url;
    try {
      const id = ids();
      // Select a group member separately to check that it only appears in the group.
      await database.sql`
        INSERT INTO projects (id, request_id, name, description, state, created_at, updated_at)
        VALUES (${id.project}, ${randomUUID()}, 'Hideout projection project', '', 'active', now(), now())
      `;
      await database.sql`
        INSERT INTO quest_groups (id, request_id, project_id, title, notes, created_at, updated_at)
        VALUES (${id.group}, ${randomUUID()}, ${id.project}, 'Grouped weekly quest', 'Group notes', now(), now())
      `;
      for (const [key, title, status, groupId] of [
        ["standalone", "Standalone weekly task", "ready", null],
        ["memberA", "Grouped task A", "ready", id.group],
        ["memberB", "Grouped task B", "done", id.group],
        ["blocked", "Blocked weekly task", "ready", null],
        ["prerequisite", "Unfinished prerequisite", "ready", null],
        ["offWeek", "Off-week returned task", "ready", null],
      ]) {
        await database.sql`
          INSERT INTO quests (id, request_id, project_id, quest_group_id, title, notes, status, created_at, updated_at)
          VALUES (${id[key]}, ${randomUUID()}, ${id.project}, ${groupId}, ${title}, ${title + " notes"}, ${status}, now(), now())
        `;
      }
      await database.sql`
        INSERT INTO quest_prerequisites (id, request_id, project_id, quest_id, prerequisite_quest_id, created_at)
        VALUES (${randomUUID()}, ${randomUUID()}, ${id.project}, ${id.blocked}, ${id.prerequisite}, now())
      `;
      await database.sql`INSERT INTO weekly_weeks (week_start, version) VALUES (${weekStart}, 7)`;
      await database.sql`
        INSERT INTO weekly_quest_memberships (week_start, quest_id, position)
        VALUES (${weekStart}, ${id.standalone}, 0), (${weekStart}, ${id.blocked}, 2), (${weekStart}, ${id.memberA}, 3)
      `;
      await database.sql`
        INSERT INTO weekly_quest_memberships (week_start, quest_group_id, position)
        VALUES (${weekStart}, ${id.group}, 1)
      `;
      await seedRuns(database.sql, id);

      const jiti = createJiti(fileURLToPath(import.meta.url), {
        interopDefault: false,
        alias: {
          "server-only": "next/dist/compiled/server-only/empty.js",
        },
      });
      const { getHideoutWork } = await jiti.import("../lib/db/hideout-work.ts");
      const work = await getHideoutWork(weekStart);
      assert.equal(work.weekVersion, 7);
      assert.deepEqual(work.taskProgress, { completed: 0, total: 2 });
      assert.deepEqual(
        work.items.map((item) => item.id),
        [id.standalone, id.group, id.blocked],
      );
      const group = work.items.find((item) => item.kind === "quest");
      assert.deepEqual(
        group.tasks.map((item) => item.id),
        [id.memberA, id.memberB],
      );
      assert.equal(group.progress.completed, 1);
      assert.equal(
        work.items.filter((item) => item.id === id.memberA).length,
        0,
      );
      assert.equal(
        work.items.find((item) => item.id === id.blocked).prerequisiteBlocked,
        true,
      );
      assert.deepEqual(
        work.items
          .find((item) => item.id === id.standalone)
          .agents.map((item) => item.runId),
        [id.approvalRun],
      );
      const blockedAgents = work.items.find(
        (item) => item.id === id.blocked,
      ).agents;
      assert.equal(blockedAgents.length, 1);
      assert.equal(blockedAgents[0].status, "running");
      assert.equal(
        group.tasks.find((item) => item.id === id.memberA).agents[0].status,
        "queued",
      );
      assert.deepEqual(
        work.agents.map((item) => item.runId),
        [id.returnedRun],
      );
      assert.equal(
        work.agents.some((item) => item.runId === id.failedRun),
        false,
      );

      await database.sql`UPDATE agent_runs SET status='failed', error_message='Worker interrupted'
        WHERE id=${id.runningRun}`;
      const failed = (await getHideoutWork(weekStart)).items.find(
        (item) => item.id === id.blocked,
      ).agents;
      assert.deepEqual(
        failed.map(({ runId, status, error }) => ({ runId, status, error })),
        [
          {
            runId: id.runningRun,
            status: "failed",
            error: "Worker interrupted",
          },
        ],
      );

      const empty = await getHideoutWork("2026-11-29");
      assert.equal(empty.weekVersion, 0);
      assert.deepEqual(empty.taskProgress, { completed: 0, total: 0 });
      assert.deepEqual(empty.items, []);
    } finally {
      await database.close();
    }
  },
);
