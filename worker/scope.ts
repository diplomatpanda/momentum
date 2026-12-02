import type { Sql } from "postgres";
import { createHash } from "node:crypto";
import { allowsHarnessCapability } from "../lib/agent-policy";
import type { CompanionInstructions } from "../lib/harness";
import type { RunScope } from "./types";
import {
  questAssignmentPromptError,
  workflowPromptError,
  workflowPromptKeyForRun,
  workflowPromptKeyForProductWorkflow,
  isWorkflowPromptKey,
} from "../lib/prompt-template";
import { isMovementLiveRunKind } from "../lib/movement-execution";
import { readMovementSources } from "../lib/db/movement-sources";
import { readMovementTarget } from "../lib/db/movement-sources";
import { MOVEMENT_MAX_BYTES } from "../lib/movement-contract";
import {
  GENERALIST_AGENT_ID,
  readGeneralistDescriptor,
} from "../lib/generalist";
import {
  CREW_LIBRARY_SEARCH,
  readAssignmentContextSnapshot,
  readCrewAssetSnapshots,
} from "../lib/crew-assignment";
import {
  guidePeopleContextMatches,
  readGuidePeopleContext,
  type GuidePeopleContext,
} from "../lib/db/people-agent-context";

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

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/;
const digest = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");

function readerPreviewChecksum(notes: string | null | undefined) {
  const match = notes?.match(/^Preview checksum: ([a-f0-9]{64})$/m);
  return match?.[1] ?? null;
}

function readerPreviewTextSafe(value: string) {
  return !/(?:access[_-]?token|api[_-]?key|bearer\s|password\s*=|secret\s*=|session[_-]?token|authorization\s*:)/i.test(
    value,
  );
}
const MOVEMENT_SOURCE_KINDS = [
  "library",
  "project",
  "project_checkpoint",
  "quest",
  "run",
] as const;

function sourceAllowedForKind(runKind: RunScope["kind"], sourceKind: string) {
  if (runKind === "assistant_coordinator")
    return (
      sourceKind === "library" ||
      sourceKind === "project_checkpoint" ||
      sourceKind === "quest"
    );
  if (runKind === "assistant_guide_live" || runKind === "assistant_briefing")
    return MOVEMENT_SOURCE_KINDS.includes(
      sourceKind as (typeof MOVEMENT_SOURCE_KINDS)[number],
    );
  return sourceKind === "library" || sourceKind === "project_checkpoint";
}

function parseGuideSources(value: unknown, runKind: RunScope["kind"]) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 5) return null;
  const sources = value.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      return null;
    const row = entry as Record<string, unknown>;
    if (
      Object.keys(row).some(
        (key) =>
          ![
            "kind",
            "id",
            "version",
            "checksum",
            "title",
            "body",
            "href",
            "updatedAt",
          ].includes(key),
      )
    )
      return null;
    if (
      typeof row.kind !== "string" ||
      !sourceAllowedForKind(runKind, row.kind) ||
      !UUID_V4.test(String(row.id)) ||
      !Number.isSafeInteger(row.version) ||
      Number(row.version) < 1 ||
      typeof row.checksum !== "string" ||
      !SHA256.test(row.checksum) ||
      typeof row.title !== "string" ||
      typeof row.body !== "string" ||
      Buffer.byteLength(row.body, "utf8") > 32_768 ||
      (runKind !== "assistant_guide" && typeof row.href !== "string") ||
      (row.href !== undefined && typeof row.href !== "string") ||
      (row.updatedAt !== undefined && typeof row.updatedAt !== "string")
    )
      return null;
    return {
      kind: row.kind as NonNullable<RunScope["guideSources"]>[number]["kind"],
      id: String(row.id).toLowerCase(),
      version: Number(row.version),
      checksum: row.checksum,
      title: row.title,
      body: row.body,
      ...(typeof row.href === "string" ? { href: row.href } : {}),
    };
  });
  return sources.some((source) => source === null)
    ? null
    : sources.filter(
        (source): source is NonNullable<RunScope["guideSources"]>[number] =>
          source !== null,
      );
}

function parsePeopleContext(
  value: unknown,
  runKind: RunScope["kind"],
): GuidePeopleContext | null | undefined {
  if (value === undefined) return undefined;
  if (
    (runKind !== "assistant_guide" && runKind !== "assistant_guide_live") ||
    !value ||
    typeof value !== "object"
  )
    return null;
  const row = value as Record<string, unknown>;
  const person = row.person;
  const summaries = (entry: unknown) =>
    Array.isArray(entry) &&
    entry.length <= 10 &&
    entry.every((value) => {
      if (!value || typeof value !== "object") return false;
      const item = value as Record<string, unknown>;
      return (
        Object.keys(item).every((key) =>
          ["id", "version", "checksum", "occurredAt", "body"].includes(key),
        ) &&
        typeof item.id === "string" &&
        UUID_V4.test(item.id) &&
        Number.isSafeInteger(item.version) &&
        Number(item.version) > 0 &&
        typeof item.checksum === "string" &&
        SHA256.test(item.checksum) &&
        typeof item.occurredAt === "string" &&
        typeof item.body === "string" &&
        Buffer.byteLength(item.body, "utf8") <= MOVEMENT_MAX_BYTES
      );
    });
  if (
    !person ||
    typeof person !== "object" ||
    !summaries(row.interactions) ||
    !summaries(row.followUps)
  )
    return null;
  const p = person as Record<string, unknown>;
  if (
    !Object.keys(p).every((key) =>
      ["id", "version", "checksum", "displayName", "organization"].includes(
        key,
      ),
    ) ||
    typeof p.id !== "string" ||
    !UUID_V4.test(p.id) ||
    !Number.isSafeInteger(p.version) ||
    Number(p.version) < 1 ||
    typeof p.checksum !== "string" ||
    !SHA256.test(p.checksum) ||
    typeof p.displayName !== "string" ||
    !(p.organization === null || typeof p.organization === "string")
  )
    return null;
  const parsed: GuidePeopleContext = {
    person: {
      id: p.id.toLowerCase(),
      version: Number(p.version),
      checksum: p.checksum,
      displayName: p.displayName,
      organization: p.organization as string | null,
    },
    interactions: (row.interactions as Record<string, unknown>[]).map(
      (item) => ({
        id: String(item.id).toLowerCase(),
        version: Number(item.version),
        checksum: String(item.checksum),
        occurredAt: String(item.occurredAt),
        body: String(item.body),
      }),
    ),
    followUps: (row.followUps as Record<string, unknown>[]).map((item) => ({
      id: String(item.id).toLowerCase(),
      version: Number(item.version),
      checksum: String(item.checksum),
      occurredAt: String(item.occurredAt),
      body: String(item.body),
    })),
  };
  return Buffer.byteLength(JSON.stringify(parsed), "utf8") <= MOVEMENT_MAX_BYTES
    ? parsed
    : null;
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
  const guideSources = parseGuideSources(record.guideSources, kind);
  const assignmentContext = readAssignmentContextSnapshot(
    record.assignmentContext,
  );
  const crewAssets = readCrewAssetSnapshots(record.crewAssets);
  const generalist = readGeneralistDescriptor(record.generalist);
  if (
    (record.assignmentContext !== undefined &&
      (!assignmentContext || kind !== "quest")) ||
    (record.crewAssets !== undefined && (!crewAssets || kind !== "quest")) ||
    (record.generalist !== undefined &&
      (!generalist || kind !== "quest" || crewAssets?.length))
  )
    return null;
  if (guideSources === null || (isMovementLiveRunKind(kind) && !guideSources))
    return null;
  const peopleContext = parsePeopleContext(record.peopleContext, kind);
  if (
    peopleContext === null ||
    (kind !== "assistant_guide" &&
      kind !== "assistant_guide_live" &&
      peopleContext)
  )
    return null;
  const priorArtifact =
    record.priorArtifact && typeof record.priorArtifact === "object"
      ? (record.priorArtifact as Record<string, unknown>)
      : null;
  if (
    record.priorArtifact !== undefined &&
    (!priorArtifact ||
      typeof priorArtifact.runId !== "string" ||
      !UUID_V4.test(priorArtifact.runId) ||
      typeof priorArtifact.checksum !== "string" ||
      !SHA256.test(priorArtifact.checksum) ||
      typeof priorArtifact.body !== "string" ||
      Buffer.byteLength(priorArtifact.body, "utf8") > 32768 ||
      (priorArtifact.end !== null &&
        (priorArtifact.end !== priorArtifact.body.length ||
          Array.from(priorArtifact.body).length > 4_000)))
  )
    return null;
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
  const hasAssignmentPrompt = Object.prototype.hasOwnProperty.call(
    record,
    "assignmentPrompt",
  );
  const assignmentPrompt =
    record.assignmentPrompt && typeof record.assignmentPrompt === "object"
      ? (record.assignmentPrompt as Record<string, unknown>)
      : null;
  if (hasAssignmentPrompt && (!assignmentPrompt || kind !== "quest"))
    return null;
  if (
    assignmentPrompt &&
    (typeof assignmentPrompt.body !== "string" ||
      typeof assignmentPrompt.version !== "number" ||
      !Number.isSafeInteger(assignmentPrompt.version) ||
      assignmentPrompt.version < 1 ||
      questAssignmentPromptError(assignmentPrompt.body) !== null)
  )
    return null;
  const workflowPrompt =
    record.workflowPrompt && typeof record.workflowPrompt === "object"
      ? (record.workflowPrompt as Record<string, unknown>)
      : null;
  if (record.workflowPrompt !== undefined && !workflowPrompt) return null;
  if (workflowPrompt) {
    const followUp =
      typeof record.questNotes === "string" &&
      record.questNotes.startsWith("Review follow-up context.");
    const reviewSource =
      kind === "assistant_guide_live" &&
      Array.isArray(record.guideSources) &&
      record.guideSources.some(
        (source) =>
          source &&
          typeof source === "object" &&
          typeof (source as Record<string, unknown>).href === "string" &&
          String((source as Record<string, unknown>).href).startsWith(
            "/movement/review?item=",
          ),
      );
    const expectedKey = workflowPromptKeyForRun({
      kind,
      followUp,
      review: kind === "assistant_guide_live" && reviewSource,
    });
    const liveReviewKey =
      kind === "assistant_guide_live" &&
      (workflowPrompt.key === "review-follow-up"
        ? followUp
        : workflowPrompt.key === "review-answer"
          ? reviewSource
          : false);
    const productWorkflowKey =
      kind === "quest" &&
      workflowPromptKeyForProductWorkflow(String(workflowPrompt.key)) ===
        workflowPrompt.key;
    if (
      !isWorkflowPromptKey(workflowPrompt.key) ||
      (workflowPrompt.key !== expectedKey &&
        !liveReviewKey &&
        !productWorkflowKey) ||
      typeof workflowPrompt.body !== "string" ||
      typeof workflowPrompt.version !== "number" ||
      !Number.isSafeInteger(workflowPrompt.version) ||
      workflowPrompt.version < 1 ||
      workflowPromptError(workflowPrompt.key, workflowPrompt.body) !== null ||
      (workflowPrompt.source !== "owner" &&
        workflowPrompt.source !== "companion")
    )
      return null;
  }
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
    ...(assignmentContext ? { assignmentContext } : {}),
    ...(generalist ? { generalist } : {}),
    ...(crewAssets ? { crewAssets } : {}),
    items: record.items as RunScope["items"],
    capabilityIds: record.capabilityIds,
    companion: companion(record.companion),
    ...(guideSources ? { guideSources } : {}),
    ...(peopleContext ? { peopleContext } : {}),
    ...(priorArtifact
      ? {
          priorArtifact: {
            runId: String(priorArtifact.runId).toLowerCase(),
            checksum: String(priorArtifact.checksum),
            body: String(priorArtifact.body),
            end: priorArtifact.end === null ? null : Number(priorArtifact.end),
          },
        }
      : {}),
    ...(assignmentPrompt
      ? {
          assignmentPrompt: {
            body: String(assignmentPrompt.body),
            version: Number(assignmentPrompt.version),
          },
        }
      : {}),
    ...(workflowPrompt
      ? {
          workflowPrompt: {
            key: String(workflowPrompt.key),
            body: String(workflowPrompt.body),
            version: Number(workflowPrompt.version),
            source: workflowPrompt.source as "owner" | "companion",
            ...(typeof workflowPrompt.companionId === "string"
              ? { companionId: workflowPrompt.companionId }
              : {}),
          },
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
    id: string;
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
  if (Boolean(scope.generalist) !== (run.agent_id === GENERALIST_AGENT_ID))
    return "The Generalist identity does not match the confirmed assignment.";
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
  const reviewWebResearch =
    run.run_kind === "assistant_guide_live" &&
    scope.kind === "assistant_guide_live" &&
    scope.capabilityIds.includes("web_research") &&
    Boolean(process.env.MOMENTUM_PREVIEW_URL?.trim()) &&
    scope.guideSources?.some(
      (source) =>
        source.kind === "library" &&
        source.href?.startsWith("/movement/review?item="),
    );
  const allowed = (id: string) =>
    allowsHarnessCapability(
      id,
      granted,
      selected,
      id === "read_people"
        ? [...supported, "read_people"]
        : id === "web_research" && reviewWebResearch
          ? [...supported, "web_research"]
          : supported,
    );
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
      (scope.peopleContext && !scope.capabilityIds.includes("read_people")) ||
      (!scope.peopleContext && scope.capabilityIds.includes("read_people"))
    )
      return "The selected People permission does not match the Movement scope.";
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
    const libraryIds = scope.guideSources
      .filter(({ kind }) => kind === "library")
      .map(({ id }) => id);
    const reviewSources = await tx`
      SELECT id FROM content_items
      WHERE owner_key='local' AND kind='Review'
        AND id=ANY(${tx.array(libraryIds, 2950)}::uuid[])
    `;
    const [boundReview] = await tx`
      SELECT t.review_item_id,t.item_version,t.item_checksum,
        i.content_item_id,i.source_id,i.source_checksum,i.source_version,
        i.version AS review_version,i.state,
        c.version AS content_version,c.status AS content_status,c.body,
        c.original_url,
        s.source_checksum AS source_row_checksum,s.source_version AS source_row_version,
        p.source_url AS preview_source_url,p.final_url AS preview_final_url,
        p.title AS preview_title,p.excerpt AS preview_excerpt,
        p.content_sha256 AS preview_checksum,p.status AS preview_status
      FROM movement_review_assistant_turns t
      JOIN movement_review_items i ON i.id=t.review_item_id
      JOIN content_items c ON c.owner_key=i.owner_key AND c.id=i.content_item_id
      JOIN movement_review_sources s ON s.owner_key=i.owner_key
        AND s.source_id=i.source_id AND s.source_checksum=i.source_checksum
        AND s.source_version=i.source_version
      LEFT JOIN library_item_previews p ON p.item_id=i.content_item_id
        AND p.status='ready'
      WHERE t.owner_key='local' AND t.run_id=${run.id}
      LIMIT 1
    `;
    if (reviewSources.length > 0) {
      if (!boundReview || reviewSources.length !== 1)
        return "The Review source is not bound to this assistant turn.";
      const reviewSource = scope.guideSources.find(
        ({ id }) => id === String(boundReview.content_item_id),
      );
      if (
        !reviewSource ||
        String(boundReview.state) === "deleted" ||
        String(boundReview.content_status) !== "active" ||
        Number(boundReview.item_version) !==
          Number(boundReview.review_version) ||
        String(boundReview.item_checksum) !==
          digest(String(boundReview.body)) ||
        String(boundReview.content_item_id) !== String(reviewSource.id) ||
        reviewSource.href !==
          `/movement/review?item=${String(boundReview.review_item_id)}` ||
        Number(boundReview.content_version) !== Number(reviewSource.version) ||
        digest(String(boundReview.body)) !== String(reviewSource.checksum) ||
        String(boundReview.source_id).length === 0 ||
        String(boundReview.source_checksum) !==
          String(boundReview.source_row_checksum) ||
        Number(boundReview.source_version) !==
          Number(boundReview.source_row_version) ||
        Buffer.byteLength(String(boundReview.body), "utf8") > MOVEMENT_MAX_BYTES
      )
        return "The bound Review item changed before execution.";
      const selectedPreviewChecksum = readerPreviewChecksum(scope.questNotes);
      if (selectedPreviewChecksum) {
        const previewNotes = [
          "Review reader excerpt (approved cached preview; not iframe content or new source evidence).",
          `Preview checksum: ${selectedPreviewChecksum}`,
          ...(boundReview.preview_title
            ? [`Preview title: ${String(boundReview.preview_title)}`]
            : []),
          "Preview excerpt:",
          String(boundReview.preview_excerpt ?? ""),
        ].join("\n");
        if (
          String(boundReview.preview_status) !== "ready" ||
          String(boundReview.preview_source_url) !==
            String(boundReview.original_url) ||
          !String(boundReview.preview_final_url ?? "").startsWith("https://") ||
          String(boundReview.preview_checksum) !== selectedPreviewChecksum ||
          !boundReview.preview_excerpt ||
          !readerPreviewTextSafe(String(boundReview.preview_excerpt)) ||
          (boundReview.preview_title &&
            !readerPreviewTextSafe(String(boundReview.preview_title))) ||
          !scope.questNotes?.includes(previewNotes)
        )
          return "The approved Review reader preview changed before execution.";
      }
    } else if (boundReview) {
      return "The Review assistant scope is missing its bound source.";
    }
    const checked = await readMovementSources(
      tx,
      scope.guideSources.map(({ kind, id, version, checksum }) => ({
        kind,
        id,
        version,
        checksum,
      })),
      { allowReview: reviewSources.length > 0 && Boolean(boundReview) },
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
    if (scope.peopleContext) {
      const people = await readGuidePeopleContext(tx, {
        personId: scope.peopleContext.person.id,
        interactionIds: scope.peopleContext.interactions.map(({ id }) => id),
        followUpInteractionIds: scope.peopleContext.followUps.map(
          ({ id }) => id,
        ),
      });
      if (
        people.unresolved.length ||
        !people.context ||
        !guidePeopleContextMatches(scope.peopleContext, people.context)
      )
        return "Selected People context is stale or unavailable.";
    }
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
  if (
    scope.crewAssets?.some(
      ({ runtimeKey }) => runtimeKey === CREW_LIBRARY_SEARCH,
    ) &&
    (!scope.items.length || !allowed("read_library"))
  )
    return "Add an approved Library source to use the equipped search tool.";
  if (scope.priorArtifact) {
    const previous = scope.priorArtifact;
    const [source] = await tx`
      SELECT a.body,a.checksum,p.scope FROM agent_runs r
      JOIN agent_runs p ON p.id=r.previous_run_id AND p.quest_id=r.quest_id
      JOIN run_artifacts a ON a.run_id=p.id
      WHERE r.id=${run.id} AND p.id=${previous.runId}
        AND p.owner_key='local' AND p.run_kind='quest'
        AND p.status='completed' AND p.review_state='changes_requested'
    `;
    const fullBody = source?.body;
    const previousItems = (source?.scope as RunScope | undefined)?.items;
    if (
      typeof fullBody !== "string" ||
      source.checksum !== previous.checksum ||
      digest(fullBody) !== previous.checksum ||
      (previous.end === null ? fullBody : fullBody.slice(0, previous.end)) !==
        previous.body ||
      !Array.isArray(previousItems) ||
      previousItems.some(
        ({ id }) => !scope.items.some((item) => item.id === id),
      )
    )
      return "The approved previous draft or its sources are unavailable.";
  }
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
          OR EXISTS (
            SELECT 1 FROM project_library_items l
            WHERE l.item_id=c.id AND (
              l.project_id=${projectId} OR (
                ${projectId}::uuid IS NULL AND EXISTS (
                  SELECT 1 FROM quests q JOIN quest_groups g
                    ON g.id=q.quest_group_id AND g.owner_key=q.owner_key
                  WHERE q.id=${questId} AND q.owner_key='local'
                    AND q.project_id IS NULL AND g.project_id=l.project_id
                )
              )
            )
          )
        )
    `;
    if (Number(refs.count) !== scope.items.length)
      return "A selected Library reference is no longer available.";
  }
  return null;
}
