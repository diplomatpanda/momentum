import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const prompts = await jiti.import("../lib/prompt-template.ts");

test("catalog defaults use one required context slot and allow only workflow variables", () => {
  for (const key of prompts.WORKFLOW_PROMPT_KEYS) {
    const body = prompts.DEFAULT_WORKFLOW_PROMPTS[key];
    assert.equal(prompts.workflowPromptError(key, body), null, key);
    assert.equal((body.match(/{{\s*context\s*}}/g) ?? []).length, 1, key);
  }
  assert.match(
    prompts.workflowPromptError("movement-guide", "{{context}} {{unknown}}"),
    /Unknown variable/,
  );
  assert.match(
    prompts.workflowPromptError("library-enrichment", "No context"),
    /exactly once/,
  );
});

test("run kinds select the intended catalog workflow", () => {
  assert.equal(
    prompts.workflowPromptKeyForRun({ kind: "quest" }),
    "quest-assignment",
  );
  assert.equal(
    prompts.workflowPromptKeyForRun({
      kind: "assistant_guide_live",
      review: true,
    }),
    "review-answer",
  );
  assert.equal(
    prompts.workflowPromptKeyForRun({
      kind: "assistant_guide_live",
      followUp: true,
    }),
    "review-follow-up",
  );
  assert.equal(
    prompts.workflowPromptKeyForRun({ kind: "assistant_briefing" }),
    "movement-briefing",
  );
  assert.equal(
    prompts.workflowPromptKeyForRun({ kind: "assistant_coordinator" }),
    "movement-coordinator",
  );
  assert.equal(
    prompts.workflowPromptKeyForRun({ kind: "library_enrichment" }),
    "library-enrichment",
  );
  assert.equal(
    prompts.workflowPromptKeyForProductWorkflow("weekly-closeout"),
    "weekly-closeout",
  );
  assert.equal(
    prompts.workflowPromptKeyForProductWorkflow("handoff"),
    "project-handoff",
  );
  assert.equal(
    prompts.workflowPromptKeyForProductWorkflow("source-impact"),
    "source-impact",
  );
  assert.equal(
    prompts.workflowPromptKeyForProductWorkflow("work-session"),
    "work-session",
  );
  assert.equal(
    prompts.workflowPromptKeyForProductWorkflow("task-preview"),
    "task-preview",
  );
});
