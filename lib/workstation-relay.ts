export const WORKSTATION_RELAY_PROTOCOL = "1";
export const WORKSTATION_RELAY_MAX_BODY_BYTES = 80_000;

export type RelayAdapter = {
  id: string;
  model: string;
  version: string;
  available: boolean;
  reasonCode?: "sandbox";
  capabilities: string[];
};

type Lease = {
  requestId: string;
  runId: string;
  executionKey: string;
  leaseToken: string;
};

export type RelayAssignment = Lease & {
  adapterId: string;
  model: string;
  runtimeVersion: string;
  input: Record<string, unknown>;
};

export type RelayEvent = Lease & {
  sequence: number;
  type: "started" | "step" | "finished";
  nativeSessionId?: string;
};

export type RelayTerminalResult = Lease & {
  status: "completed" | "failed" | "cancelled" | "blocked";
  artifactBody?: string;
  nativeSessionId?: string;
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function isRunnerId(value: unknown): value is string {
  return (
    typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(value)
  );
}

function isIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" && /^[a-z0-9][a-z0-9_.\/-]{0,127}$/i.test(value)
  );
}

function isUUID(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

export function validateAdapters(value: unknown): RelayAdapter[] {
  if (!Array.isArray(value) || value.length > 3)
    throw new Error("Invalid adapter list.");
  const ids = new Set<string>();
  return value.map((adapter: unknown) => {
    if (
      !isRecord(adapter) ||
      !isIdentifier(adapter.id) ||
      ids.has(adapter.id) ||
      !["codex", "cursor", "fixture"].includes(adapter.id) ||
      !isIdentifier(adapter.model) ||
      !isIdentifier(adapter.version) ||
      typeof adapter.available !== "boolean" ||
      (adapter.reasonCode !== undefined &&
        (adapter.reasonCode !== "sandbox" ||
          adapter.id !== "cursor" ||
          adapter.available)) ||
      !Array.isArray(adapter.capabilities) ||
      adapter.capabilities.length > 2 ||
      adapter.capabilities.some(
        (capability) =>
          capability !== "write_draft" && capability !== "read_library",
      )
    )
      throw new Error("Invalid workstation adapter.");
    ids.add(adapter.id);
    return {
      id: adapter.id,
      model: adapter.model,
      version: adapter.version,
      available: adapter.available,
      ...(adapter.reasonCode === "sandbox"
        ? { reasonCode: "sandbox" as const }
        : {}),
      capabilities: adapter.capabilities,
    };
  });
}

export function validateFence(value: unknown): Lease {
  if (
    !isRecord(value) ||
    !isUUID(value.requestId) ||
    !isUUID(value.runId) ||
    !isUUID(value.executionKey) ||
    !isUUID(value.leaseToken)
  )
    throw new Error("Invalid relay lease.");
  return {
    requestId: value.requestId,
    runId: value.runId,
    executionKey: value.executionKey,
    leaseToken: value.leaseToken,
  };
}

export function validateEvent(value: Record<string, unknown>): RelayEvent {
  const { sequence, type, nativeSessionId } = value;
  if (
    typeof sequence !== "number" ||
    !Number.isSafeInteger(sequence) ||
    sequence < 0 ||
    sequence > 255 ||
    (type !== "started" && type !== "step" && type !== "finished") ||
    (nativeSessionId !== undefined && !isIdentifier(nativeSessionId))
  )
    throw new Error("Invalid relay event.");
  return {
    ...validateFence(value),
    sequence,
    type,
    ...(typeof nativeSessionId === "string" ? { nativeSessionId } : {}),
  };
}

export function validateTerminalResult(
  value: Record<string, unknown>,
): RelayTerminalResult {
  const { status, artifactBody, nativeSessionId } = value;
  if (
    (status !== "completed" &&
      status !== "failed" &&
      status !== "cancelled" &&
      status !== "blocked") ||
    (status === "completed"
      ? typeof artifactBody !== "string" ||
        !artifactBody.trim() ||
        artifactBody.includes("\0") ||
        Buffer.byteLength(artifactBody) > 65_536
      : artifactBody !== undefined) ||
    (nativeSessionId !== undefined && !isIdentifier(nativeSessionId))
  )
    throw new Error("Invalid relay result.");
  return {
    ...validateFence(value),
    status,
    ...(typeof artifactBody === "string" ? { artifactBody } : {}),
    ...(typeof nativeSessionId === "string" ? { nativeSessionId } : {}),
  };
}
