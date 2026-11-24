import test from "node:test";
import assert from "node:assert/strict";
import {
  allowsHarnessCapability,
  allowsSimulationCapability,
  isCapabilityId,
} from "../lib/agent-policy.ts";

test("read_people is a known Guide-only capability, not a default simulation grant", () => {
  assert.equal(isCapabilityId("read_people"), true);
  assert.equal(
    allowsSimulationCapability("read_people", ["read_people"], ["read_people"]),
    false,
  );
  assert.equal(
    allowsHarnessCapability(
      "read_people",
      ["read_people"],
      ["read_people"],
      ["read_people"],
    ),
    true,
  );
  assert.equal(
    allowsHarnessCapability(
      "read_people",
      ["read_people"],
      ["read_library"],
      ["read_people"],
    ),
    false,
  );
});
