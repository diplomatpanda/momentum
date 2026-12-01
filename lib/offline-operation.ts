export type OfflineFields = Record<string, unknown>;

export type OfflineCommand = {
  requestId: string;
  kind: string;
  id: string;
  action: string;
  baseVersion: number;
  base: OfflineFields;
  changes: OfflineFields;
  dependencies?: string[];
  /** Opaque restore generation captured when this operation was queued. */
  restoreGeneration?: string;
};

export type OperationRecord = {
  kind: string;
  id: string;
  version: number;
  data: OfflineFields;
};

export type OfflineResult = {
  requestId: string;
  status: "applied" | "conflict" | "blocked" | "retry";
  record?: OperationRecord;
  message?: string;
  runId?: string;
};

export function isFields(value: unknown): value is OfflineFields {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Canonicalize JSON keys while preserving list order, which is meaningful in the workspace. */
export function normalizedJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    isFields(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
}

export function offlineConflict(
  op: OfflineCommand,
  current: OperationRecord,
): boolean {
  const same = (a: unknown, b: unknown) =>
    normalizedJson(a ?? null) === normalizedJson(b ?? null);
  if (op.action !== "update") {
    if (current.version !== op.baseVersion) return true;
    // A server restore can bring the same numeric version back with different content.
    return Object.entries(op.base).some(
      ([field, value]) =>
        Object.hasOwn(current.data, field) && !same(value, current.data[field]),
    );
  }
  const archived = (data: OfflineFields) =>
    Boolean(
      data.archivedAt ||
      data.archived ||
      data.status === "archived" ||
      data.state === "archived",
    );
  if (archived(current.data) !== archived(op.base)) return true;
  return Object.keys(op.changes).some((key) => {
    const field =
      key === "context" && current.kind === "library" ? "userComment" : key;
    if (!Object.hasOwn(op.base, field))
      return current.version !== op.baseVersion;
    return (
      !same(op.base[field], current.data[field]) &&
      !same(op.changes[key], current.data[field])
    );
  });
}
