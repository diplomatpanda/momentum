import assert from "node:assert/strict";
import test from "node:test";
import { normalizeRecoverySelection } from "../scripts/m20-selection-contract.mjs";
import { recoveryProfileContract } from "../scripts/m20-selection.mjs";

const habitId = "00000000-0000-4000-8000-000000000001";
const recurringTaskId = "00000000-0000-4000-8000-000000000002";

test("habit recovery is opt-in and keeps the existing profile for old bundles", async () => {
  const existing = await recoveryProfileContract();
  const habits = await recoveryProfileContract({ includeHabits: true });

  assert.equal(existing.registry.has("habits"), false);
  assert.equal(existing.registry.has("habit_check_ins"), false);
  assert.equal(habits.registry.has("habits"), true);
  assert.equal(habits.registry.has("habit_check_ins"), true);
  assert.equal(habits.registry.has("recurring_tasks"), false);
  assert.equal(habits.registry.has("quest_groups"), false);
  assert.notEqual(habits.hash, existing.hash);
  assert.equal(
    habits.registry.get("habits").children[0].table,
    "habit_check_ins",
  );
  assert.deepEqual(
    normalizeRecoverySelection({ version: 1, habitIds: [habitId] }),
    { version: 1, habitIds: [habitId] },
  );
});

test("recurring-task recovery includes quest groups without pulling in habits", async () => {
  const existing = await recoveryProfileContract();
  const habits = await recoveryProfileContract({ includeHabits: true });
  const recurring = await recoveryProfileContract({ includeRecurringTasks: true });

  assert.equal(existing.registry.has("recurring_tasks"), false);
  assert.equal(recurring.registry.has("recurring_tasks"), true);
  assert.equal(recurring.registry.has("recurring_task_occurrences"), true);
  assert.equal(recurring.registry.has("quest_groups"), true);
  assert.equal(recurring.registry.has("habits"), false);
  assert.equal(habits.registry.has("recurring_tasks"), false);
  assert.deepEqual(
    normalizeRecoverySelection({ version: 1, recurringTaskIds: [recurringTaskId] }),
    { version: 1, recurringTaskIds: [recurringTaskId] },
  );
});
