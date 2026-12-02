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
  /** Exact reviewed executable Crew assets verified on this runner. */
  crewRuntimeKeys?: string[];
  /** The sole hosted OpenCode task agent verified by the runner. */
  generalist?: GeneralistDescriptor;
};

export type HarnessOption = HarnessDescriptor & HarnessConnection;

export type GeneralistDescriptor = {
  id: string;
  model: string;
  version: string;
  fingerprint: string;
};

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
export const DEFAULT_COMPANION_HARNESS_ID = OPENCODE_GO_HARNESS.id;

export const CODEX_HARNESS: HarnessDescriptor = {
  ...OPENCODE_HARNESS,
  id: "codex",
  name: "Codex",
  capabilities: ["read_library", "write_draft"],
};

export const CURSOR_HARNESS: HarnessDescriptor = {
  ...OPENCODE_HARNESS,
  id: "cursor",
  name: "Cursor",
  capabilities: ["read_library", "write_draft"],
};

/**
 * The built-in descriptor registry is intentionally separate from worker
 * availability. A descriptor describes a persisted run; availability is a
 * runtime capability reported by the worker heartbeat.
 */
export const BUILT_IN_HARNESSES = [
  MOCK_HARNESS,
  OPENCODE_HARNESS,
  OPENCODE_GO_HARNESS,
  CODEX_HARNESS,
  CURSOR_HARNESS,
] as const satisfies readonly HarnessDescriptor[];

export function getHarnessName(id: string) {
  return (
    BUILT_IN_HARNESSES.find((descriptor) => descriptor.id === id)?.name ?? id
  );
}

export const CODEX_WORKSTATION_MODEL = "gpt-6-luna";
export const CURSOR_WORKSTATION_MODEL = "grok-4.7";

export function isHarnessId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(value);
}

export function isCompanionHarnessId(value: unknown): value is string {
  return BUILT_IN_HARNESSES.some(({ id }) => id === value);
}

export type CompanionInstructions = {
  name: string;
  role: string;
  instructions: string;
  specialties: string[];
};
