/**
 * The closed capability catalog shared by the web app and the simulated
 * worker. Keep this module free of server, database, and React imports so it
 * can be copied into a worker bundle without pulling in Next.js.
 */

export const CAPABILITY_IDS = [
  "web_research",
  "read_library",
  "read_people",
  "write_draft",
  "code_workspace",
  "browser",
  "external_action",
] as const;

export type CapabilityId = (typeof CAPABILITY_IDS)[number];

export type CapabilityDefinition = {
  id: CapabilityId;
  gear: string;
  label: string;
  description: string;
  simulationAvailable: boolean;
  approvalRequired: boolean;
};

export const CAPABILITIES: readonly CapabilityDefinition[] = [
  {
    id: "web_research",
    gear: "Field Glass",
    label: "Web research",
    description: "Find and compare sources on the web.",
    simulationAvailable: false,
    approvalRequired: false,
  },
  {
    id: "read_library",
    gear: "Archive Key",
    label: "Read Library",
    description: "Read the Library and project references selected for a task.",
    simulationAvailable: true,
    approvalRequired: false,
  },
  {
    id: "read_people",
    gear: "People Ledger",
    label: "Read selected People context",
    description:
      "Read one explicitly selected person and individually approved interaction summaries in Movement Guide.",
    simulationAvailable: true,
    approvalRequired: false,
  },
  {
    id: "write_draft",
    gear: "Ink & Quill",
    label: "Write a draft",
    description: "Write a draft artifact for owner review.",
    simulationAvailable: true,
    approvalRequired: false,
  },
  {
    id: "code_workspace",
    gear: "Tinker Kit",
    label: "Code workspace",
    description: "Work in an isolated repository workspace.",
    simulationAvailable: false,
    approvalRequired: false,
  },
  {
    id: "browser",
    gear: "Travel Map",
    label: "Browser navigation",
    description: "Navigate a browser in a future connected run.",
    simulationAvailable: false,
    approvalRequired: false,
  },
  {
    id: "external_action",
    gear: "Royal Seal",
    label: "External action",
    description: "Propose an external write or other consequential action.",
    simulationAvailable: false,
    approvalRequired: true,
  },
] as const;

const capabilitySet = new Set<string>(CAPABILITY_IDS);

export function isCapabilityId(value: unknown): value is CapabilityId {
  return typeof value === "string" && capabilitySet.has(value);
}

export function capabilityDefinition(
  value: unknown,
): CapabilityDefinition | undefined {
  return isCapabilityId(value)
    ? CAPABILITIES.find((capability) => capability.id === value)
    : undefined;
}

/**
 * Return true only when the requested capability is known, explicitly granted,
 * in the task scope, and supported by the M3 simulation. All inputs are
 * intentionally string arrays so unknown values fail closed.
 */
export function allowsSimulationCapability(
  capability: unknown,
  granted: readonly string[],
  scoped: readonly string[],
): boolean {
  return allowsHarnessCapability(capability, granted, scoped, [
    "read_library",
    "write_draft",
  ]);
}

export function allowsHarnessCapability(
  capability: unknown,
  granted: readonly string[],
  scoped: readonly string[],
  supported: readonly string[],
): boolean {
  if (!isCapabilityId(capability)) return false;
  return (
    (capability === "web_research" ||
      capability === "read_library" ||
      capability === "read_people" ||
      capability === "write_draft") &&
    granted.includes(capability) &&
    scoped.includes(capability) &&
    supported.includes(capability)
  );
}

export function simulationCapabilities(
  granted: readonly string[],
  scoped: readonly string[],
): CapabilityId[] {
  return CAPABILITY_IDS.filter((capability) =>
    allowsSimulationCapability(capability, granted, scoped),
  );
}

export function capabilityReason(
  capability: CapabilityDefinition,
  requested: boolean,
  scoped: boolean,
): string {
  if (capability.approvalRequired) {
    return "Requires approval for every proposed external action.";
  }
  if (!capability.simulationAvailable) {
    return "Unavailable in the M3 simulation; no connector is connected.";
  }
  if (!scoped) return "Not in the selected task scope.";
  if (!requested) return "Not requested for this companion.";
  return "Available for the M3 simulation.";
}
