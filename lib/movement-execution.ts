import {
  canonicalJson,
  coordinatorProposalChecksum,
  validateCoordinatorProposal,
  type CoordinatorProposal,
} from "./coordinator-codec";
import type { RunScope } from "../worker/types";

export const MOVEMENT_LIVE_RUN_KINDS = [
  "assistant_guide_live",
  "assistant_briefing",
  "assistant_coordinator",
] as const;

export type MovementLiveRunKind = (typeof MOVEMENT_LIVE_RUN_KINDS)[number];

export function isMovementLiveRunKind(
  value: unknown,
): value is MovementLiveRunKind {
  return MOVEMENT_LIVE_RUN_KINDS.includes(value as MovementLiveRunKind);
}

export function movementSources(scope: RunScope) {
  return scope.guideSources ?? [];
}

/**
 * Validate provider prose after the adapter returns. Source markers are part
 * of the execution boundary: a live answer cannot silently turn selected
 * records into uncited claims.
 */
export function validateMovementDraftBody(body: string, scope: RunScope) {
  if (!body.trim() || Buffer.byteLength(body, "utf8") > 65_536)
    return "The runner returned an empty or oversized Movement draft.";
  const sources = movementSources(scope);
  const marker = /\[source\s+([^\]]+)\]/gi;
  const markers = [...body.matchAll(marker)];
  for (const match of markers) {
    const index = Number(match[1].trim());
    if (!Number.isSafeInteger(index) || index < 1 || index > sources.length)
      return "The runner cited a source outside the confirmed Movement scope.";
  }
  if (sources.length > 0 && markers.length === 0)
    return "The runner returned a Movement answer without source citations.";
  return null;
}

function sourceKey(source: NonNullable<RunScope["guideSources"]>[number]) {
  return `${source.kind}:${source.id}:${source.version}:${source.checksum}`;
}

function approvedQuestSources(scope: RunScope) {
  const quests = new Map<
    string,
    { version: number; projectId: string | null }
  >();
  for (const source of movementSources(scope)) {
    if (source.kind !== "quest") continue;
    try {
      const value = JSON.parse(source.body) as Record<string, unknown>;
      if (
        value.kind === "quest" &&
        value.id === source.id &&
        value.version === source.version &&
        (value.projectId === null || typeof value.projectId === "string")
      )
        quests.set(source.id, {
          version: source.version,
          projectId: value.projectId as string | null,
        });
    } catch {
      // The source checksum was checked before this stage; malformed source
      // projections still cannot authorize an existing quest edit.
    }
  }
  return quests;
}

/**
 * Normalize a coordinator response to the canonical held proposal format.
 * The model may suggest edits, but it cannot expand the source scope or
 * alter the owner-selected goal. No database or workspace writes occur here.
 */
export function normalizeCoordinatorArtifact(
  body: string,
  scope: RunScope,
): { body: string; checksum: string } | { error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { error: "The coordinator returned invalid JSON." };
  }
  let proposal: CoordinatorProposal;
  try {
    proposal = validateCoordinatorProposal(parsed);
  } catch {
    return { error: "The coordinator returned an invalid proposal." };
  }
  if (proposal.goal !== scope.goal)
    return { error: "The coordinator changed the confirmed goal." };
  const allowed = new Set(
    movementSources(scope)
      .filter(
        (source) =>
          source.kind === "library" ||
          source.kind === "project_checkpoint" ||
          source.kind === "quest",
      )
      .map(sourceKey),
  );
  if (
    proposal.sourceRefs.some(
      (ref) =>
        !allowed.has(`${ref.kind}:${ref.id}:${ref.version}:${ref.checksum}`),
    )
  )
    return {
      error: "The coordinator cited a source outside the confirmed scope.",
    };
  const target = scope.movement?.target;
  if (target?.kind === "existing_project") {
    const projectId = target.projectId;
    const approvedQuests = approvedQuestSources(scope);
    const proposalQuestIds = new Set(
      proposal.questEdits.flatMap((edit) => [
        edit.itemId,
        ...(edit.targetId ? [edit.targetId] : []),
      ]),
    );
    const approvedOrProposedQuestIds = new Set([
      ...approvedQuests.keys(),
      ...proposalQuestIds,
    ]);
    if (
      proposal.recommendations.assignments.some(
        ({ questId }) => !approvedOrProposedQuestIds.has(questId),
      )
    )
      return {
        error:
          "The coordinator recommended an unrelated quest outside the confirmed project.",
      };
    const wrongProject = [
      ...proposal.projectEdits,
      ...proposal.questEdits,
      ...proposal.prerequisiteEdits,
    ].some((edit) => {
      const payload = edit.payload as Record<string, unknown>;
      if (edit.kind === "project")
        return !edit.targetId || edit.targetId !== projectId;
      if (edit.kind === "milestone") return payload.projectId !== projectId;
      if (edit.kind === "quest") {
        if (edit.targetId) {
          const approved = approvedQuests.get(edit.targetId);
          return (
            !approved ||
            approved.projectId !== projectId ||
            edit.expectedVersion !== approved.version
          );
        }
        return payload.projectId !== projectId;
      }
      if (payload.projectId !== projectId) return true;
      return (
        typeof payload.questId !== "string" ||
        typeof payload.prerequisiteQuestId !== "string" ||
        !approvedOrProposedQuestIds.has(payload.questId) ||
        !approvedOrProposedQuestIds.has(payload.prerequisiteQuestId)
      );
    });
    if (wrongProject)
      return {
        error:
          "The coordinator proposed an edit outside the confirmed project.",
      };
  } else if (target?.kind === "standalone") {
    const projectEdit = proposal.projectEdits.length > 0;
    const linkedQuest = proposal.questEdits.some(
      (edit) =>
        edit.kind === "quest" &&
        typeof (edit.payload as Record<string, unknown>).projectId === "string",
    );
    if (projectEdit || linkedQuest)
      return {
        error: "The coordinator proposed a project edit for a standalone plan.",
      };
  }
  const canonical = canonicalJson(proposal);
  const checksum = coordinatorProposalChecksum(proposal);
  return { body: canonical, checksum };
}
