import {
  canonicalJson,
  coordinatorLiveEditError,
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
export const MOVEMENT_MISSING_EVIDENCE =
  "Evidence missing: the selected sources do not establish this.";

export function isMovementLiveRunKind(
  value: unknown,
): value is MovementLiveRunKind {
  return MOVEMENT_LIVE_RUN_KINDS.includes(value as MovementLiveRunKind);
}

export function movementSources(scope: RunScope) {
  return scope.guideSources ?? [];
}

export function movementScopesMatch(left: unknown, right: unknown) {
  try {
    return canonicalJson(left) === canonicalJson(right);
  } catch {
    return false;
  }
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
  const validMarker = /^([1-9][0-9]*)$/;
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed === MOVEMENT_MISSING_EVIDENCE) continue;
    const markers = [...trimmed.matchAll(marker)];
    if (!markers.length) return "The runner returned an uncited Movement line.";
    for (const match of markers) {
      const value = match[1].trim();
      const parsed = validMarker.test(value) ? Number(value) : NaN;
      if (
        !Number.isSafeInteger(parsed) ||
        parsed < 1 ||
        parsed > sources.length
      )
        return "The runner cited a source outside the confirmed Movement scope.";
    }
  }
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
  const editError = coordinatorLiveEditError(proposal);
  if (editError) return { error: editError };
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
  if (
    proposal.projectEdits.length === 0 &&
    proposal.questEdits.length === 0 &&
    proposal.prerequisiteEdits.length === 0
  )
    return { error: "The coordinator returned an empty proposal." };
  const target = scope.movement?.target;
  if (!target)
    return { error: "The coordinator scope is missing its reviewed target." };
  if (
    target.kind !== "new_project" &&
    target.kind !== "standalone" &&
    target.kind !== "existing_project"
  )
    return { error: "The coordinator scope has an unsupported target." };
  if (target.kind === "new_project") {
    const projectEdits = proposal.projectEdits.filter(
      (edit) => edit.kind === "project",
    );
    if (
      projectEdits.length !== 1 ||
      proposal.projectEdits.length !== 1 ||
      projectEdits[0].targetId !== null
    )
      return {
        error:
          "A new-project plan must contain exactly one proposed new project.",
      };
    const projectId = projectEdits[0].itemId;
    const newQuestIds = new Set(proposal.questEdits.map((edit) => edit.itemId));
    if (
      proposal.questEdits.some(
        (edit) =>
          edit.targetId !== null ||
          (edit.payload as Record<string, unknown>).projectId !== projectId,
      ) ||
      proposal.prerequisiteEdits.some((edit) => {
        const payload = edit.payload as Record<string, unknown>;
        return (
          edit.targetId !== null ||
          payload.action !== "add" ||
          payload.projectId !== projectId ||
          typeof payload.questId !== "string" ||
          typeof payload.prerequisiteQuestId !== "string" ||
          !newQuestIds.has(payload.questId) ||
          !newQuestIds.has(payload.prerequisiteQuestId)
        );
      }) ||
      proposal.recommendations.assignments.some(
        ({ questId }) => !newQuestIds.has(questId),
      )
    )
      return {
        error:
          "A new-project plan may contain only new project, quest, and prerequisite additions.",
      };
  } else if (target.kind === "standalone") {
    const approvedStandalone = new Map(
      [...approvedQuestSources(scope)].filter(
        ([, value]) => value.projectId === null,
      ),
    );
    const proposedQuestIds = new Set(
      proposal.questEdits.map((edit) => edit.itemId),
    );
    if (
      proposal.projectEdits.length > 0 ||
      proposal.prerequisiteEdits.length > 0 ||
      proposal.questEdits.some((edit) => {
        const payload = edit.payload as Record<string, unknown>;
        if (edit.targetId) {
          const approved = approvedStandalone.get(edit.targetId);
          return (
            !approved ||
            edit.expectedVersion !== approved.version ||
            (payload.projectId !== undefined && payload.projectId !== null)
          );
        }
        return payload.projectId !== undefined && payload.projectId !== null;
      }) ||
      proposal.recommendations.assignments.some(
        ({ questId }) =>
          !approvedStandalone.has(questId) && !proposedQuestIds.has(questId),
      )
    )
      return {
        error:
          "A standalone plan may contain only standalone quest additions or reviewed refinements.",
      };
  } else if (target.kind === "existing_project") {
    const projectId = target.projectId;
    if (typeof projectId !== "string")
      return { error: "The coordinator scope has an invalid project target." };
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
      if (edit.kind === "milestone") return true;
      if (edit.kind === "quest") {
        if (edit.targetId) {
          const approved = approvedQuests.get(edit.targetId);
          return (
            !approved ||
            approved.projectId !== projectId ||
            (payload.projectId !== undefined &&
              payload.projectId !== projectId) ||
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
  }
  const canonical = canonicalJson(proposal);
  const checksum = coordinatorProposalChecksum(proposal);
  return { body: canonical, checksum };
}
