import { test, expect } from "@playwright/test";
import {
  allowsSimulationCapability,
  allowsHarnessCapability,
  isCapabilityId,
  simulationCapabilities,
} from "../lib/agent-policy";

test.describe("M3 capability policy", () => {
  test("rejects unknown capabilities and ungranted or out-of-scope values", () => {
    expect(isCapabilityId("read_library")).toBe(true);
    expect(isCapabilityId("admin")).toBe(false);
    expect(
      allowsSimulationCapability("read_library", [], ["read_library"]),
    ).toBe(false);
    expect(
      allowsSimulationCapability("read_library", ["read_library"], []),
    ).toBe(false);
    expect(
      allowsSimulationCapability("made_up", ["made_up"], ["made_up"]),
    ).toBe(false);
  });

  test("allows only the two M3 simulation capabilities", () => {
    const granted = [
      "web_research",
      "read_library",
      "write_draft",
      "code_workspace",
      "browser",
      "external_action",
    ];
    const scoped = ["read_library", "write_draft"];
    expect(simulationCapabilities(granted, scoped)).toEqual([
      "read_library",
      "write_draft",
    ]);
    expect(allowsSimulationCapability("external_action", granted, scoped)).toBe(
      false,
    );
  });

  test("requires Field Glass grant, scope, and OpenCode web research support", () => {
    expect(
      allowsHarnessCapability(
        "web_research",
        ["web_research"],
        ["web_research"],
        ["web_research"],
      ),
    ).toBe(true);
    expect(
      allowsHarnessCapability(
        "web_research",
        [],
        ["web_research"],
        ["web_research"],
      ),
    ).toBe(false);
    expect(
      allowsHarnessCapability(
        "web_research",
        ["web_research"],
        ["web_research"],
        [],
      ),
    ).toBe(false);
  });
});
