import { createHash } from "node:crypto";
import { canonicalJson } from "../../scripts/m20-canonical-json.mjs";
import {
  autoAssignmentMode,
  bestCompanion,
  draftHarness,
} from "../assignment-matching";
import {
  allowsHarnessCapability,
  capabilityDefinition,
  capabilityReason,
  CAPABILITIES,
  type CapabilityId,
} from "../agent-policy";
import {
  getHarnessName,
  MOCK_HARNESS,
  OPENCODE_GO_HARNESS,
  type HarnessOption,
} from "../harness";
import {
  GENERALIST_AGENT_ID,
  GENERALIST_LIBRARY_EXCERPT_LENGTH,
  readGeneralistDescriptor,
} from "../generalist";
import {
  readRunCommand,
  type AutoPreflightRequest,
  type PreflightRequest,
} from "../run-input";
import type {
  Assignment,
  AssignmentOptions,
  AcceptedPreflight,
  QuestRuns,
  RunDetail,
  RunPreflight,
  RunScope,
  RunSummary,
  ScopeItem,
} from "../runs";
import { WorkspaceError } from "../workspace";
import { deriveRunProvenance } from "../run-provenance";
import { getDb } from "./client";
import { getHarnessAvailability } from "./harnesses";
import { requireRunQueueSlot } from "./run-admission";
import { recordProjectEvent } from "./project-events";
import { readRunOutput } from "./run-output";
import { readRunComparison } from "./run-comparison";
import { getWorkflowPrompt } from "./prompts";
import { workflowPromptKeyForRun } from "../prompt-template";
import { hasIncompletePrerequisites } from "./quest-prerequisites";
import { openRunPredicate } from "./run-state";
import { questAssignmentDisabledReason } from "./quest-eligibility";
import {
  CREW_LIBRARY_SEARCH,
  readCrewAssetSnapshots,
  type AssignmentContextSnapshot,
  type CrewAssetSnapshot,
} from "../crew-assignment";
import { getCrewAssetSnapshots } from "./crew-assets";

type Tx = ReturnType<typeof getDb>["sql"];
type Row = Record<string, unknown>;

const PREFLIGHT_MAX_ITEMS = 5;
const PREFLIGHT_MAX_BYTES = 32768;
const GENERALIST_CONTEXT_TEXT_LENGTH = 4000;

export { openRunPredicate };
const openRun = openRunPredicate;
const date = (value: unknown) =>
  value instanceof Date ? value.toISOString() : String(value);
const optionalString = (value: unknown) =>
  value == null ? null : String(value);
const optionalDate = (value: unknown) => (value == null ? null : date(value));
const conflict = (message: string): never => {
  throw new WorkspaceError(message, 409);
};
const missing = (message: string): never => {
  throw new WorkspaceError(message, 404);
};

const retryableStatus = (status: unknown) =>
  status === "failed" || status === "cancelled" || status === "blocked";

async function latestAttempt(tx: Tx, questId: string) {
  const [latest] = await tx`SELECT id FROM agent_runs
    WHERE quest_id=${questId} AND owner_key='local'
    ORDER BY created_at DESC,id DESC LIMIT 1`;
  return latest?.id;
}

const confirmedExecutionEvents = new Set([
  "queued",
  "execution_claimed",
  "run_started",
  "checkpoint",
  "approval_requested",
  "approval_approved",
  "harness_session_created",
  "harness_started",
  "harness_step",
  "harness_finished",
  "harness_cleanup_confirmed",
]);

function summary(row: Row): RunSummary {
  const scope = row.scope as RunScope;
  const harnessId = String(row.adapter_id);
  return {
    id: String(row.id),
    questId: String(row.quest_id),
    agentId: String(row.agent_id),
    agentName: String(row.agent_name),
    questTitle: scope.questTitle,
    previousRunId: row.previous_run_id ? String(row.previous_run_id) : null,
    harnessId,
    harnessName: getHarnessName(harnessId),
    simulated: harnessId === MOCK_HARNESS.id,
    model: optionalString(row.model),
    harnessVersion: optionalString(row.harness_version),
    nativeSessionId: optionalString(row.native_session_id),
    startedAt: optionalDate(row.started_at),
    finishedAt: optionalDate(row.finished_at),
    cancellationRequestedAt: optionalDate(row.cancellation_requested_at),
    scenario: row.scenario as RunSummary["scenario"],
    status: row.status as RunSummary["status"],
    reviewState: row.review_state as RunSummary["reviewState"],
    goal: scope.goal,
    error: row.error_message ? String(row.error_message) : null,
    version: Number(row.version),
    createdAt: date(row.created_at),
    updatedAt: date(row.updated_at),
  };
}

export async function workerIsAvailable(sql: Tx = getDb().sql) {
  const [row] = await sql`
    SELECT EXISTS (
      SELECT 1 FROM worker_heartbeat
      WHERE id=1 AND checked_at > now() - interval '12 seconds'
    ) AS available
  `;
  return row.available === true;
}

function scopedLibraryItems(
  sql: Tx,
  questId: string,
  projectId: string | null,
) {
  return sql`
    FROM content_items c
    WHERE c.owner_key='local' AND c.status='active' AND (
      EXISTS (SELECT 1 FROM quests q WHERE q.id=${questId} AND q.source_item_id=c.id)
      OR EXISTS (SELECT 1 FROM quest_library_items l WHERE l.quest_id=${questId} AND l.item_id=c.id)
      OR EXISTS (SELECT 1 FROM project_library_items l WHERE l.project_id=${projectId} AND l.item_id=c.id)
    )
  `;
}

async function scopeItems(
  sql: Tx,
  questId: string,
  projectId: string | null,
  selected?: string[],
): Promise<ScopeItem[]> {
  const ids = selected
    ? sql`AND c.id = ANY(${sql.array(selected, 2950)}::uuid[])`
    : sql``;
  const rows = await sql`
    SELECT c.id,c.version,c.title,c.body
    ${scopedLibraryItems(sql, questId, projectId)} ${ids}
    ORDER BY c.title,c.id
  `;
  return rows.map((row) => ({
    id: String(row.id),
    version: Number(row.version),
    title: String(row.title),
    body: String(row.body),
  }));
}

async function automaticGeneralistItems(
  sql: Tx,
  questId: string,
  projectId: string | null,
) {
  const rows = await sql`
    SELECT c.id,c.version,
      CASE
        WHEN EXISTS (
          SELECT 1 FROM quests q
          WHERE q.id=${questId} AND q.source_item_id=c.id
        ) THEN 0
        WHEN EXISTS (
          SELECT 1 FROM quest_library_items l
          WHERE l.quest_id=${questId} AND l.item_id=c.id
        ) THEN 1
        ELSE 2
      END AS source_priority
    ${scopedLibraryItems(sql, questId, projectId)}
    ORDER BY source_priority,c.title,c.id
    LIMIT ${PREFLIGHT_MAX_ITEMS + 1}
  `;
  return {
    items: rows.slice(0, PREFLIGHT_MAX_ITEMS).map((row) => ({
      id: String(row.id),
      version: Number(row.version),
    })),
    omitted: rows.length > PREFLIGHT_MAX_ITEMS,
  };
}

async function normalizeGeneralistAssignment(
  tx: Tx,
  locked: Awaited<ReturnType<typeof lockQuest>>,
  assignment: Assignment,
  priorRunId: string | null = null,
): Promise<Assignment> {
  if (assignment.agentId !== GENERALIST_AGENT_ID) return assignment;
  if (assignment.legacyGeneralistContext)
    conflict("Reload Momentum to review the automatically attached context.");
  const { items, omitted } = await automaticGeneralistItems(
    tx,
    String(locked.quest.id),
    locked.project ? locked.projectId : null,
  );
  const notices = omitted
    ? ["Only the five highest-priority linked Library sources were attached."]
    : [];
  const includePriorDraft =
    priorRunId && process.env.MOMENTUM_ENABLE_PRIOR_DRAFT_REVISION === "1";
  if (priorRunId && !includePriorDraft)
    notices.push("Previous draft input is disabled for this runner.");
  return {
    ...assignment,
    includeQuestNotes: true,
    context: { quest: true, project: true },
    items,
    capabilityIds: items.length
      ? ["write_draft", "read_library"]
      : ["write_draft"],
    ...(includePriorDraft ? { priorArtifactMode: "excerpt" as const } : {}),
    ...(notices.length ? { contextNotices: notices } : {}),
  };
}

async function assignmentAgents(sql: Tx) {
  const rows = await sql`
    SELECT a.id,a.name,a.version,a.default_harness_id,a.template_id,a.role,a.specialties,
      ARRAY(SELECT g.capability_id FROM agent_grants g WHERE g.agent_id=a.id AND g.enabled
        AND g.capability_id IN ('read_library','write_draft') ORDER BY g.capability_id) AS capabilities,
      ARRAY(SELECT DISTINCT aa.asset_runtime_key FROM crew_agent_assets aa
        WHERE aa.agent_id=a.id AND aa.asset_runtime_key IS NOT NULL ORDER BY aa.asset_runtime_key) AS runtime_keys
    FROM agents a WHERE a.owner_key='local' AND a.template_id NOT IN ('movement','opencode-generalist')
      AND a.enabled AND a.archived_at IS NULL
    ORDER BY a.name,a.id
  `;
  return rows.map((agent) => ({
    id: String(agent.id),
    name: String(agent.name),
    version: Number(agent.version),
    defaultHarnessId: String(agent.default_harness_id),
    capabilityIds: agent.capabilities as CapabilityId[],
    templateId: String(agent.template_id),
    role: String(agent.role),
    specialties: agent.specialties as string[],
    crewRuntimeKeys: agent.runtime_keys as string[],
  }));
}

function readyGeneralist(harness: HarnessOption | undefined) {
  const generalist = readGeneralistDescriptor(harness?.generalist);
  return harness?.available &&
    harness.id === OPENCODE_GO_HARNESS.id &&
    !harness.simulated &&
    generalist &&
    harness.model === generalist.model &&
    harness.version === generalist.version
    ? generalist
    : undefined;
}

async function assignmentOptions(
  sql: Tx,
  quest: Row,
): Promise<AssignmentOptions> {
  const parent = await questContext(sql, quest, false);
  const [agents, items, { workerAvailable, harnesses }, [eligibility]] =
    await Promise.all([
      assignmentAgents(sql),
      scopeItems(sql, String(quest.id), parent.projectId),
      getHarnessAvailability(sql),
      sql`SELECT (${questAssignmentDisabledReason(sql, "q")}) AS disabled_reason
          FROM quests q WHERE q.id=${String(quest.id)} AND q.owner_key='local'`,
    ]);
  const generalist = readyGeneralist(
    harnesses.find(({ id }) => id === OPENCODE_GO_HARNESS.id),
  );
  return {
    context: { quest: Boolean(parent.group), project: Boolean(parent.project) },
    quest: {
      id: String(quest.id),
      title: String(quest.title),
      version: Number(quest.version),
      notes: String(quest.notes),
    },
    agents: agents.map(
      ({
        id,
        name,
        version,
        defaultHarnessId,
        capabilityIds,
        crewRuntimeKeys,
      }) => ({
        id,
        name,
        version,
        defaultHarnessId,
        capabilityIds,
        crewRuntimeKeys,
      }),
    ),
    items,
    harnesses,
    ...(generalist ? { generalist } : {}),
    workerAvailable,
    priorDraftAvailable:
      process.env.MOMENTUM_ENABLE_PRIOR_DRAFT_REVISION === "1",
    ...(eligibility?.disabled_reason
      ? { disabledReason: String(eligibility.disabled_reason) }
      : !workerAvailable
        ? { disabledReason: "The simulation worker is unavailable." }
        : {}),
    ...(!generalist
      ? {
          unavailableReason: workerAvailable
            ? "The Generalist runner is unavailable."
            : "The agent worker is unavailable.",
        }
      : {}),
  };
}

export async function getQuestRuns(questId: string): Promise<QuestRuns | null> {
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const [quest] =
      await tx`SELECT * FROM quests WHERE id=${questId} AND owner_key='local'`;
    if (!quest) return null;
    const [rows, options] = await Promise.all([
      tx`SELECT r.*,a.name AS agent_name FROM agent_runs r JOIN agents a ON a.id=r.agent_id
        WHERE r.quest_id=${questId} AND r.owner_key='local' AND a.owner_key='local' ORDER BY r.created_at DESC,r.id DESC`,
      assignmentOptions(tx, quest),
    ]);
    return { runs: rows.map(summary), options };
  });
}

export async function getRunDetail(id: string): Promise<RunDetail | null> {
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const [run] = await tx`SELECT r.*,a.name AS agent_name,
      (q.status='ready' AND q.archived_at IS NULL AND btrim(COALESCE(q.blocked_reason,''))='' AND
        NOT EXISTS (
          SELECT 1 FROM quest_prerequisites qp
          JOIN quests prerequisite ON prerequisite.id=qp.prerequisite_quest_id
          WHERE qp.quest_id=q.id AND qp.owner_key='local' AND qp.removed_at IS NULL
            AND prerequisite.status <> 'done'
        ) AND
        (q.project_id IS NULL OR p.state IN ('idea','exploring','active'))) AS retry_target_ready
      FROM agent_runs r JOIN agents a ON a.id=r.agent_id
      JOIN quests q ON q.id=r.quest_id AND q.owner_key='local'
      LEFT JOIN projects p ON p.id=q.project_id AND p.owner_key='local'
      WHERE r.id=${id} AND a.owner_key='local' AND r.owner_key='local'`;
    if (!run) return null;
    const scope = run.scope as RunScope;
    const [output, comparison, [approval], workerAvailable] = await Promise.all(
      [
        readRunOutput(tx, id),
        run.previous_run_id ? readRunComparison(tx, id) : null,
        tx`SELECT id,action,target,status,created_at,decided_at FROM run_approvals WHERE run_id=${id}`,
        workerIsAvailable(tx),
      ],
    );
    const current = summary(run);
    let recovery: RunDetail["recovery"] = null;
    if (retryableStatus(current.status)) {
      const lastConfirmedEvent = output.events.findLast(({ type }) =>
        confirmedExecutionEvents.has(type),
      );
      const latest = current.questId
        ? await latestAttempt(tx, current.questId)
        : current.id;
      recovery = {
        lastConfirmedEvent: lastConfirmedEvent
          ? {
              type: lastConfirmedEvent.type,
              createdAt: lastConfirmedEvent.createdAt,
            }
          : null,
        stopReason:
          current.error ??
          (current.status === "cancelled"
            ? "The run was cancelled."
            : "The worker did not record a stop reason."),
        nextAction:
          run.cleanup_pending === true
            ? "wait_for_cleanup"
            : latest !== current.id || run.retry_target_ready !== true
              ? "open_quest"
              : workerAvailable
                ? "retry"
                : "wait_for_worker",
      };
    }
    const provenance = output.artifact
      ? deriveRunProvenance(output.artifact.body, scope)
      : null;
    if (provenance) {
      for (const source of provenance.sources) {
        const [current] = await tx`
          SELECT version,status FROM content_items
          WHERE id=${source.id} AND owner_key='local'
        `;
        if (!current) {
          source.currentStatus = "missing";
          source.currentVersion = null;
        } else {
          source.currentVersion = Number(current.version);
          source.currentStatus =
            current.status === "archived"
              ? "archived"
              : Number(current.version) === source.version
                ? "current"
                : "changed";
        }
      }
    }
    return {
      run: { ...current, scope },
      ...output,
      recovery,
      comparison,
      provenance,
      approval: approval
        ? {
            id: String(approval.id),
            action: String(approval.action),
            target: String(approval.target),
            status: approval.status as NonNullable<
              RunDetail["approval"]
            >["status"],
            createdAt: date(approval.created_at),
            decidedAt: approval.decided_at ? date(approval.decided_at) : null,
          }
        : null,
      workerAvailable,
    };
  });
}

export async function getCompanionRuns(agentId: string) {
  const { sql } = getDb();
  const rows =
    await sql`SELECT r.*,a.name AS agent_name FROM agent_runs r JOIN agents a ON a.id=r.agent_id
    WHERE a.id=${agentId} AND a.owner_key='local' AND r.owner_key='local' ORDER BY r.created_at DESC,r.id DESC LIMIT 30`;
  return rows.map(summary);
}

export async function getAssignmentQuests() {
  const { sql } = getDb();
  const { workerAvailable } = await getHarnessAvailability(sql);
  if (!workerAvailable) return [];
  const disabledReason = questAssignmentDisabledReason(sql, "q");
  const rows = await sql`SELECT q.id,q.title,q.version FROM quests q
    WHERE (${disabledReason}) IS NULL
    ORDER BY q.title,q.id`;
  return rows.map((row) => ({
    id: String(row.id),
    title: String(row.title),
    version: Number(row.version),
  }));
}

async function lockQuest(tx: Tx, id: string) {
  const [quest] =
    await tx`SELECT * FROM quests WHERE id=${id} AND owner_key='local' FOR UPDATE`;
  return questContext(tx, quest, true);
}

async function readQuest(tx: Tx, id: string) {
  const [quest] = await tx`
    SELECT * FROM quests WHERE id=${id} AND owner_key='local'
  `;
  return questContext(tx, quest, false);
}

async function questContext(tx: Tx, quest: Row | undefined, lock: boolean) {
  if (!quest) missing("Quest not found.");
  const currentQuest = quest as Row;
  const groupId = optionalString(currentQuest.quest_group_id);
  const [group] = groupId
    ? await tx`SELECT id,version,title,notes,project_id FROM quest_groups
        WHERE id=${groupId} AND owner_key='local' ${lock ? tx`FOR SHARE` : tx``}`
    : [];
  const projectId =
    optionalString(currentQuest.project_id) ??
    optionalString(group?.project_id);
  const [project] = projectId
    ? await tx`SELECT id,version,state,name,description,checkpoint_at,last_decision,next_action
        FROM projects WHERE id=${projectId} AND owner_key='local'
        ${lock ? tx`FOR UPDATE` : tx``}`
    : [];
  return {
    quest: currentQuest,
    projectId,
    group,
    project,
    state: project?.state as string | undefined,
    projectName: optionalString(project?.name),
  };
}

function assignmentContextSnapshot(
  { group, project }: Awaited<ReturnType<typeof questContext>>,
  selection: NonNullable<Assignment["context"]>,
): AssignmentContextSnapshot {
  return {
    version: 1,
    selection,
    ...(selection.quest && group
      ? {
          quest: {
            id: String(group.id),
            version: Number(group.version),
            title: String(group.title),
            notes: String(group.notes ?? ""),
          },
        }
      : {}),
    ...(selection.project && project
      ? {
          project: {
            id: String(project.id),
            version: Number(project.version),
            name: String(project.name),
            description: String(project.description ?? ""),
            checkpoint: project.checkpoint_at
              ? {
                  savedAt: date(project.checkpoint_at),
                  lastDecision: String(project.last_decision ?? ""),
                  nextAction: String(project.next_action ?? ""),
                }
              : null,
          },
        }
      : {}),
  };
}

function fitGeneralistContext(scope: RunScope) {
  const fields: {
    body: string;
    label: string;
    limit: number;
    set: (body: string) => void;
  }[] = [];
  function add(
    body: string | null,
    label: string,
    set: (value: string) => void,
    limit = GENERALIST_CONTEXT_TEXT_LENGTH,
  ) {
    if (!body) return;
    fields.push({ body, label, set, limit });
    set("");
  }
  add(scope.questNotes, "Task notes", (body) => (scope.questNotes = body));
  const { quest, project } = scope.assignmentContext ?? {};
  if (quest)
    add(quest.notes, "Parent quest notes", (body) => (quest.notes = body));
  if (project) {
    add(project.description, "Project description", (body) => {
      project.description = body;
    });
    const { checkpoint } = project;
    if (checkpoint) {
      add(checkpoint.lastDecision, "Checkpoint decision", (body) => {
        checkpoint.lastDecision = body;
      });
      add(checkpoint.nextAction, "Checkpoint next action", (body) => {
        checkpoint.nextAction = body;
      });
    }
  }
  const prior = scope.priorArtifact;
  if (prior) add(prior.body, "Previous draft", (body) => (prior.body = body));
  for (const [index, item] of scope.items.entries()) {
    add(
      item.body,
      `Library source ${index + 1}`,
      (body) => (item.body = body),
      GENERALIST_LIBRARY_EXCERPT_LENGTH,
    );
  }

  // Account for metadata, JSON escaping, and the maximum size of any notices.
  const notices = scope.contextNotices ?? [];
  const overflowNotice = (label: string) =>
    `${label} was shortened or omitted to fit the assignment limits.`;
  scope.contextNotices = [
    ...notices,
    ...fields.map(({ label }) => overflowNotice(label)),
  ];
  let remaining =
    PREFLIGHT_MAX_BYTES - Buffer.byteLength(JSON.stringify(scope));
  if (remaining < 0)
    throw new WorkspaceError(
      "The assignment metadata is too large. Shorten the goal or task delegation prompt and review again.",
      400,
    );
  for (const [index, field] of fields.entries()) {
    // Leave space for each attached context field, and reclaim unused space
    // from shorter fields for later ones.
    const budget = Math.floor(remaining / (fields.length - index));
    let end = 0;
    let characters = 0;
    let bytes = 0;
    for (const character of field.body) {
      const size = Buffer.byteLength(JSON.stringify(character)) - 2;
      if (characters === field.limit || bytes + size > budget) break;
      end += character.length;
      characters++;
      bytes += size;
    }
    field.set(field.body.slice(0, end));
    remaining -= bytes;
    if (end < field.body.length) notices.push(overflowNotice(field.label));
  }
  if (prior?.body) prior.end = prior.body.length;
  else if (prior) delete scope.priorArtifact;
  if (notices.length) scope.contextNotices = notices;
  else delete scope.contextNotices;
}

function assetError(
  assets: CrewAssetSnapshot[],
  harness: HarnessOption,
  includesLibrary: boolean,
) {
  for (const { name, runtimeKey } of assets) {
    if (!runtimeKey) continue;
    if (!harness.crewRuntimeKeys?.includes(runtimeKey))
      return `${name} is unavailable on ${harness.name}. Change the Crew loadout or runner.`;
    if (runtimeKey === CREW_LIBRARY_SEARCH && !includesLibrary)
      return "Add a linked Library source to use the equipped search tool.";
  }
  return null;
}

async function recordEvent(
  tx: Tx,
  id: string,
  type: string,
  payload: object = {},
  requestId: string | null = null,
) {
  await tx`INSERT INTO run_events (id,run_id,sequence,type,payload,request_id)
    SELECT ${crypto.randomUUID()},${id},COALESCE(MAX(sequence),0)+1,${type},${JSON.stringify(payload)}::text::jsonb,${requestId}
    FROM run_events WHERE run_id=${id}`;
}

async function changeLane(
  tx: Tx,
  locked: Awaited<ReturnType<typeof lockQuest>>,
  status: "ready" | "in_progress" | "done",
  event: string,
  runId: string,
) {
  await tx`UPDATE quests SET status=${status},version=version+1,updated_at=now() WHERE id=${String(locked.quest.id)}`;
  if (locked.projectId)
    await recordProjectEvent(tx, locked.projectId, event, {
      questId: locked.quest.id,
      title: locked.quest.title,
      runId,
    });
}

async function validateScope(
  tx: Tx,
  locked: Awaited<ReturnType<typeof lockQuest>>,
  assignment: Assignment,
  allowedLane: "ready" | "review",
  revisionNote?: string,
  lockAgent = true,
  priorRunId: string | null = null,
): Promise<{
  scope: RunScope;
  harness: HarnessOption;
  agent: {
    id: string;
    version: number;
    name: string;
    role: string;
    instructions: string;
    specialties: string[];
  };
  granted: CapabilityId[];
}> {
  const { quest, projectId, state } = locked;
  if (quest.archived_at != null)
    conflict("Restore the task before assigning or changing a simulation.");
  if (quest.version !== assignment.questVersion)
    conflict("The quest changed. Refresh the preview before assigning.");
  if (quest.status !== allowedLane || String(quest.blocked_reason ?? "").trim())
    conflict("The quest must be unblocked and in the expected lane.");
  if (
    allowedLane === "ready" &&
    (await hasIncompletePrerequisites(tx, String(quest.id)))
  )
    conflict(
      "Complete the quest’s prerequisites before starting a new simulation.",
    );
  if (projectId && (!state || !["idea", "exploring", "active"].includes(state)))
    conflict("Resume the project before starting a new simulation.");
  const { harnesses } = await getHarnessAvailability(tx);
  const harness = harnesses.find(({ id }) => id === assignment.harnessId);
  if (!harness?.available)
    return conflict("The selected runner is unavailable.");
  const isGeneralist = assignment.agentId === GENERALIST_AGENT_ID;
  const generalist = isGeneralist ? readyGeneralist(harness) : undefined;
  if (
    isGeneralist &&
    (!generalist ||
      assignment.scenario !== "draft" ||
      assignment.workflowPromptKey)
  )
    return conflict("The verified Generalist runner is unavailable.");
  if (assignment.scenario === "approval" && !harness.features.simulatedApproval)
    conflict("This runner does not support the demo approval scenario.");
  const [agent] = lockAgent
    ? await tx`SELECT id,version,enabled,name,role,instructions,specialties,template_id,archived_at FROM agents WHERE id=${assignment.agentId}
      AND owner_key='local' FOR UPDATE`
    : await tx`SELECT id,version,enabled,name,role,instructions,specialties,template_id,archived_at FROM agents WHERE id=${assignment.agentId}
      AND owner_key='local'`;
  if (!agent?.enabled || agent.archived_at || agent.template_id === "movement")
    conflict("Enable the companion before assigning a simulation.");
  if (agent.version !== assignment.agentVersion)
    conflict("The companion or its permissions changed. Refresh the preview.");
  const grants = (
    await tx`SELECT capability_id FROM agent_grants WHERE agent_id=${assignment.agentId} AND enabled ORDER BY capability_id`
  ).map((grant) => String(grant.capability_id));
  const selected = [...assignment.capabilityIds].sort() as CapabilityId[];
  const allowed = (id: string) =>
    allowsHarnessCapability(id, grants, selected, harness.capabilities);
  if (
    !allowed("write_draft") ||
    (assignment.items.length > 0 && !allowed("read_library")) ||
    selected.some((capability) => !allowed(capability)) ||
    (assignment.items.length === 0 && selected.includes("read_library"))
  )
    conflict(
      "The selected permissions do not match this simulation’s approved inputs and granted tools.",
    );
  const candidates = assignment.items.length
    ? await scopeItems(
        tx,
        String(quest.id),
        projectId,
        assignment.items.map(({ id }) => id),
      )
    : [];
  const items = assignment.items.map(({ id, version }) => {
    const item = candidates.find((candidate) => candidate.id === id);
    if (!item || item.version !== version)
      return conflict(
        "A selected Library item changed or left this scope. Refresh the preview.",
      );
    return item;
  });
  const crewAssets = generalist
    ? []
    : readCrewAssetSnapshots(
        await getCrewAssetSnapshots(assignment.agentId, tx),
      );
  if (!crewAssets) return conflict("The Crew loadout is invalid.");
  const assetProblem = assetError(crewAssets, harness, items.length > 0);
  if (assetProblem) return conflict(assetProblem);
  let priorArtifact: RunScope["priorArtifact"];
  const contextNotices = [...(assignment.contextNotices ?? [])];
  const mode = assignment.priorArtifactMode;
  if (mode && mode !== "omit") {
    if (!priorRunId || process.env.MOMENTUM_ENABLE_PRIOR_DRAFT_REVISION !== "1")
      conflict("Previous draft input is unavailable. Refresh the assignment.");
    const [artifact] = await tx`
      SELECT a.body,a.checksum,r.scope FROM run_artifacts a
      JOIN agent_runs r ON r.id=a.run_id
      WHERE a.run_id=${priorRunId!} AND r.quest_id=${String(quest.id)}
        AND r.owner_key='local' AND r.status='completed'
    `;
    if (!artifact) {
      if (!generalist) conflict("The previous draft is no longer available.");
      contextNotices.push("The previous draft is unavailable.");
    } else {
      const previousItems = (artifact.scope as RunScope | undefined)?.items;
      const fullBody = String(artifact.body);
      const checksum = createHash("sha256").update(fullBody).digest("hex");
      if (
        !Array.isArray(previousItems) ||
        previousItems.some(
          (previous) =>
            !items.some(
              (item) =>
                item.id === previous?.id &&
                (!generalist || item.version === previous.version),
            ),
        )
      ) {
        if (!generalist)
          conflict(
            "Select the previous draft’s Library sources or omit the draft.",
          );
        contextNotices.push(
          "The previous draft was omitted because its Library sources changed or are no longer attached.",
        );
      } else if (checksum !== artifact.checksum) {
        if (!generalist) conflict("The previous draft could not be verified.");
        contextNotices.push("The previous draft could not be verified.");
      } else if (fullBody || !generalist) {
        const body =
          !generalist && mode === "excerpt"
            ? Array.from(fullBody).slice(0, 4_000).join("")
            : fullBody;
        priorArtifact = {
          runId: priorRunId!,
          checksum,
          body,
          end: mode === "excerpt" ? body.length : null,
        };
      } else {
        contextNotices.push("The previous draft contains no text.");
      }
    }
  }
  const promptKey =
    assignment.workflowPromptKey ?? workflowPromptKeyForRun({ kind: "quest" });
  // Simulated quest assignments retain the historical lightweight scope, but
  // product-workflow suggestions still need the exact prompt snapshot for
  // provenance even when the mock adapter is used.
  const workflowPrompt =
    harness.simulated && promptKey === "quest-assignment"
      ? null
      : await getWorkflowPrompt(
          promptKey,
          generalist ? null : String(agent.id),
          tx,
        );
  const contextSnapshot = assignment.context
    ? assignmentContextSnapshot(locked, assignment.context)
    : undefined;
  const scope: RunScope = {
    goal: assignment.goal,
    questTitle: String(quest.title),
    questNotes: assignment.includeQuestNotes ? String(quest.notes) : null,
    ...(contextSnapshot ? { assignmentContext: contextSnapshot } : {}),
    ...(crewAssets.length ? { crewAssets } : {}),
    ...(generalist ? { generalist } : {}),
    ...(contextNotices.length ? { contextNotices } : {}),
    items,
    capabilityIds: selected,
    companion: {
      name: String(agent.name),
      role: String(agent.role),
      instructions: String(agent.instructions),
      specialties: agent.specialties as string[],
    },
    ...(workflowPrompt?.key === "quest-assignment"
      ? {
          assignmentPrompt: {
            body: workflowPrompt.body,
            version: workflowPrompt.version,
          },
        }
      : {}),
    ...(workflowPrompt ? { workflowPrompt } : {}),
    ...(revisionNote ? { revisionNote } : {}),
    ...(priorArtifact ? { priorArtifact } : {}),
  };
  if (generalist) fitGeneralistContext(scope);
  if (Buffer.byteLength(JSON.stringify(scope), "utf8") > PREFLIGHT_MAX_BYTES)
    throw new WorkspaceError(
      "Select a smaller set of inputs. A simulation can include up to 32 KiB of approved content.",
      400,
    );
  return {
    scope,
    harness,
    agent: {
      id: String(agent.id),
      version: Number(agent.version),
      name: String(agent.name),
      role: String(agent.role),
      instructions: String(agent.instructions),
      specialties: agent.specialties as string[],
    },
    granted: grants as CapabilityId[],
  };
}

function preflightFingerprint(value: Omit<RunPreflight, "fingerprint">) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function permissionReason(
  id: CapabilityId,
  requested: boolean,
  granted: boolean,
  supported: boolean,
  effective: boolean,
) {
  const definition = capabilityDefinition(id)!;
  if (!requested) return capabilityReason(definition, false, false);
  if (!granted) return "Not granted to this companion.";
  if (!supported) return "Unavailable in the selected runner.";
  if (!effective) return "Denied by the runner policy.";
  return capabilityReason(definition, true, true);
}

type ScopeEvaluation = Awaited<ReturnType<typeof validateScope>>;

function buildPreflight(
  locked: Awaited<ReturnType<typeof readQuest>>,
  assignment: Assignment,
  action: PreflightRequest["action"],
  evaluated: ScopeEvaluation,
): RunPreflight {
  const selected = evaluated.scope.capabilityIds;
  const granted = evaluated.granted;
  // Keep only the published descriptor fields. Worker heartbeats may carry
  // future diagnostics, but those must not make an accepted fingerprint drift.
  const harness = {
    id: evaluated.harness.id,
    name: evaluated.harness.name,
    simulated: evaluated.harness.simulated,
    capabilities: [...evaluated.harness.capabilities].sort(),
    features: evaluated.harness.features,
    available: evaluated.harness.available,
    ...(evaluated.harness.reason ? { reason: evaluated.harness.reason } : {}),
    ...(evaluated.harness.model ? { model: evaluated.harness.model } : {}),
    ...(evaluated.harness.version
      ? { version: evaluated.harness.version }
      : {}),
    ...(evaluated.scope.generalist
      ? { generalist: evaluated.scope.generalist }
      : {}),
    ...(!evaluated.scope.generalist && evaluated.harness.crewRuntimeKeys?.length
      ? { crewRuntimeKeys: [...evaluated.harness.crewRuntimeKeys].sort() }
      : {}),
  } satisfies HarnessOption;
  const supported = harness.capabilities;
  const capabilities = CAPABILITIES.map((definition) => {
    const requested = selected.includes(definition.id);
    const isGranted = granted.includes(definition.id);
    const isSupported = supported.includes(definition.id);
    const effective = allowsHarnessCapability(
      definition.id,
      granted,
      selected,
      supported,
    );
    return {
      id: definition.id,
      label: definition.label,
      requested,
      granted: isGranted,
      supported: isSupported,
      effective,
      approvalRequired: definition.approvalRequired,
      reason: permissionReason(
        definition.id,
        requested,
        isGranted,
        isSupported,
        effective,
      ),
    };
  });
  const scope = evaluated.scope;
  const estimatedBytes = Buffer.byteLength(JSON.stringify(scope), "utf8");
  const approvalCapabilities = selected.filter(
    (id) => capabilityDefinition(id)?.approvalRequired,
  );
  const preflightWithoutFingerprint = {
    action,
    quest: {
      id: String(locked.quest.id),
      title: String(locked.quest.title),
      version: Number(locked.quest.version),
      notes: scope.questNotes ?? "",
    },
    companion: {
      ...evaluated.agent,
      equippedCapabilities: granted,
    },
    sources: scope.items,
    permissions: {
      selected,
      granted,
      effective: capabilities
        .filter(({ effective }) => effective)
        .map(({ id }) => id),
      capabilities,
    },
    harness,
    adapter: {
      features: harness.features,
      model: harness.model ?? null,
      version: harness.version ?? null,
    },
    limits: {
      maxItems: PREFLIGHT_MAX_ITEMS,
      maxBytes: PREFLIGHT_MAX_BYTES,
      estimatedBytes,
    },
    approvals: {
      required: assignment.scenario === "approval",
      capabilities: approvalCapabilities,
      scenario: assignment.scenario === "approval",
    },
    ...(scope.contextNotices?.length
      ? { contextNotices: scope.contextNotices }
      : {}),
    scope,
  } satisfies Omit<RunPreflight, "fingerprint">;
  return {
    ...preflightWithoutFingerprint,
    fingerprint: preflightFingerprint(preflightWithoutFingerprint),
  };
}

function acceptedPreflight(
  preflight: RunPreflight,
  assignment: Assignment,
  previousRunId: string | null,
): AcceptedPreflight {
  return {
    fingerprint: preflight.fingerprint,
    action: preflight.action.action,
    questVersion: preflight.quest.version,
    agentId: preflight.companion.id,
    agentVersion: preflight.companion.version,
    harnessId: preflight.harness.id,
    model: preflight.adapter.model,
    harnessVersion: preflight.adapter.version,
    harnessFeatures: preflight.harness.features,
    equippedCapabilityIds: preflight.companion.equippedCapabilities,
    limits: preflight.limits,
    scenario: assignment.scenario,
    includeQuestNotes: assignment.includeQuestNotes,
    previousRunId,
  };
}

function requireFreshPreflight(
  assignment: Assignment,
  preflight: RunPreflight,
) {
  if (
    !assignment.preflightFingerprint ||
    assignment.preflightFingerprint !== preflight.fingerprint
  )
    conflict("Review the current assignment before starting the run.");
}

export async function getRunPreflight(
  questId: string,
  request: PreflightRequest,
): Promise<RunPreflight> {
  return (await prepareRunPreflight(questId, request)).preflight;
}

async function readAutoFit(
  tx: Tx,
  locked: Awaited<ReturnType<typeof readQuest>>,
  goal: string,
  expectedMode?: AutoPreflightRequest["executionMode"],
  includeLibrary = false,
) {
  const { quest, projectId, projectName } = locked;
  const [agents, { harnesses, workerAvailable }, items] = await Promise.all([
    assignmentAgents(tx),
    getHarnessAvailability(tx),
    tx`SELECT c.title,c.tags ${scopedLibraryItems(tx, String(quest.id), projectId)}
        ORDER BY c.title,c.id LIMIT 50`,
  ]);
  const eligibleAgents = agents.filter((agent) =>
    includeLibrary
      ? agent.capabilityIds.includes("read_library") &&
        draftHarness(agent, harnesses)?.capabilities.includes("read_library")
      : !agent.crewRuntimeKeys.includes(CREW_LIBRARY_SEARCH),
  );
  const mode = workerAvailable
    ? autoAssignmentMode(eligibleAgents, harnesses)
    : null;
  if (!mode) conflict("No available companion can write a draft.");
  if (expectedMode && mode !== expectedMode)
    conflict(
      "Available runners changed. Check the assignment and start again.",
    );
  const candidates = eligibleAgents.filter((agent) => {
    const harness = draftHarness(agent, harnesses);
    return (
      harness &&
      harness.simulated === (mode === "simulated") &&
      (!includeLibrary || harness.capabilities.includes("read_library"))
    );
  });
  const context = {
    task: [goal, quest.title].join(" "),
    notes: String(quest.notes ?? ""),
    related: [
      projectName,
      locked.group?.title,
      ...items.flatMap(({ title, tags }) => [title, ...(tags as string[])]),
    ].join(" "),
  };
  // Reviewed outcomes may influence Auto only after an explicit owner opt-in.
  // Keep the influence a final tie-breaker after eligibility and context fit.
  const [preference] = await tx`
    SELECT payload
    FROM product_workflows
    WHERE owner_key='local' AND workflow_kind='outcomes' AND status='recorded'
    ORDER BY updated_at DESC, id DESC
    LIMIT 1
  `;
  const optedIn = preference?.payload?.useForAuto === true;
  const outcomeScores = new Map<string, number>();
  if (optedIn) {
    const scores = await tx`
      SELECT agent_id, count(*)::int AS score
      FROM agent_runs
      WHERE owner_key='local' AND run_kind='quest'
        AND agent_id IS NOT NULL AND review_state='accepted'
      GROUP BY agent_id
    `;
    for (const row of scores)
      outcomeScores.set(String(row.agent_id), Number(row.score));
  }
  const companion = bestCompanion(candidates, context, outcomeScores);
  if (!companion) return conflict("No available companion can write a draft.");
  return { companion };
}

async function resolveAutoAssignment(
  tx: Tx,
  locked: Awaited<ReturnType<typeof readQuest>>,
  request: AutoPreflightRequest,
): Promise<Assignment> {
  const { companion } = await readAutoFit(
    tx,
    locked,
    request.goal,
    request.executionMode,
    Boolean(request.items?.length),
  );
  return {
    requestId: request.requestId,
    questVersion: request.questVersion,
    goal: request.goal,
    agentId: companion.id,
    agentVersion: companion.version,
    harnessId: companion.defaultHarnessId,
    includeQuestNotes: request.includeQuestNotes ?? false,
    ...(request.context ? { context: request.context } : {}),
    items: request.items ?? [],
    capabilityIds: request.items?.length
      ? ["write_draft", "read_library"]
      : ["write_draft"],
    scenario: "draft",
    ...(request.workflowPromptKey
      ? { workflowPromptKey: request.workflowPromptKey }
      : {}),
  };
}

export async function prepareRunPreflight(
  questId: string,
  request: PreflightRequest | AutoPreflightRequest,
) {
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const locked = await readQuest(tx, questId);
    const action =
      "selection" in request ? { action: "assign" as const } : request.action;
    if (action.action === "assign") {
      const [open] = await tx`
        SELECT id FROM agent_runs WHERE quest_id=${questId} AND ${openRun(tx)}
      `;
      if (open)
        conflict("Resolve the current simulation before assigning another.");
    } else {
      const [run] = await tx`
        SELECT id,status,review_state,version,cleanup_pending
        FROM agent_runs
        WHERE id=${action.runId!} AND quest_id=${questId} AND owner_key='local'
      `;
      if (!run) missing("Simulation not found.");
      if (Number(run.version) !== action.version)
        conflict(
          "The simulation advanced. Review its current state and try again.",
        );
      const revision = action.action === "revise";
      const valid = revision
        ? run.status === "completed" && run.review_state === "pending"
        : retryableStatus(run.status);
      if (!valid)
        conflict(
          "This simulation is outside the state required for that action.",
        );
      if (!revision) {
        if (run.cleanup_pending)
          conflict("Wait for runner cleanup before retrying this run.");
        if ((await latestAttempt(tx, questId)) !== action.runId)
          conflict("Retry from the latest attempt.");
      }
    }
    const rawAssignment =
      "selection" in request
        ? await resolveAutoAssignment(tx, locked, request)
        : request.assignment;
    const assignment = await normalizeGeneralistAssignment(
      tx,
      locked,
      rawAssignment,
      action.action === "revise" ? action.runId! : null,
    );
    const evaluated = await validateScope(
      tx,
      locked,
      assignment,
      action.action === "revise" ? "review" : "ready",
      action.note,
      false,
      action.action === "revise" ? action.runId! : null,
    );
    return {
      preflight: buildPreflight(locked, assignment, action, evaluated),
      assignment,
    };
  });
}

function assignmentReplayInput(assignment: Assignment) {
  const { requestId, capabilityIds, legacyGeneralistContext, ...inputs } =
    assignment;
  // Manual requests keep the same identity that was persisted before this change.
  return {
    ...inputs,
    ...(assignment.agentId === GENERALIST_AGENT_ID && !legacyGeneralistContext
      ? { contextMode: "automatic" }
      : {}),
    requestId,
    capabilityIds: [...capabilityIds].sort(),
  };
}

function replayFingerprint(input: object) {
  return createHash("sha256")
    .update("momentum:quest-run-request:v1\0")
    .update(canonicalJson(input))
    .digest("hex");
}

async function enqueue(
  tx: Tx,
  locked: Awaited<ReturnType<typeof lockQuest>>,
  assignment: Assignment,
  evaluated: ScopeEvaluation,
  previous: string | null,
  preflight: RunPreflight,
  requestFingerprint?: string,
) {
  await requireRunQueueSlot(tx);
  const id = crypto.randomUUID();
  const scope = {
    ...evaluated.scope,
    acceptedPreflight: acceptedPreflight(preflight, assignment, previous),
  } satisfies RunScope;
  const harness = evaluated.harness;
  await tx`INSERT INTO agent_runs(id,quest_id,agent_id,request_id,previous_run_id,scenario,scope,status,adapter_id,model,harness_version)
    VALUES(${id},${String(locked.quest.id)},${assignment.agentId},${assignment.requestId},${previous},
      ${assignment.scenario},${JSON.stringify(scope)}::text::jsonb,'queued',${harness.id},${harness.model ?? null},${harness.version ?? null})`;
  await recordEvent(tx, id, "queued", {
    previousRunId: previous,
    harnessId: harness.id,
    ...(requestFingerprint ? { requestFingerprint } : {}),
  });
  await changeLane(
    tx,
    locked,
    "in_progress",
    harness.simulated ? "simulation_queued" : "run_queued",
    id,
  );
  return { id };
}

export async function assignSimulation(
  questId: string,
  assignment: Assignment,
) {
  const requestFingerprint = replayFingerprint({
    action: "assign",
    questId,
    assignment: assignmentReplayInput(assignment),
  });
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${assignment.requestId},131))`;
    const [replay] = await tx`
      SELECT r.id, r.quest_id, r.agent_id, r.previous_run_id, r.adapter_id,
        e.payload->>'requestFingerprint' AS request_fingerprint
      FROM agent_runs r LEFT JOIN run_events e
        ON e.run_id=r.id AND e.sequence=1 AND e.type='queued'
      WHERE r.request_id=${assignment.requestId} AND r.owner_key='local'`;
    if (replay) {
      if (
        replay.quest_id !== questId ||
        replay.agent_id !== assignment.agentId ||
        replay.adapter_id !== assignment.harnessId ||
        replay.previous_run_id ||
        (replay.request_fingerprint &&
          replay.request_fingerprint !== requestFingerprint)
      )
        conflict("This request ID belongs to another assignment.");
      return { run: { id: String(replay.id) }, created: false };
    }
    const locked = await lockQuest(tx, questId);
    const [open] =
      await tx`SELECT id FROM agent_runs WHERE quest_id=${questId} AND ${openRun(tx)}`;
    if (open)
      conflict("Resolve the current simulation before assigning another.");
    const normalized = await normalizeGeneralistAssignment(
      tx,
      locked,
      assignment,
    );
    const evaluated = await validateScope(tx, locked, normalized, "ready");
    const preflight = buildPreflight(
      locked,
      normalized,
      { action: "assign" },
      evaluated,
    );
    requireFreshPreflight(normalized, preflight);
    return {
      run: await enqueue(
        tx,
        locked,
        normalized,
        evaluated,
        null,
        preflight,
        requestFingerprint,
      ),
      created: true,
    };
  });
}

type Command = ReturnType<typeof readRunCommand>;

export async function commandSimulation(id: string, input: Command) {
  const { assignment, approvalId, note, ...command } = input;
  const requestFingerprint = replayFingerprint({
    id,
    ...command,
    approvalId: approvalId ?? null,
    note: note ?? null,
    assignment: assignment ? assignmentReplayInput(assignment) : null,
  });
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${input.requestId},131))`;
    const [replay] =
      await tx`SELECT run_id,payload FROM run_events WHERE request_id=${input.requestId}`;
    if (replay) {
      const payload = replay.payload as {
        command?: string;
        resultRunId?: string;
        requestFingerprint?: string;
      };
      if (
        replay.run_id !== id ||
        payload.command !== input.action ||
        (payload.requestFingerprint &&
          payload.requestFingerprint !== requestFingerprint)
      )
        conflict("This request ID belongs to a different decision.");
      return { id: payload.resultRunId ?? id };
    }
    const [pointer] =
      await tx`SELECT quest_id FROM agent_runs WHERE id=${id} AND owner_key='local' AND run_kind='quest'`;
    if (!pointer) missing("Simulation not found.");
    const locked = await lockQuest(tx, String(pointer.quest_id));
    if (locked.quest.archived_at != null)
      conflict("Restore the task before changing its simulation.");
    const [run] = await tx`SELECT * FROM agent_runs WHERE id=${id} FOR UPDATE`;
    if (run.version !== input.version)
      conflict(
        "The simulation advanced. Review its current state and try again.",
      );
    const pending =
      run.status === "completed" && run.review_state === "pending";
    const executing = ["queued", "running", "awaiting_approval"].includes(
      String(run.status),
    );
    const prefix = run.adapter_id === MOCK_HARNESS.id ? "simulation" : "run";
    const data = {
      command: input.action,
      requestFingerprint,
      ...(input.note ? { note: input.note } : {}),
    };

    if (input.action === "revise" || input.action === "retry") {
      const revision = input.action === "revise";
      if (revision ? !pending : !retryableStatus(run.status))
        conflict(
          "This simulation is outside the state required for that action.",
        );
      if (!revision) {
        if (run.cleanup_pending)
          conflict("Wait for runner cleanup before retrying this run.");
        if ((await latestAttempt(tx, String(locked.quest.id))) !== id)
          conflict("Retry from the latest attempt.");
      }
      const assignment = await normalizeGeneralistAssignment(
        tx,
        locked,
        input.assignment!,
        revision ? id : null,
      );
      const evaluated = await validateScope(
        tx,
        locked,
        assignment,
        revision ? "review" : "ready",
        input.note,
        true,
        revision ? id : null,
      );
      const preflight = buildPreflight(
        locked,
        assignment,
        {
          action: input.action,
          runId: id,
          version: input.version,
          ...(input.note ? { note: input.note } : {}),
        },
        evaluated,
      );
      requireFreshPreflight(assignment, preflight);
      if (revision)
        await tx`UPDATE agent_runs SET review_state='changes_requested',updated_at=now(),version=version+1 WHERE id=${id}`;
      else
        await tx`UPDATE agent_runs SET updated_at=now(),version=version+1 WHERE id=${id}`;
      const result = await enqueue(
        tx,
        locked,
        assignment,
        evaluated,
        id,
        preflight,
      );
      await recordEvent(
        tx,
        id,
        revision ? "changes_requested" : "retry_requested",
        { ...data, resultRunId: result.id },
        input.requestId,
      );
      return result;
    }

    if (input.action === "approve" || input.action === "deny") {
      if (run.status !== "awaiting_approval")
        conflict("This simulation no longer has a pending approval.");
      const [approval] =
        await tx`SELECT id FROM run_approvals WHERE run_id=${id} AND id=${input.approvalId!} AND status='pending'`;
      if (!approval) conflict("This approval has already been resolved.");
      const approved = input.action === "approve";
      await tx`UPDATE run_approvals SET status=${approved ? "approved" : "denied"},decided_at=now()
        WHERE id=${approval.id}`;
      await tx`UPDATE agent_runs SET status=${approved ? "queued" : "cancelled"},updated_at=now(),
        next_step_at=now(),version=version+1 WHERE id=${id}`;
      if (!approved)
        await changeLane(tx, locked, "ready", "simulation_cancelled", id);
      await recordEvent(
        tx,
        id,
        approved ? "approval_approved" : "approval_denied",
        { ...data, approvalId: input.approvalId },
        input.requestId,
      );
      return { id };
    }

    if (input.action === "cancel") {
      if (!executing) conflict("Only an open simulation can be cancelled.");
      if (run.adapter_id !== MOCK_HARNESS.id && run.status === "running") {
        if (run.cancellation_requested_at)
          conflict("Cancellation is already pending.");
        await tx`UPDATE agent_runs SET cancellation_requested_at=now(),updated_at=now(),version=version+1 WHERE id=${id}`;
        await recordEvent(
          tx,
          id,
          "cancellation_requested",
          data,
          input.requestId,
        );
        return { id };
      }
      await tx`UPDATE run_approvals SET status='cancelled',decided_at=now() WHERE run_id=${id} AND status='pending'`;
      await tx`UPDATE agent_runs SET status='cancelled',finished_at=now(),updated_at=now(),version=version+1 WHERE id=${id}`;
      await changeLane(tx, locked, "ready", prefix + "_cancelled", id);
      await recordEvent(tx, id, "cancelled", data, input.requestId);
      return { id };
    }

    if (!pending || locked.quest.status !== "review")
      conflict("Only a completed simulation awaiting review can be decided.");
    if (input.action === "accept") {
      const [artifact] =
        await tx`SELECT run_id FROM run_artifacts WHERE run_id=${id}`;
      if (!artifact) conflict("This simulation has no saved result to accept.");
    }
    const accepted = input.action === "accept";
    await tx`UPDATE agent_runs SET review_state=${accepted ? "accepted" : "discarded"},updated_at=now(),version=version+1 WHERE id=${id}`;
    await changeLane(
      tx,
      locked,
      accepted ? "done" : "ready",
      prefix + (accepted ? "_accepted" : "_discarded"),
      id,
    );
    await recordEvent(
      tx,
      id,
      accepted ? "accepted" : "discarded",
      data,
      input.requestId,
    );
    return { id };
  });
}
