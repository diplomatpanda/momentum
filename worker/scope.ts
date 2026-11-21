import type { Sql } from "postgres";
import { allowsHarnessCapability } from "../lib/agent-policy";
import type { CompanionInstructions } from "../lib/harness";
import type { RunScope } from "./types";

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
  return {
    kind: record.kind === "library_enrichment" ? "library_enrichment" : "quest",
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
  },
  scope: RunScope,
  projectId: string | null,
  supported: readonly string[],
) {
  const [agent] = await tx<{ enabled: boolean }[]>`
    SELECT enabled FROM agents WHERE id=${run.agent_id} AND owner_key='local' FOR UPDATE
  `;
  if (!agent?.enabled) return "The companion is unavailable.";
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
