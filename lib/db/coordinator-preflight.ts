import type { getDb } from "./client";
import {
  canonicalQuestSourceProjection,
  coordinatorEditPayloadChecksum,
  coordinatorProposalChecksum,
  coordinatorSelectionFingerprint,
  coordinatorSourceChecksum,
  selectionDescriptor,
  validateCoordinatorProposal,
  type CoordinatorMilestonePayload,
  type CoordinatorPrerequisitePayload,
  type CoordinatorProposal,
  type CoordinatorQuestPayload,
  type CoordinatorSelectionDescriptor,
  type CoordinatorSourceRef,
  // @ts-expect-error Node's strip-only test runner needs the explicit source extension.
} from "../coordinator-codec.ts";

type Tx = ReturnType<typeof getDb>["sql"];
type Row = Record<string, unknown>;

export type CoordinatorPreflightReason =
  | "missing"
  | "archived"
  | "foreign"
  | "stale_version"
  | "stale_checksum"
  | "unresolved_reference"
  | "invalid_selection";

export class CoordinatorPreflightError extends Error {
  readonly reason: CoordinatorPreflightReason;

  constructor(
    message: string,
    reason: CoordinatorPreflightReason = "invalid_selection",
  ) {
    super(message);
    this.name = "CoordinatorPreflightError";
    this.reason = reason;
  }
}

export type CoordinatorPreflightInput = {
  runId: string;
  proposalVersion: number;
  immutableArtifactChecksum: string;
  proposal: unknown;
  selection: unknown;
  selectionFingerprint: string;
  /** Effective edited proposal checksum; immutableArtifactChecksum remains the base artifact identity. */
  proposalChecksum?: string;
};

export type CoordinatorPreflight = {
  runId: string;
  proposalVersion: number;
  immutableArtifactChecksum: string;
  selectionFingerprint: string;
  selection: CoordinatorSelectionDescriptor;
  proposal: CoordinatorProposal;
  sources: Array<{
    ref: CoordinatorSourceRef;
    title: string;
    body: string;
    projectId?: string | null;
  }>;
  externalReferences: string[];
  lockOrder: {
    sources: string[];
    projects: string[];
    quests: string[];
    milestones: string[];
  };
  destination: { id: "mock"; available: true };
};

const conflict = (
  reason: CoordinatorPreflightReason,
  message: string,
): never => {
  throw new CoordinatorPreflightError(message, reason);
};

function codeUnitCompare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sorted(values: Iterable<string>) {
  return [...new Set(values)].sort(codeUnitCompare);
}

function editIndex(proposal: CoordinatorProposal) {
  return new Map(
    [
      ...proposal.projectEdits,
      ...proposal.questEdits,
      ...proposal.prerequisiteEdits,
    ].map((edit) => [edit.itemId, edit] as const),
  );
}

export function rebuildCoordinatorSelection(
  proposal: CoordinatorProposal,
  input: CoordinatorPreflightInput,
  artifactChecksum: string,
) {
  const supplied = selectionDescriptor(input.selection);
  if (
    supplied.runId !== input.runId ||
    supplied.proposalVersion !== input.proposalVersion ||
    supplied.immutableArtifactChecksum !== artifactChecksum
  )
    conflict(
      "invalid_selection",
      "The coordinator selection does not match the immutable proposal.",
    );
  const edits = editIndex(proposal);
  const items = supplied.items.map((item) => {
    const edit = edits.get(item.itemId);
    if (edit === undefined)
      return conflict(
        "invalid_selection",
        "The coordinator selection contains an unknown item.",
      );
    if (
      edit.kind !== item.kind ||
      edit.targetId !== item.targetId ||
      edit.expectedVersion !== item.expectedVersion ||
      coordinatorEditPayloadChecksum(edit) !== item.payloadChecksum
    )
      conflict(
        "invalid_selection",
        `The coordinator selection is stale for item ${item.itemId}.`,
      );
    return item;
  });
  const rebuilt = selectionDescriptor({
    runId: input.runId,
    proposalVersion: input.proposalVersion,
    immutableArtifactChecksum: artifactChecksum,
    items,
  });
  const fingerprint = coordinatorSelectionFingerprint(rebuilt);
  if (fingerprint !== input.selectionFingerprint)
    conflict(
      "invalid_selection",
      "The coordinator selection fingerprint does not match the checked proposal.",
    );
  return { selection: rebuilt, fingerprint };
}

async function sourceRow(tx: Tx, ref: CoordinatorSourceRef) {
  if (ref.kind === "library") {
    const [row] = await tx`
      SELECT id,owner_key,version,status,title,body
      FROM content_items WHERE id=${ref.id} AND kind <> 'Review'
    `;
    if (!row) conflict("missing", `Coordinator source ${ref.id} is missing.`);
    if (String(row.owner_key) !== "local")
      conflict(
        "foreign",
        `Coordinator source ${ref.id} belongs to another owner.`,
      );
    if (String(row.status) !== "active")
      conflict("archived", `Coordinator source ${ref.id} is archived.`);
    const body = String(row.body);
    const version = Number(row.version);
    if (version !== ref.version)
      conflict(
        "stale_version",
        `Coordinator source ${ref.id} has changed version.`,
      );
    if (coordinatorSourceChecksum("library", body) !== ref.checksum)
      conflict(
        "stale_checksum",
        `Coordinator source ${ref.id} has changed checksum.`,
      );
    return { ref, title: String(row.title), body };
  }

  if (ref.kind === "project_checkpoint") {
    const [row] = await tx`
      SELECT id,owner_key,version,name,state,last_decision,next_action,checkpoint_at
      FROM projects WHERE id=${ref.id}
    `;
    if (!row) conflict("missing", `Coordinator project ${ref.id} is missing.`);
    if (String(row.owner_key) !== "local")
      conflict(
        "foreign",
        `Coordinator project ${ref.id} belongs to another owner.`,
      );
    if (String(row.state) === "archived")
      conflict("archived", `Coordinator project ${ref.id} is archived.`);
    const lastDecision = String(row.last_decision ?? "").trim();
    const nextAction = String(row.next_action ?? "").trim();
    if (row.checkpoint_at == null || (!lastDecision && !nextAction))
      conflict("missing", `Coordinator project ${ref.id} has no checkpoint.`);
    const body = [
      `Decision: ${lastDecision || "Not recorded."}`,
      `Next action: ${nextAction || "Not recorded."}`,
    ].join("\n");
    if (Number(row.version) !== ref.version)
      conflict(
        "stale_version",
        `Coordinator project ${ref.id} has changed version.`,
      );
    if (coordinatorSourceChecksum("project_checkpoint", body) !== ref.checksum)
      conflict(
        "stale_checksum",
        `Coordinator project ${ref.id} checkpoint changed.`,
      );
    return { ref, title: `${String(row.name)} checkpoint`, body };
  }

  const [row] = await tx`
    SELECT q.id,q.owner_key,q.version,q.project_id,q.title,q.notes,q.estimate_minutes,
      q.status,q.blocked_reason,q.parent_quest_id,q.milestone_id,q.archived_at,
      p.owner_key AS project_owner_key,p.state AS project_state
    FROM quests q LEFT JOIN projects p ON p.id=q.project_id
    WHERE q.id=${ref.id}
  `;
  if (!row) conflict("missing", `Coordinator quest ${ref.id} is missing.`);
  if (
    String(row.owner_key) !== "local" ||
    (row.project_id && String(row.project_owner_key) !== "local")
  )
    conflict(
      "foreign",
      `Coordinator quest ${ref.id} belongs to another owner.`,
    );
  if (String(row.project_state) === "archived")
    conflict(
      "archived",
      `Coordinator quest ${ref.id} belongs to an archived project.`,
    );
  if (row.archived_at != null)
    conflict("archived", `Coordinator quest ${ref.id} is archived.`);
  const projection = canonicalQuestSourceProjection({
    kind: "quest",
    id: String(row.id),
    version: Number(row.version),
    projectId: row.project_id == null ? null : String(row.project_id),
    title: String(row.title),
    notes: String(row.notes ?? ""),
    estimateMinutes:
      row.estimate_minutes == null ? null : Number(row.estimate_minutes),
    status: String(row.status) as "ready" | "in_progress" | "review" | "done",
    blockedReason:
      row.blocked_reason == null ? null : String(row.blocked_reason),
    parentQuestId:
      row.parent_quest_id == null ? null : String(row.parent_quest_id),
    milestoneId: row.milestone_id == null ? null : String(row.milestone_id),
  });
  if (projection.version !== ref.version)
    conflict(
      "stale_version",
      `Coordinator quest ${ref.id} has changed version.`,
    );
  if (coordinatorSourceChecksum("quest", projection) !== ref.checksum)
    conflict(
      "stale_checksum",
      `Coordinator quest ${ref.id} has changed checksum.`,
    );
  return {
    ref,
    title: projection.title,
    body: JSON.stringify(projection),
    projectId: projection.projectId,
  };
}

type Endpoint = {
  id: string;
  ownerKey: string;
  projectId: string | null;
  state?: string;
};

async function endpoint(
  tx: Tx,
  kind: "project" | "quest" | "milestone",
  id: string,
): Promise<Endpoint> {
  const rows =
    kind === "project"
      ? await tx`SELECT id,owner_key,state FROM projects WHERE id=${id}`
      : kind === "quest"
        ? await tx`SELECT q.id,q.owner_key,q.project_id,q.archived_at,p.owner_key AS project_owner_key,p.state FROM quests q LEFT JOIN projects p ON p.id=q.project_id WHERE q.id=${id}`
        : await tx`SELECT m.id,m.owner_key,m.project_id,p.owner_key AS project_owner_key,p.state FROM project_milestones m LEFT JOIN projects p ON p.id=m.project_id WHERE m.id=${id}`;
  const row = rows[0] as Row | undefined;
  if (row === undefined)
    return conflict(
      "unresolved_reference",
      `Coordinator reference ${id} is missing.`,
    );
  if (String(row.owner_key) !== "local")
    conflict(
      "foreign",
      `Coordinator reference ${id} belongs to another owner.`,
    );
  if (kind === "quest" && row.archived_at != null)
    conflict("archived", `Coordinator quest ${id} is archived.`);
  if (row.project_id != null && row.project_owner_key == null)
    conflict(
      "unresolved_reference",
      `Coordinator reference ${id}'s owning project is missing.`,
    );
  if (row.project_id != null && String(row.project_owner_key) !== "local")
    conflict(
      "foreign",
      `Coordinator reference ${id}'s owning project belongs to another owner.`,
    );
  if (String(row.state) === "archived")
    conflict("archived", `Coordinator reference ${id} is archived.`);
  return {
    id: String(row.id),
    ownerKey: String(row.owner_key),
    projectId: row.project_id == null ? null : String(row.project_id),
    state: row.state == null ? undefined : String(row.state),
  };
}

async function checkExternalReferences(
  tx: Tx,
  proposal: CoordinatorProposal,
  known: Set<string>,
) {
  const refs = new Map<string, Set<"project" | "quest" | "milestone">>();
  const add = (kind: "project" | "quest" | "milestone", id: string) => {
    if (known.has(id)) return;
    const set = refs.get(id) ?? new Set();
    set.add(kind);
    refs.set(id, set);
  };
  for (const edit of [
    ...proposal.projectEdits,
    ...proposal.questEdits,
    ...proposal.prerequisiteEdits,
  ]) {
    if (edit.targetId) {
      if (edit.kind === "project") add("project", edit.targetId);
      if (edit.kind === "quest") add("quest", edit.targetId);
      if (edit.kind === "milestone") add("milestone", edit.targetId);
    }
    if (edit.kind === "milestone")
      add("project", (edit.payload as CoordinatorMilestonePayload).projectId);
    if (edit.kind === "quest") {
      const payload = edit.payload as CoordinatorQuestPayload;
      if (payload.projectId) add("project", payload.projectId);
      if (payload.parentQuestId) add("quest", payload.parentQuestId);
      if (payload.milestoneId) add("milestone", payload.milestoneId);
    }
    if (edit.kind === "prerequisite") {
      const payload = edit.payload as CoordinatorPrerequisitePayload;
      add("project", payload.projectId);
      add("quest", payload.questId);
      add("quest", payload.prerequisiteQuestId);
    }
  }
  const endpoints: Endpoint[] = [];
  for (const id of sorted(refs.keys()))
    for (const kind of [...(refs.get(id) ?? [])].sort(codeUnitCompare))
      endpoints.push(await endpoint(tx, kind, id));
  return { ids: sorted(refs.keys()), endpoints };
}

export async function preflightCoordinatorTx(
  tx: Tx,
  input: CoordinatorPreflightInput,
): Promise<CoordinatorPreflight> {
  const proposal = validateCoordinatorProposal(input.proposal);
  const proposalChecksum = coordinatorProposalChecksum(proposal);
  if (
    (input.proposalChecksum ?? input.immutableArtifactChecksum) !==
    proposalChecksum
  )
    conflict(
      "stale_checksum",
      "The effective coordinator proposal checksum changed.",
    );
  const { selection, fingerprint } = rebuildCoordinatorSelection(
    proposal,
    input,
    input.immutableArtifactChecksum,
  );
  const refs = [...proposal.sourceRefs].sort((a, b) =>
    codeUnitCompare(`${a.kind}:${a.id}`, `${b.kind}:${b.id}`),
  );
  const sources = [];
  for (const ref of refs) sources.push(await sourceRow(tx, ref));
  const proposalItemIds = new Set(
    [
      ...proposal.projectEdits,
      ...proposal.questEdits,
      ...proposal.prerequisiteEdits,
    ].map((edit) => edit.itemId),
  );
  const known = new Set(proposalItemIds);
  for (const edit of [
    ...proposal.projectEdits,
    ...proposal.questEdits,
    ...proposal.prerequisiteEdits,
  ]) {
    known.add(edit.itemId);
  }
  const external = await checkExternalReferences(tx, proposal, known);
  const projects = new Set<string>();
  const quests = new Set<string>();
  const milestones = new Set<string>();
  const addReferenceLock = (
    set: Set<string>,
    id: string | null | undefined,
  ) => {
    if (id && !proposalItemIds.has(id)) set.add(id);
  };
  for (const edit of [
    ...proposal.projectEdits,
    ...proposal.questEdits,
    ...proposal.prerequisiteEdits,
  ]) {
    if (edit.kind === "project" && edit.targetId) projects.add(edit.targetId);
    if (edit.kind === "milestone") {
      if (edit.targetId) milestones.add(edit.targetId);
      addReferenceLock(
        projects,
        (edit.payload as CoordinatorMilestonePayload).projectId,
      );
    }
    if (edit.kind === "quest") {
      const payload = edit.payload as CoordinatorQuestPayload;
      addReferenceLock(projects, payload.projectId);
      if (edit.targetId) quests.add(edit.targetId);
      addReferenceLock(quests, payload.parentQuestId);
      addReferenceLock(milestones, payload.milestoneId);
    }
    if (edit.kind === "prerequisite") {
      const payload = edit.payload as CoordinatorPrerequisitePayload;
      addReferenceLock(projects, payload.projectId);
      addReferenceLock(quests, payload.questId);
      addReferenceLock(quests, payload.prerequisiteQuestId);
    }
  }
  for (const source of sources) {
    if (source.ref.kind === "project_checkpoint") projects.add(source.ref.id);
    if (source.ref.kind === "quest") quests.add(source.ref.id);
    if (
      source.ref.kind === "quest" &&
      source.projectId &&
      !proposalItemIds.has(source.projectId)
    )
      projects.add(source.projectId);
  }
  for (const reference of external.endpoints) {
    if (reference.projectId && !proposalItemIds.has(reference.projectId))
      projects.add(reference.projectId);
  }
  return {
    runId: input.runId,
    proposalVersion: input.proposalVersion,
    immutableArtifactChecksum: input.immutableArtifactChecksum,
    selectionFingerprint: fingerprint,
    selection,
    proposal,
    sources,
    externalReferences: external.ids,
    lockOrder: {
      sources: refs.map((ref) => `${ref.kind}:${ref.id}`),
      projects: sorted(projects),
      quests: sorted(quests),
      milestones: sorted(milestones),
    },
    destination: { id: "mock", available: true },
  };
}

export async function getCoordinatorPreflight(
  input: CoordinatorPreflightInput,
) {
  const { getDb } = await import("./client");
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", (tx) =>
    preflightCoordinatorTx(tx, input),
  );
}
