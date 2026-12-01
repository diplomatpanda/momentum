import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { withDisposableDatabase } from "./disposable-database.mjs";

test(
  "offline changes preserve hierarchy IDs, merge independent edits and replay only once",
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90000 },
  async () => {
    await withDisposableDatabase("offline_mutations", async ({ sql, url }) => {
      const saved = process.env.DATABASE_URL;
      process.env.DATABASE_URL = url;
      try {
        const jiti = createJiti(fileURLToPath(import.meta.url), {
          interopDefault: true,
          alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
        });
        const { POST } = await jiti.import(
          "../app/api/sync/mutations/route.ts",
        );
        const operation = (kind, changes) => ({
          requestId: randomUUID(),
          kind,
          id: randomUUID(),
          action: "create",
          baseVersion: 0,
          changes,
        });
        const [{ epoch }] =
          await sql`SELECT epoch FROM offline_sync_state WHERE id=true`;
        async function send(...operations) {
          const res = await POST(
            new Request("http://localhost/api/sync/mutations", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ epoch, operations }),
            }),
          );
          assert.equal(res.status, 200);
          return (await res.json()).results;
        }
        const area = operation("project_area", {
          name: "Offline area " + randomUUID(),
        });
        const project = operation("project", {
          name: "Offline project " + randomUUID(),
          areaId: area.id,
        });
        const group = operation("quest_group", {
          title: "Offline quest",
          projectId: project.id,
        });
        const task = operation("quest", {
          title: "Offline task",
          projectId: project.id,
          questGroupId: group.id,
          notes: "Local",
        });
        project.dependencies = [area.requestId];
        group.dependencies = [project.requestId];
        task.dependencies = [group.requestId];
        assert.equal((await send(task))[0].status, "retry");
        const created = await send(area, project, group, task);
        for (const [index, result] of created.entries()) {
          assert.equal(
            result.status,
            "applied",
            JSON.stringify({ index, result }),
          );
          assert.equal(
            result.record.id,
            [area, project, group, task][index].id,
          );
        }
        const replay = await send(task);
        assert.equal(replay[0].status, "applied");
        const [row] =
          await sql`SELECT id,project_id,quest_group_id,title FROM quests WHERE id=${task.id}`;
        assert.equal(row.project_id, project.id);
        assert.equal(row.quest_group_id, group.id);
        const original = created[3].record;
        const change = (changes) => ({
          ...task,
          requestId: randomUUID(),
          action: "update",
          base: original.data,
          baseVersion: original.version,
          changes,
          dependencies: [],
        });
        const [rename] = await send(change({ title: "From desktop" }));
        assert.equal(rename.status, "applied", JSON.stringify(rename));
        const [edit] = await send(change({ notes: "From phone" }));
        assert.equal(edit.status, "applied", JSON.stringify(edit));
        assert.equal(edit.record.data.title, "From desktop");
        const [conflict] = await send(change({ title: "A different title" }));
        assert.equal(conflict.status, "conflict");
        assert.equal(conflict.record.data.title, "From desktop");
        const [archive] = await send({ ...change({}), action: "archive" });
        assert.equal(archive.status, "conflict");
        const [reused] = await send({
          ...task,
          changes: { title: "Replacement" },
        });
        assert.equal(reused.status, "blocked");
        const [forbidden] = await send({
          ...task,
          kind: "crew",
          action: "update",
          changes: { enabled: true },
        });
        assert.equal(forbidden.status, "blocked");
        const scratch = operation("library", {
          body: "  Durable capture  ",
          kind: "Scratch",
        });
        const [capture] = await send(scratch);
        assert.equal(capture.status, "applied", JSON.stringify(capture));
        assert.equal(capture.record.data.body, "  Durable capture  ");
        const convert = {
          ...scratch,
          requestId: randomUUID(),
          action: "convert",
          baseVersion: capture.record.version,
          base: capture.record.data,
          changes: { target: "task" },
        };
        assert.equal((await send(convert))[0].status, "applied");
        assert.equal((await send(convert))[0].status, "applied");
        const [{ count }] =
          await sql`SELECT count(*)::int AS count FROM quests WHERE source_item_id=${scratch.id}`;
        assert.equal(count, 1);
        const collection = operation("review_collection", {
          name: "Device collection",
        });
        const [createdCollection] = await send(collection);
        assert.equal(
          createdCollection.status,
          "applied",
          JSON.stringify(createdCollection),
        );
        const [collectionItem] = await send(
          operation("library", { body: "Collectable note" }),
        );
        assert.equal(collectionItem.status, "applied");
        const [added] = await send({
          ...collection,
          requestId: randomUUID(),
          action: "add",
          baseVersion: createdCollection.record.version,
          base: createdCollection.record.data,
          changes: {
            itemId: collectionItem.record.id,
            itemVersion: collectionItem.record.version,
          },
        });
        assert.equal(added.status, "applied", JSON.stringify(added));
        const workflow = operation("product_workflow", {
          workflowKind: "work-session",
          status: "draft",
          payload: { minutes: 25, taskIds: [task.id] },
        });
        const [savedWorkflow] = await send(workflow);
        assert.equal(
          savedWorkflow.status,
          "applied",
          JSON.stringify(savedWorkflow),
        );
        const [revisedWorkflow] = await send({
          ...workflow,
          requestId: randomUUID(),
          action: "update",
          baseVersion: savedWorkflow.record.version,
          base: savedWorkflow.record.data,
          changes: { payload: { minutes: 50, taskIds: [task.id] } },
        });
        assert.equal(
          revisedWorkflow.status,
          "applied",
          JSON.stringify(revisedWorkflow),
        );
        const [agent] =
          await sql`UPDATE agents SET enabled=true,default_harness_id='mock' WHERE template_id='scout' RETURNING id,version`;
        await sql`INSERT INTO worker_heartbeat(id,checked_at,harnesses) VALUES (1,now()+interval '30 seconds','[]'::jsonb) ON CONFLICT(id) DO UPDATE SET checked_at=EXCLUDED.checked_at,harnesses=EXCLUDED.harnesses`;
        const { getWorkflowPrompt } = await jiti.import("../lib/db/prompts.ts");
        const prompt = await getWorkflowPrompt("quest-assignment", agent.id);
        const intent = {
          ...change({}),
          action: "start",
          baseVersion: edit.record.version,
          base: edit.record.data,
          changes: {
            goal: "Draft the offline task",
            selection: "manual",
            executionMode: "simulated",
            harnessId: "mock",
            agentId: agent.id,
            agentVersion: agent.version,
            promptBody: prompt.body,
            promptVersion: prompt.version,
          },
        };
        assert.equal(
          (
            await send({
              ...intent,
              changes: {
                ...intent.changes,
                promptBody: "Changed while disconnected",
              },
            })
          )[0].status,
          "conflict",
        );
        await sql`INSERT INTO agent_grants(agent_id,capability_id,enabled) VALUES (${agent.id},'write_draft',false) ON CONFLICT(agent_id,capability_id) DO UPDATE SET enabled=false`;
        assert.notEqual((await send(intent))[0].status, "applied");
        await sql`UPDATE agent_grants SET enabled=true WHERE agent_id=${agent.id} AND capability_id='write_draft'`;
        const [accepted] = await send({ ...intent, requestId: randomUUID() });
        assert.equal(accepted.status, "applied", JSON.stringify(accepted));
        assert.equal(
          (await send({ ...intent, requestId: accepted.requestId }))[0].runId,
          accepted.runId,
        );
        const [runs] =
          await sql`SELECT count(*)::int AS n FROM agent_runs WHERE quest_id=${task.id}`;
        assert.equal(runs.n, 1);
        const afterRestore = await POST(
          new Request("http://localhost/api/sync/mutations", {
            method: "POST",
            body: JSON.stringify({ epoch: randomUUID(), operations: [area] }),
          }),
        );
        assert.equal(afterRestore.status, 409);
        assert.equal((await afterRestore.json()).bootstrapRequired, true);
        const nextEpoch = randomUUID();
        const generation = randomUUID();
        await sql`UPDATE offline_sync_state SET epoch=${nextEpoch}, restore_generation=${generation} WHERE id=true`;
        const queued = operation("project", { name: "Queued before restore" });
        async function sendAfterRestore(operation) {
          return POST(
            new Request("http://localhost/api/sync/mutations", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                epoch: nextEpoch,
                operations: [operation],
              }),
            }),
          );
        }
        const stale = await sendAfterRestore(queued);
        assert.equal(stale.status, 409);
        assert.equal((await stale.json()).restoreRequired, true);
        assert.equal(
          (await sql`SELECT 1 FROM projects WHERE id=${queued.id}`).length,
          0,
        );
        const reviewed = await sendAfterRestore({
          ...queued,
          restoreGeneration: generation,
        });
        assert.equal(reviewed.status, 200);
        assert.equal((await reviewed.json()).results[0].status, "applied");
        const recorded = await sendAfterRestore({
          ...project,
          restoreGeneration: generation,
        });
        assert.equal((await recorded.json()).results[0].status, "applied");
        const unauthorized = await POST(
          new Request("http://localhost/api/sync/mutations", {
            method: "POST",
            headers: { origin: "https://invalid.example" },
            body: "{}",
          }),
        );
        assert.equal(unauthorized.status, 403);
      } finally {
        if (saved === undefined) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = saved;
      }
    });
  },
);
