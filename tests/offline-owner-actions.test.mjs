import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
const { weeklyRefs, updateWeeklyRefs } = await createJiti(
  import.meta.url,
).import("../lib/offline-owner-actions.ts");

test("offline week edits preserve review membership, identity and relative ordering", () => {
  const refs = weeklyRefs({
    items: [
      { reviewItemId: "r" },
      { kind: "task", id: "t" },
      { questGroupId: "q" },
    ],
  });
  assert.deepEqual(
    refs.map((r) => r.kind),
    ["review", "task", "quest"],
  );
  assert.deepEqual(updateWeeklyRefs(refs, refs[2], "earlier"), [
    refs[0],
    refs[2],
    refs[1],
  ]);
  assert.deepEqual(updateWeeklyRefs(refs, refs[1], "toggle"), [
    refs[0],
    refs[2],
  ]);
});
