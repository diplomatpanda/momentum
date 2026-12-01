import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";
import { withDisposableDatabase } from "./disposable-database.mjs";

const canUseDatabase = Boolean(process.env.TEST_DATABASE_URL);
const imports = () =>
  createJiti(fileURLToPath(import.meta.url), {
    moduleCache: false,
    alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
  });

test(
  "prompt history links runs by effective source and companion",
  { skip: !canUseDatabase, timeout: 90_000 },
  () =>
    withDisposableDatabase("workflow_prompt_history", async ({ sql, url }) => {
      const previous = process.env.DATABASE_URL;
      process.env.DATABASE_URL = url;
      try {
        const {
          getWorkflowPrompt,
          listWorkflowPromptHistory,
          updateWorkflowPrompt,
        } = await imports().import("../lib/db/prompts.ts");
        const owner = await sql`
          SELECT id FROM agents WHERE template_id='scout'
        `;
        const companion = await sql`
          SELECT id FROM agents WHERE template_id='patch'
        `;
        assert.equal(owner.length, 1);
        assert.equal(companion.length, 1);
        const ownerId = String(owner[0].id);
        const companionId = String(companion[0].id);

        // Create a companion version 2 before advancing the owner to version 2.
        // This deliberately gives both effective snapshots the same key/version.
        const ownerPrompt = await getWorkflowPrompt("movement-guide");
        const companionPrompt = await updateWorkflowPrompt({
          key: "movement-guide",
          companionId,
          version: ownerPrompt.version,
          body: "Companion A {{question}}\n\n{{context}}",
        });
        const advancedOwner = await updateWorkflowPrompt({
          key: "movement-guide",
          version: ownerPrompt.version,
          body: "Owner default {{question}}\n\n{{context}}",
        });
        assert.equal(companionPrompt.version, advancedOwner.version);

        const questOwner = randomUUID();
        const questCompanion = randomUUID();
        await sql`
          INSERT INTO quests(id,request_id,title,status,created_at,updated_at)
          VALUES
            (${questOwner},${randomUUID()},'History owner fixture','ready',now(),now()),
            (${questCompanion},${randomUUID()},'History companion fixture','ready',now(),now())
        `;
        const ownerRun = randomUUID();
        const companionRun = randomUUID();
        await sql`
          INSERT INTO agent_runs
            (id,quest_id,agent_id,request_id,scenario,status,scope)
          VALUES
            (${ownerRun},${questOwner},${ownerId},${randomUUID()},'draft','queued',${sql.json(
              {
                workflowPrompt: {
                  key: "movement-guide",
                  version: advancedOwner.version,
                  source: "owner",
                  companionId: null,
                },
              },
            )}),
            (${companionRun},${questCompanion},${companionId},${randomUUID()},'draft','queued',${sql.json(
              {
                workflowPrompt: {
                  key: "movement-guide",
                  version: companionPrompt.version,
                  source: "companion",
                  companionId,
                },
              },
            )})
        `;

        const ownerHistory = await listWorkflowPromptHistory("movement-guide");
        const ownerV2 = ownerHistory.find(
          ({ version }) => version === advancedOwner.version,
        );
        assert.deepEqual(ownerV2?.runIds, [ownerRun]);

        const companionHistory = await listWorkflowPromptHistory(
          "movement-guide",
          companionId,
        );
        const companionV2 = companionHistory.find(
          ({ version }) => version === companionPrompt.version,
        );
        assert.deepEqual(companionV2?.runIds, [companionRun]);
      } finally {
        if (previous === undefined) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = previous;
      }
    }),
);
