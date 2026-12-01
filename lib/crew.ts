import type { RunStatus } from "./runs";
import type { CrewAssetSnapshot } from "./crew-assignment";

export const AGENT_TEMPLATES = [
  "scout",
  "patch",
  "muse",
  "sage",
  "pip",
] as const;
export type AgentTemplateId = (typeof AGENT_TEMPLATES)[number];

export type AgentProfile = {
  id: string;
  ownerKey: string;
  templateId: AgentTemplateId | string;
  name: string;
  role: string;
  purpose: string;
  instructions: string;
  specialties: string[];
  defaultHarnessId: string;
  defaultHarnessAvailable: boolean;
  defaultHarnessReason: string;
  enabled: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  connectionStatus: "disconnected" | "available";
  connectionReason: string;
  simulationAvailable: boolean;
  simulationReason: string;
  queuedAssignments?: number;
  availabilityCheckedAt?: string | null;
  currentRun?: { id: string; status: RunStatus; title?: string };
  assetRefs?: CrewAssetSnapshot[];
  profileKind?: "built_in" | "custom";
  archived: boolean;
};

export const disconnectedAgentStatus = {
  defaultHarnessAvailable: false,
  defaultHarnessReason: "The worker is unavailable.",
  connectionStatus: "disconnected" as const,
  connectionReason: "No provider is connected.",
  simulationAvailable: false as const,
  simulationReason: "Simulation is unavailable until the worker is connected.",
};
