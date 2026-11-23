import type { Sql } from "postgres";
import { allowsHarnessCapability } from "../lib/agent-policy";
import type { CompanionInstructions } from "../lib/harness";
import type { RunScope } from "./types";
import { isMovementLiveRunKind } from "../lib/movement-execution";
import { readMovementSources } from "../lib/db/movement-sources";
import { readMovementTarget } from "../lib/db/movement-sources";

function companion(value: unknown): CompanionInstructions | undefined {
  if (!value || typeof value !== "object") return;
  const row = value as Record<string, unknown>;
  if (
    typeof row.name === "string" &&
    typeof row.role === "string" &&
    typeof row.instructions === "string" &&
    Array.isArray(row.specialties) &&
    row.specialties.every((entry) => typeof entry === "string")
  )
    return {
      name: row.name,
      role: row.role,
      instructions: row.instructions,
      specialties: row.specialties,
    };
}

export function parseScope(value: unknown): RunScope | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.goal !== "string" ||
    typeof record.questTitle !== "string" ||
    !(record.questNotes === null || typeof record.questNotes === "string") ||
    !Array.isArray(record.items) ||
    record.items.length > 5 ||
    !Array.isArray(record.capabilityIds) ||
    !record.capabilityIds.every((id) => typeof id === "string")
  )
    return null;
  if (
    !record.items.every(
      (item) =>
        item &&
        typeof item === "object" &&
        typeof item.id === "string" &&
        typeof item.version === "number" &&
        typeof item.title === "string" &&
        typeof item.body === "string",
    )
  )
    return null;
  const kind =
    record.kind === "library_enrichment"
      ? "library_enrichment"
      : record.kind === "assistant_guide"
        ? "assistant_guide"
        : isMovementLiveRunKind(record.kind)
          ? record.kind
          : "quest";
  const movement =
    record.movement && typeof record.movement === "object"
      ? (record.movement as Record<string, unknown>)
      : null;
  const target =
    movement?.target === null
      ? null
      : movement?.target && typeof movement.target === "object"
        ? (movement.target as Record<string, unknown>)
        : undefined;
  if (
    isMovementLiveRunKind(kind) &&
    (typeof movement?.agentVersion !== "number" ||
      movement.destination !== "opencode" ||
      target === undefined)
  )
    return null;
  return {
    kind,
    ...(typeof record.contentItemId === "string"
      ? { contentItemId: record.contentItemId }
      : {}),
    ...(Array.isArray(record.projectCandidates)
      ? {
          projectCandidates: record.projectCandidates.filter(
            (
              candidate,
            ): candidate is { id: string; name: string; state: string } =>
              Boolean(candidate) &&
              typeof candidate === "object" &&
              typeof (candidate as Record<string, unknown>).id === "string" &&
              typeof (candidate as Record<string, unknown>).name === "string" &&
              typeof (candidate as Record<string, unknown>).state === "string",
          ),
        }
      : {}),
    ...(Array.isArray(record.sourcePreviewIds)
      ? {
          sourcePreviewIds: record.sourcePreviewIds.filter(
            (id): id is string => typeof id === "string",
          ),
        }
      : {}),
    ...(Array.isArray(record.sourcePreviewChecksums)
      ? {
          sourcePreviewChecksums: record.sourcePreviewChecksums.filter(
            (hash): hash is string => typeof hash === "string",
          ),
        }
      : {}),
    ...(record.sourcePreview && typeof record.sourcePreview === "object"
      ? { sourcePreview: record.sourcePreview as RunScope["sourcePreview"] }
      : {}),
    goal: record.goal,
    questTitle: record.questTitle,
    questNotes: record.questNotes,
    items: record.items as RunScope["items"],
    capabilityIds: record.capabilityIds,
    companion: companion(record.companion),
    ...(Array.isArray(record.guideSources)
      ? {
          guideSources: record.guideSources.filter(
            (source): source is NonNullable<RunScope["guideSources"]>[number] =>
              Boolean(source) &&
              typeof source === "object" &&
              ((source as Record<string, unknown>).kind === "library" ||
                (source as Record<string, unknown>).kind ===
                  "project_checkpoint" ||
                (source as Record<string, unknown>).kind === "project" ||
                (source as Record<string, unknown>).kind === "quest" ||
                (source as Record<string, unknown>).kind === "run") &&
              typeof (source as Record<string, unknown>).id === "string" &&
              typeof (source as Record<string, unknown>).version === "number" &&
              typeof (source as Record<string, unknown>).checksum ===
                "string" &&
              typeof (source as Record<string, unknown>).title === "string" &&
              typeof (source as Record<string, unknown>).body === "string" &&
              ((source as Record<string, unknown>).href === undefined ||
                typeof (source as Record<string, unknown>).href === "string"),
          ),
        }
      : {}),
    ...(isMovementLiveRunKind(kind) && movement
      ? {
          movement: {
            agentVersion: Number(movement.agentVersion),
            destination: "opencode" as const,
            target:
              target === null
                ? null
                : {
                    kind: String(target?.kind) as
                      "new_project" | "existing_project" | "standalone",
                    ...(typeof target?.projectId === "string"
                      ? { projectId: target.projectId }
                      : {}),
                    ...(typeof target?.version === "number"
                      ? { version: target.version }
                      : {}),
                    ...(typeof target?.title === "string"
                      ? { title: target.title }
                      : {}),
                  },
          },
        }
      : {}),
    revisionNote:
      typeof record.revisionNote === "string" ? record.revisionNote : undefined,
  };
}

export async function scopedPermissions(
  tx: Sql,
  run: {
    agent_id: string;
    quest_id: string | null;
    run_kind?: string;
    content_item_id?: string | null;
    assistant_request_id?: string | null;
  },
  scope: RunScope,
  projectId: string | null,
  supported: readonly string[],
) {
  const [agent] = await tx<{ enabled: boolean; version: number }[]>`
    SELECT enabled,version FROM agents WHERE id=${run.agent_id} AND owner_key='local' FOR UPDATE
  `;
  if (!agent?.enabled) return "The companion is unavailable.";
  if (
    isMovementLiveRunKind(run.run_kind) &&
    (!scope.movement || Number(agent.version) !== scope.movement.agentVersion)
  )
    return "Movement changed since this request was reviewed.";
  const grants = await tx<{ capability_id: string }[]>`
    SELECT capability_id FROM agent_grants WHERE agent_id=${run.agent_id} AND enabled
  `;
  const granted = grants.map(({ capability_id }) => capability_id);
  const selected = scope.capabilityIds;
  const allowed = (id: string) =>
    allowsHarnessCapability(id, granted, selected, supported);
  const enrichment =
    run.run_kind === "library_enrichment" ||
    scope.kind === "library_enrichment";
  if (
    run.run_kind === "assistant_guide" ||
    scope.kind === "assistant_guide" ||
    isMovementLiveRunKind(run.run_kind) ||
    (scope.kind !== undefined && isMovementLiveRunKind(scope.kind))
  ) {
    if (!run.assistant_request_id || !scope.guideSources)
      return "The Movement scope is missing its assistant request target.";
    if (
      scope.capabilityIds.some((id) => !allowed(id)) ||
      !allowed("write_draft")
    )
      return "A required capability is not granted for the current Movement scope.";
    if (
      isMovementLiveRunKind(run.run_kind) ||
      isMovementLiveRunKind(scope.kind)
    ) {
      if (scope.items.length !== 0 || scope.guideSources.length > 5)
        return "The Movement scope is invalid.";
    } else if (
      scope.guideSources.length !==
      scope.items.length +
        scope.guideSources.filter(
          (source) => source.kind === "project_checkpoint",
        ).length
    )
      return "The Movement scope is invalid.";
    const checked = await readMovementSources(
      tx,
      scope.guideSources.map(({ kind, id, version, checksum }) => ({
        kind,
        id,
        version,
        checksum,
      })),
    );
    if (
      checked.unresolved.length ||
      checked.sources.length !== scope.guideSources.length ||
      checked.sources.some((fresh, index) => {
        const saved = scope.guideSources?.[index];
        return (
          !saved ||
          fresh.kind !== saved.kind ||
          fresh.id !== saved.id ||
          fresh.version !== saved.version ||
          fresh.checksum !== saved.checksum ||
          fresh.title !== saved.title ||
          fresh.body !== saved.body
        );
      })
    )
      return "A selected Movement source is stale or unavailable.";
    if (isMovementLiveRunKind(run.run_kind) && scope.movement?.target) {
      const target = scope.movement.target;
      if (target.kind === "existing_project") {
        if (typeof target.projectId !== "string")
          return "The selected Movement project changed before execution.";
        const current = await readMovementTarget(tx, {
          kind: "existing_project",
          projectId: target.projectId,
        });
        if (
          !current ||
          current.kind !== "existing_project" ||
          current.projectId !== target.projectId ||
          current.version !== target.version ||
          current.title !== target.title
        )
          return "The selected Movement project changed before execution.";
      }
    }
    return null;
  }
  if (
    !allowed("write_draft") ||
    (scope.items.length > 0 && !allowed("read_library")) ||
    (scope.items.length === 0 && selected.includes("read_library")) ||
    selected.some((id) => !allowed(id)) ||
    (enrichment &&
      (!run.content_item_id || scope.contentItemId !== run.content_item_id))
  )
    return "A required capability is not granted for the current scope and runner.";
  if (scope.items.length && enrichment) {
    if (!run.content_item_id)
      return "The enrichment scope is missing its Library item.";
    const contentItemId = run.content_item_id;
    const [refs] = await tx<{ count: string }[]>`
      SELECT count(*) FROM content_items c
      WHERE c.id=ANY(${tx.array(
        scope.items.map(({ id }) => id),
        2950,
      )}::uuid[])
        AND c.owner_key='local' AND c.status='active'
        AND c.id=${contentItemId}
    `;
    if (Number(refs.count) !== scope.items.length)
      return "The selected Library item is no longer available.";
  } else if (scope.items.length) {
    if (!run.quest_id) return "The quest scope is missing its quest target.";
    const questId = run.quest_id;
    const [refs] = await tx<{ count: string }[]>`
      SELECT count(*) FROM content_items c
      WHERE c.id=ANY(${tx.array(
        scope.items.map(({ id }) => id),
        2950,
      )}::uuid[])
        AND c.owner_key='local' AND c.status='active' AND (
          EXISTS (SELECT 1 FROM quests q WHERE q.id=${questId} AND q.source_item_id=c.id)
          OR EXISTS (SELECT 1 FROM quest_library_items l WHERE l.quest_id=${questId} AND l.item_id=c.id)
          OR EXISTS (SELECT 1 FROM project_library_items l WHERE l.project_id=${projectId} AND l.item_id=c.id)
        )
    `;
    if (Number(refs.count) !== scope.items.length)
      return "A selected Library reference is no longer available.";
  }
  return null;
}
