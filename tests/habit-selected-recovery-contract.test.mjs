import assert from "node:assert/strict";
import test from "node:test";
import { normalizeRecoverySelection } from "../scripts/m20-selection-contract.mjs";
import { recoveryProfileContract } from "../scripts/m20-selection.mjs";

const habitId = "00000000-0000-4000-8000-000000000001";

test("habit recovery is opt-in and keeps the existing profile for old bundles", async () => {
  const existing = await recoveryProfileContract();
  const habits = await recoveryProfileContract({ includeHabits: true });

  assert.equal(existing.registry.has("habits"), false);
  assert.equal(existing.registry.has("habit_check_ins"), false);
  assert.equal(habits.registry.has("habits"), true);
  assert.equal(habits.registry.has("habit_check_ins"), true);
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
