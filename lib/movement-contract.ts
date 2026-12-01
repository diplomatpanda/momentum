export const MOVEMENT_KINDS = {
  guide: "assistant_guide_live",
  briefing: "assistant_briefing",
  coordinator: "assistant_coordinator",
} as const;

export type MovementMode = keyof typeof MOVEMENT_KINDS;
export type MovementRunKind = (typeof MOVEMENT_KINDS)[MovementMode];
export type MovementSourceKind =
  "library" | "project" | "project_checkpoint" | "quest" | "run";

export type MovementSourceRef = {
  kind: MovementSourceKind;
  id: string;
  version?: number;
  checksum?: string;
};

export type MovementSource = Required<MovementSourceRef> & {
  title: string;
  body: string;
  href: string;
  updatedAt?: string | null;
};

export type MovementTarget =
  | { kind: "new_project" | "standalone" }
  | { kind: "existing_project"; projectId: string };

export type ReviewedMovementTarget =
  | Exclude<MovementTarget, { kind: "existing_project" }>
  | {
      kind: "existing_project";
      projectId: string;
      version: number;
      title: string;
    };

export const MOVEMENT_MAX_SOURCES = 5;
export const MOVEMENT_MAX_BYTES = 32768;

export function movementMode(value: unknown): MovementMode | undefined {
  return value === "guide" || value === "briefing" || value === "coordinator"
    ? value
    : undefined;
}

export function movementModeForRun(kind: unknown): MovementMode | undefined {
  if (kind === MOVEMENT_KINDS.guide) return "guide";
  if (kind === MOVEMENT_KINDS.briefing) return "briefing";
  if (kind === MOVEMENT_KINDS.coordinator) return "coordinator";
}

export function movementSourceKind(
  mode: MovementMode,
  value: unknown,
): value is MovementSourceKind {
  return (
    value === "library" ||
    value === "project_checkpoint" ||
    value === "quest" ||
    (mode !== "coordinator" && (value === "project" || value === "run"))
  );
}

export function movementLiveEnabled() {
  return process.env.MOMENTUM_ENABLE_MOVEMENT_LIVE === "1";
}
