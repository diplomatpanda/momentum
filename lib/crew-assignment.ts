export type AssignmentContextSelection = { quest: boolean; project: boolean };

export type AssignmentContextSnapshot = {
  version: 1;
  selection: AssignmentContextSelection;
  quest?: { id: string; version: number; title: string; notes: string };
  project?: {
    id: string;
    version: number;
    name: string;
    description: string;
    checkpoint: {
      savedAt: string;
      lastDecision: string;
      nextAction: string;
    } | null;
  };
};

export const CREW_ASSET_KINDS = [
  "instruction",
  "rule",
  "skill",
  "command",
  "tool",
  "mcp",
  "plugin",
  "agent",
] as const;

export type CrewAssetSnapshot = {
  id: string;
  version: number;
  name: string;
  kind: (typeof CREW_ASSET_KINDS)[number];
  body?: string;
  runtimeKey?: string;
};

export const CREW_LIBRARY_SEARCH = "search_selected_library";

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function versioned(row: Record<string, unknown> | undefined) {
  return row &&
    typeof row.id === "string" &&
    typeof row.version === "number" &&
    Number.isSafeInteger(row.version) &&
    row.version > 0
    ? { id: row.id, version: row.version }
    : null;
}

export function readAssignmentContextSnapshot(
  value: unknown,
): AssignmentContextSnapshot | null {
  const row = record(value);
  const selection = record(row?.selection);
  if (
    row?.version !== 1 ||
    typeof selection?.quest !== "boolean" ||
    typeof selection.project !== "boolean"
  )
    return null;
  const result: AssignmentContextSnapshot = {
    version: 1,
    selection: { quest: selection.quest, project: selection.project },
  };
  if (row.quest !== undefined) {
    const quest = record(row.quest);
    const ref = versioned(quest);
    if (
      !selection.quest ||
      !ref ||
      typeof quest?.title !== "string" ||
      typeof quest.notes !== "string"
    )
      return null;
    result.quest = { ...ref, title: quest.title, notes: quest.notes };
  }
  if (row.project !== undefined) {
    const project = record(row.project);
    const ref = versioned(project);
    if (
      !selection.project ||
      !ref ||
      typeof project?.name !== "string" ||
      typeof project.description !== "string"
    )
      return null;
    let checkpoint: NonNullable<
      AssignmentContextSnapshot["project"]
    >["checkpoint"] = null;
    if (project.checkpoint !== null) {
      const saved = record(project.checkpoint);
      if (
        typeof saved?.savedAt !== "string" ||
        typeof saved.lastDecision !== "string" ||
        typeof saved.nextAction !== "string"
      )
        return null;
      checkpoint = {
        savedAt: saved.savedAt,
        lastDecision: saved.lastDecision,
        nextAction: saved.nextAction,
      };
    }
    result.project = {
      ...ref,
      name: project.name,
      description: project.description,
      checkpoint,
    };
  }
  return result;
}

export function crewTextInstructions(
  assets: readonly CrewAssetSnapshot[] = [],
) {
  return assets.flatMap(({ name, kind, body }) =>
    body === undefined ? [] : [`${name} (${kind}):\n${body}`],
  );
}

export function readCrewAssetSnapshots(
  value: unknown,
): CrewAssetSnapshot[] | null {
  if (!Array.isArray(value) || value.length > 20) return null;
  const seen = new Set<string>();
  const assets: CrewAssetSnapshot[] = [];
  for (const entry of value) {
    const row = record(entry);
    const ref = versioned(row);
    const kind = row?.kind as CrewAssetSnapshot["kind"];
    if (
      !ref ||
      seen.has(ref.id) ||
      typeof row?.name !== "string" ||
      !CREW_ASSET_KINDS.includes(kind)
    )
      return null;
    const { name, body, runtimeKey } = row;
    if (
      kind === "instruction" ||
      kind === "rule" ||
      kind === "skill" ||
      kind === "command"
    ) {
      if (typeof body !== "string" || runtimeKey !== undefined) return null;
      assets.push({ ...ref, name, kind, body });
    } else {
      if (
        typeof runtimeKey !== "string" ||
        body !== undefined ||
        !/^[a-z][a-z0-9_-]{0,95}$/.test(runtimeKey)
      )
        return null;
      assets.push({ ...ref, name, kind, runtimeKey });
    }
    seen.add(ref.id);
  }
  return assets;
}
