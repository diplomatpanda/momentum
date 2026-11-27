import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { simulatedArtifact } from "../worker-dist/worker/simulation.js";
import { buildDraftPrompt } from "../scripts/workstation-executor.mjs";

test("quest revisions carry the prior draft into the deterministic adapter input", () => {
  const priorBody = "# Earlier draft\n\nKeep the original evidence.";
  const checksum = createHash("sha256").update(priorBody).digest("hex");
  const result = simulatedArtifact({
    kind: "quest",
    goal: "Improve the draft",
    questTitle: "A quest",
    questNotes: null,
    items: [],
    capabilityIds: ["write_draft"],
    priorArtifact: {
      runId: "00000000-0000-4000-8000-000000000001",
      checksum,
      body: priorBody,
      end: null,
    },
  });
  assert.match(result.body, /## Previous draft/);
  assert.match(result.body, /Keep the original evidence/);
});

test("workstation executor sends only the approved prior draft text", () => {
  const input = {
    goal: "Revise the closing sentence",
    companion: { instructions: "Produce a short draft" },
    sources: [],
    revisionFeedback: "Keep the original opening",
  };
  const excerpt = "Unique approved sentence from an earlier draft";
  const prompt = buildDraftPrompt({ ...input, priorDraft: { body: excerpt } });
  assert.ok(prompt.includes(excerpt));
  assert.ok(!buildDraftPrompt(input).includes(excerpt));
  assert.throws(() => buildDraftPrompt({ ...input, priorDraft: { body: {} } }));
});

test(
  "dispatch verifies a revision excerpt and rechecks the prior Library scope",
  {
    skip: !process.env.TEST_DATABASE_URL,
  },
  async () => {
    const { withDisposableDatabase } =
      await import("./disposable-database.mjs");
    const { scopedPermissions } =
      await import("../worker-dist/worker/scope.js");
    await withDisposableDatabase("momentum_prior_draft", async ({ sql }) => {
      const [agent] =
        await sql`SELECT id FROM agents WHERE template_id='scout'`;
      const quest = randomUUID();
      const item = randomUUID();
      const previous = randomUUID();
      const runId = randomUUID();
      await sql`UPDATE agents SET enabled=true WHERE id=${agent.id}`;
      await sql`INSERT INTO agent_grants (agent_id,capability_id,enabled)
      VALUES (${agent.id},'read_library',true),(${agent.id},'write_draft',true)
      ON CONFLICT (agent_id,capability_id) DO UPDATE SET enabled=true`;
      await sql`INSERT INTO content_items(id,request_id,kind,title,body,status,created_at,updated_at,captured_at)
      VALUES (${item},${randomUUID()},'Note','Source','Original evidence','active',now(),now(),now())`;
      await sql`INSERT INTO quests(id,request_id,title,status,source_item_id,created_at,updated_at)
      VALUES (${quest},${randomUUID()},'Revision test','in_progress',${item},now(),now())`;
      const original = "Unique approved sentence. Additional unselected text.";
      const body = "Unique approved sentence.";
      const checksum = createHash("sha256").update(original).digest("hex");
      const priorScope = {
        kind: "quest",
        goal: "Draft",
        questTitle: "Revision test",
        questNotes: null,
        items: [
          { id: item, version: 1, title: "Source", body: "Original evidence" },
        ],
        capabilityIds: ["read_library", "write_draft"],
      };
      const priorArtifact = {
        runId: previous,
        body,
        end: body.length,
        checksum,
      };
      const scope = { ...priorScope, priorArtifact };
      await sql`INSERT INTO agent_runs(id,request_id,quest_id,agent_id,scenario,status,review_state,scope)
      VALUES (${previous},${randomUUID()},${quest},${agent.id},'draft','completed','changes_requested',${sql.json(priorScope)})`;
      await sql`INSERT INTO run_artifacts(id,run_id,body,checksum)
      VALUES (${randomUUID()},${previous},${original},${checksum})`;
      await sql`INSERT INTO agent_runs(id,request_id,previous_run_id,quest_id,agent_id,scenario,status,scope)
      VALUES (${runId},${randomUUID()},${previous},${quest},${agent.id},'draft','queued',${sql.json(scope)})`;
      const run = {
        id: runId,
        quest_id: quest,
        agent_id: agent.id,
        run_kind: "quest",
      };
      const authorize = (candidate) =>
        sql.begin((tx) =>
          scopedPermissions(tx, run, candidate, null, [
            "read_library",
            "write_draft",
          ]),
        );
      assert.equal(await authorize(scope), null);
      assert.match(
        await authorize({
          ...scope,
          priorArtifact: { ...priorArtifact, body: "Changed text" },
        }),
        /previous draft/,
      );
      await sql`UPDATE agent_grants SET enabled=false WHERE agent_id=${agent.id} AND capability_id='read_library'`;
      assert.match(await authorize(scope), /capability/);
    });
  },
);
