import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(fileURLToPath(import.meta.url), {
  interopDefault: true,
  moduleCache: false,
});
const { currentOfflineOccurrenceForState } = await jiti.import(
  "../lib/recurring-task-offline.ts",
);

test("offline recurring task occurrence follows the parent due state", () => {
  const occurrence = { id: "occurrence" };
  assert.deepEqual(
    currentOfflineOccurrenceForState("needs_doing", occurrence),
    occurrence,
  );
  assert.equal(
    currentOfflineOccurrenceForState("waiting_to_schedule", occurrence),
    undefined,
  );
  assert.equal(
    currentOfflineOccurrenceForState("archived", occurrence),
    undefined,
  );
});
