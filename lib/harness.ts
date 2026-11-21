import type { CapabilityId } from "./agent-policy";

export type HarnessFeatures = {
  continuation: boolean;
  toolApprovals: boolean;
  simulatedApproval: boolean;
};

export type HarnessDescriptor = {
  id: string;
  name: string;
  simulated: boolean;
  capabilities: readonly CapabilityId[];
  features: HarnessFeatures;
};

export type HarnessConnection = {
  available: boolean;
  reason?: string;
  model?: string;
  version?: string;
};

export type HarnessOption = HarnessDescriptor & HarnessConnection;

export const MOCK_HARNESS: HarnessDescriptor = {
  id: "mock",
  name: "Local simulation",
  simulated: true,
  capabilities: ["read_library", "write_draft"],
  features: {
    continuation: false,
    toolApprovals: false,
    simulatedApproval: true,
  },
};

export const OPENCODE_HARNESS: HarnessDescriptor = {
  id: "opencode",
  name: "OpenCode",
  simulated: false,
  capabilities: ["read_library", "write_draft"],
  features: {
    continuation: false,
    toolApprovals: false,
    simulatedApproval: false,
  },
};

export const OPENCODE_GO_HARNESS: HarnessDescriptor = {
  ...OPENCODE_HARNESS,
  id: "opencode-go",
  name: "OpenCode Go",
};

export const OPENCODE_GO_MODEL = "opencode-go/deepseek-v4.1-flash";

export function isHarnessId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(value);
}

export type CompanionInstructions = {
  name: string;
  role: string;
  instructions: string;
  specialties: string[];
};
