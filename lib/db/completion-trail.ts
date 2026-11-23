import { getDb } from "./client";
import {
  COMPLETION_TRAIL_SCHEMA_VERSION,
  encodeCompletionTrail,
  isCompletionTransition,
  isValidCompletionTrail,
  selectCompletionDecisions,
  selectCompletionQuests,
  type CandidateQuest,
  type CompletionDecision,
  type CompletionTrail,
} from "../completion-trail";
import { deriveRunProvenance } from "../run-provenance";

type Tx = ReturnType<typeof getDb>["sql"];
// postgres-js rows are dynamically shaped; values are normalized before
// entering the immutable trail payload.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

const decisionTypes = [
  "accepted",
  "discarded",
  "changes_requested",
  "retry_requested",
  "retry",
  "revise",
] as const;

function asDate(value: unknown) {
  return value instanceof Date ? value.toISOString() : String(value);
}

function jsonObject(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function requestId(row: Row, payload: Record<string, unknown>) {
  const value = row.request_id ?? payload.requestId;
  return value == null ? undefined : String(value);
}

function provenance(
  artifactBody: string,
  scope: Record<string, unknown>,
): CompletionTrail["quests"][number]["provenance"] {
  const derived = deriveRunProvenance(artifactBody, scope);
  if (!derived.citations.length)
    return { status: "missing", reason: "No cited source was recorded." };
  if (derived.unknownMarkers.length)
    return {
      status: "missing",
      reason: "One or more cited sources could not be resolved.",
    };
  const sourceIds = derived.citations.map((citation) => citation.sourceId);
  if (!sourceIds.length)
    return { status: "missing", reason: "No cited source was recorded." };
  return { status: "recorded", sourceIds: [...new Set(sourceIds)].sort() };
}

async function questCompletionEventId(
  tx: Tx,
  projectId: string,
  questId: string,
  cutoff: Date,
) {
  const [row] = await tx`
    SELECT id FROM project_events
    WHERE owner_key='local' AND project_id=${projectId}
      AND created_at <= ${cutoff}
      AND event_type IN ('simulation_accepted','quest_updated','quest_moved_in')
      AND payload->>'questId'=${questId}
      AND (
        event_type='simulation_accepted'
        OR payload->'status'->>'to'='done'
      )
    ORDER BY created_at DESC,id DESC LIMIT 1
  `;
  return row?.id ? String(row.id) : undefined;
}

export async function lockCompletionTrailRuns(
  tx: Tx,
  quests: CandidateQuest[],
) {
  const runIds = new Set<string>();
  for (const quest of quests) {
    const runs = await tx`
      SELECT id FROM agent_runs
      WHERE owner_key='local' AND quest_id=${quest.id}
      ORDER BY id
    `;
    for (const row of runs as Row[]) runIds.add(String(row.id));
  }
  const lockedRuns: Row[] = [];
  for (const id of [...runIds].sort()) {
    const [run] = await tx`
      SELECT id,quest_id,review_state,scope FROM agent_runs
      WHERE id=${id} AND owner_key='local'
      FOR UPDATE
    `;
    if (run) lockedRuns.push(run as Row);
  }
  return lockedRuns;
}

async function runSnapshot(
  tx: Tx,
  projectId: string,
  quest: CandidateQuest,
  cutoff: Date,
  lockedRuns: Row[],
) {
  const questRuns = lockedRuns.filter(
    (run) => String(run.quest_id) === quest.id,
  );

  const decisions: CompletionDecision[] = [];
  const acceptedArtifacts: Array<{
    runId: string;
    checksum: string;
    createdAt: string;
    body: string;
    scope: Record<string, unknown>;
  }> = [];
  for (const run of questRuns) {
    const runId = String(run.id);
    const events = await tx`
      SELECT id,run_id,sequence,type,payload,request_id,created_at
      FROM run_events
      WHERE run_id=${runId} AND created_at <= ${cutoff}
        AND type = ANY(${decisionTypes})
      ORDER BY created_at,sequence,id
    `;
    for (const row of events as Row[]) {
      const type = String(row.type);
      if (!decisionTypes.includes(type as (typeof decisionTypes)[number]))
        continue;
      const payload = jsonObject(row.payload);
      decisions.push({
        eventId: String(row.id),
        runId,
        ...(requestId(row, payload)
          ? { requestId: requestId(row, payload) }
          : {}),
        type: type as CompletionDecision["type"],
        at: asDate(row.created_at),
        sequence: Number(row.sequence),
      });
    }
    if (String(run.review_state) === "accepted") {
      const [artifact] = await tx`
        SELECT body,checksum,created_at FROM run_artifacts
        WHERE run_id=${runId} AND created_at <= ${cutoff}
      `;
      if (artifact) {
        acceptedArtifacts.push({
          runId,
          checksum: String(artifact.checksum).toLowerCase(),
          createdAt: asDate(artifact.created_at),
          body: String(artifact.body),
          scope: jsonObject(run.scope),
        });
      }
    }
  }
  const selected = selectCompletionDecisions(decisions);
  const acceptedArtifact = acceptedArtifacts.sort(
    (a, b) =>
      b.createdAt.localeCompare(a.createdAt) || b.runId.localeCompare(a.runId),
  )[0];
  const completionEventId = await questCompletionEventId(
    tx,
    projectId,
    quest.id,
    cutoff,
  );
  return {
    decisions: selected,
    acceptedArtifact,
    completionEventId,
  };
}

export async function buildCompletionTrail(
  tx: Tx,
  input: {
    projectId: string;
    milestoneId: string;
    milestoneVersion: number;
    projectVersion: number;
    checkpointAt: unknown;
    lastDecision: string;
    nextAction: string;
    candidateQuests: CandidateQuest[];
    completedAt: Date;
    completionEventId: string;
    lockedRuns?: Row[];
  },
) {
  const selected = selectCompletionQuests(input.candidateQuests);
  const quests: CompletionTrail["quests"] = [];
  let omittedDecisions = 0;
  const lockedRuns =
    input.lockedRuns ??
    (await lockCompletionTrailRuns(
      tx,
      selectCompletionQuests(input.candidateQuests).retained,
    ));
  for (const quest of selected.retained) {
    const run = await runSnapshot(
      tx,
      input.projectId,
      quest,
      input.completedAt,
      lockedRuns,
    );
    omittedDecisions += run.decisions.omittedCount;
    const acceptedArtifact = run.acceptedArtifact
      ? {
          runId: run.acceptedArtifact.runId,
          checksum: run.acceptedArtifact.checksum,
          createdAt: run.acceptedArtifact.createdAt,
        }
      : undefined;
    quests.push({
      id: quest.id,
      version: quest.version,
      status: "done",
      membership: {
        milestoneId: input.milestoneId,
        projectId: input.projectId,
      },
      ...(run.completionEventId
        ? { completionEventId: run.completionEventId }
        : {}),
      decisions: run.decisions.retained.map((decision) => ({
        eventId: decision.eventId,
        runId: decision.runId,
        ...(decision.requestId ? { requestId: decision.requestId } : {}),
        type: decision.type,
        at: decision.at,
      })),
      ...(acceptedArtifact ? { acceptedArtifact } : {}),
      ...(run.acceptedArtifact
        ? {
            provenance: provenance(
              run.acceptedArtifact.body,
              run.acceptedArtifact.scope,
            ),
          }
        : {}),
    });
  }
  const checkpoint = input.checkpointAt
    ? {
        projectVersion: input.projectVersion,
        savedAt: asDate(input.checkpointAt),
        lastDecision: input.lastDecision,
        nextAction: input.nextAction,
      }
    : undefined;
  const trail: CompletionTrail = {
    schemaVersion: COMPLETION_TRAIL_SCHEMA_VERSION,
    completionEventId: input.completionEventId,
    milestoneId: input.milestoneId,
    milestoneVersion: input.milestoneVersion,
    completedAt: input.completedAt.toISOString(),
    project: { id: input.projectId, version: input.projectVersion },
    ...(checkpoint ? { checkpoint } : {}),
    quests,
    omitted: {
      completedQuestCount: selected.omittedCount,
      decisionCount: omittedDecisions,
    },
  };
  const encoded = encodeCompletionTrail(
    trail as unknown as Record<string, unknown>,
  );
  return { trail, encoded };
}

export type CompletionTrailRead = {
  eventId: string;
  projectId: string;
  milestoneId: string;
  createdAt: string;
  completedAt: string | null;
  trail: CompletionTrail | null;
  priorCompletion: boolean;
  evidence: CompletionTrailEvidence | null;
};

export type HistoricalEvidenceStatus = {
  status: "available" | "unavailable";
  reason?: string;
};

export type CompletionTrailEvidence = {
  quests: Record<string, HistoricalEvidenceStatus>;
  runs: Record<string, HistoricalEvidenceStatus>;
  artifacts: Record<string, HistoricalEvidenceStatus>;
  provenance: Record<string, HistoricalEvidenceStatus>;
};

async function trailEvidence(tx: Tx, trail: CompletionTrail) {
  const evidence: CompletionTrailEvidence = {
    quests: {},
    runs: {},
    artifacts: {},
    provenance: {},
  };
  for (const quest of trail.quests) {
    const [currentQuest] = await tx`
      SELECT q.id,q.owner_key,q.project_id,q.milestone_id
      FROM quests q
      WHERE q.id=${quest.id} AND q.owner_key='local'
    `;
    const questAvailable =
      currentQuest &&
      String(currentQuest.project_id) === trail.project.id &&
      String(currentQuest.milestone_id) === trail.milestoneId;
    evidence.quests[quest.id] = questAvailable
      ? { status: "available" }
      : {
          status: "unavailable",
          reason: currentQuest
            ? "The quest no longer has the historical project membership."
            : "The historical quest record is unavailable.",
        };
    const runIds = new Set<string>([
      ...quest.decisions.map((decision) => decision.runId),
      ...(quest.acceptedArtifact ? [quest.acceptedArtifact.runId] : []),
    ]);
    for (const runId of [...runIds].sort()) {
      const [run] = await tx`
        SELECT r.id,r.owner_key,r.quest_id,q.project_id
        FROM agent_runs r
        JOIN quests q ON q.id=r.quest_id AND q.owner_key=r.owner_key
        WHERE r.id=${runId} AND r.owner_key='local'
      `;
      const runAvailable =
        run &&
        String(run.quest_id) === quest.id &&
        String(run.project_id) === trail.project.id;
      evidence.runs[runId] = runAvailable
        ? { status: "available" }
        : {
            status: "unavailable",
            reason: run
              ? "The run no longer resolves to the historical project and quest."
              : "The historical run record is unavailable.",
          };
      if (quest.acceptedArtifact?.runId === runId) {
        const [artifact] = await tx`
          SELECT a.run_id,a.checksum
          FROM run_artifacts a
          JOIN agent_runs r ON r.id=a.run_id AND r.owner_key='local'
          JOIN quests q ON q.id=r.quest_id AND q.owner_key='local'
          WHERE a.run_id=${runId} AND a.checksum=${quest.acceptedArtifact.checksum}
            AND r.quest_id=${quest.id} AND q.project_id=${trail.project.id}
        `;
        evidence.artifacts[runId] = artifact
          ? { status: "available" }
          : {
              status: "unavailable",
              reason:
                "The accepted artifact is missing or its checksum no longer matches.",
            };
      }
    }
    if (quest.provenance?.status === "recorded") {
      for (const sourceId of [...new Set(quest.provenance.sourceIds)].sort()) {
        const [source] = await tx`
          SELECT id FROM content_items
          WHERE id=${sourceId} AND owner_key='local'
        `;
        evidence.provenance[sourceId] = source
          ? { status: "available" }
          : {
              status: "unavailable",
              reason: "The historical source record is unavailable.",
            };
      }
    }
  }
  return evidence;
}

export async function readMilestoneCompletionTrail(
  projectId: string,
  milestoneId: string,
): Promise<CompletionTrailRead[] | null> {
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const [milestone] = await tx`
      SELECT id FROM project_milestones
      WHERE id=${milestoneId} AND project_id=${projectId} AND owner_key='local'
    `;
    if (!milestone) return null;
    const rows = await tx`
      SELECT id,project_id,payload,created_at
      FROM project_events
      WHERE owner_key='local' AND project_id=${projectId}
        AND event_type='milestone_updated'
        AND payload->>'milestoneId'=${milestoneId}
        AND payload->'completed'->>'from'='false'
        AND payload->'completed'->>'to'='true'
      ORDER BY created_at,id
    `;
    const result: CompletionTrailRead[] = (rows as Row[]).map((row) => {
      const payload = jsonObject(row.payload);
      const trail = jsonObject(payload.completionTrail);
      const validTrail = isValidCompletionTrail(
        trail,
        String(row.id),
        projectId,
        milestoneId,
      )
        ? trail
        : null;
      return {
        eventId: String(row.id),
        projectId: String(row.project_id),
        milestoneId,
        createdAt: asDate(row.created_at),
        completedAt: validTrail?.completedAt ?? null,
        trail: validTrail,
        priorCompletion: validTrail === null,
        evidence: null,
      };
    });
    for (const item of result) {
      if (item.trail) item.evidence = await trailEvidence(tx, item.trail);
    }
    return result;
  });
}

export const getMilestoneCompletionTrail = readMilestoneCompletionTrail;

export { isCompletionTransition };
