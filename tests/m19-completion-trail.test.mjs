import assert from "node:assert/strict";
import test from "node:test";

const {
  COMPLETION_TRAIL_MAX_BYTES,
  selectCompletionDecisions,
  selectCompletionQuests,
  encodeCompletionTrail,
  isCompletionTransition,
} = await import("../lib/completion-trail.ts");

test("retains done quests by ascending UUID and records exact omissions", () => {
  const candidates = [
    { id: "b", version: 2, status: "done", projectId: "p", milestoneId: "m" },
    { id: "a", version: 4, status: "ready", projectId: "p", milestoneId: "m" },
    { id: "c", version: 1, status: "done", projectId: "p", milestoneId: "m" },
  ];
  const selected = selectCompletionQuests(candidates);
  assert.deepEqual(
    selected.retained.map(({ id }) => id),
    ["b", "c"],
  );
  assert.equal(selected.omittedCount, 0);
});

test("caps retained quests and decisions deterministically", () => {
  const candidates = Array.from({ length: 26 }, (_, index) => ({
    id: `quest-${String(index).padStart(2, "0")}`,
    version: 1,
    status: "done",
    projectId: "project",
    milestoneId: "milestone",
  }));
  const selected = selectCompletionQuests(candidates);
  assert.equal(selected.retained.length, 24);
  assert.equal(selected.omittedCount, 2);

  const decisions = Array.from({ length: 10 }, (_, sequence) => ({
    eventId: `event-${sequence}`,
    runId: "run",
    type: "accepted",
    at: "2026-01-01T00:00:00.000Z",
    sequence,
  }));
  const ordered = selectCompletionDecisions(decisions);
  assert.deepEqual(
    ordered.retained.map(({ eventId }) => eventId),
    Array.from({ length: 8 }, (_, index) => `event-${index}`),
  );
  assert.equal(ordered.omittedCount, 2);
});

test("enforces the UTF-8 encoded payload cap and preserves transition semantics", () => {
  const payload = { text: "é".repeat(COMPLETION_TRAIL_MAX_BYTES) };
  assert.throws(() => encodeCompletionTrail(payload), /UTF-8 bytes/);
  assert.equal(
    isCompletionTransition({ completed: { from: false, to: true } }),
    true,
  );
  assert.equal(
    isCompletionTransition({ completed: { from: true, to: false } }),
    false,
  );
});
