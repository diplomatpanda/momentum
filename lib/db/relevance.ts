import {
  deriveRelevanceSignals,
  type RelevanceEvidence,
  type RelevanceSnapshot,
  type RelevanceSignal,
} from "../relevance-signals";
import type { HideoutConnectionSuggestion } from "../hideout";
import { shouldHideRelevanceSuggestion } from "../relevance-decisions";
import { selectDiscoverItem } from "./discover";
import { getDb } from "./client";

type RelevanceTransaction = Parameters<typeof selectDiscoverItem>[0];

const RECENT_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

function date(value: unknown) {
  return value instanceof Date ? value.toISOString() : String(value);
}

function nullableString(value: unknown) {
  return value === null || value === undefined ? null : String(value);
}

function fingerprintForSignal(
  signal: RelevanceSignal,
  sourceVersions: Map<string, string>,
) {
  return signal.evidence
    .map(
      (evidence) =>
        `${evidence.kind}:${evidence.id}:${sourceVersions.get(`${evidence.kind}:${evidence.id}`) ?? "missing"}`,
    )
    .sort()
    .join("|");
}

function mapEvidence(
  evidence: RelevanceEvidence,
  items: Map<string, string>,
  projects: Map<string, string>,
  quests: Map<string, string>,
  events: Map<string, string>,
) {
  if (evidence.kind === "library") {
    return {
      ...evidence,
      label: items.get(evidence.id) ?? "Saved source",
      href: `/library/${encodeURIComponent(evidence.id)}`,
    };
  }
  if (evidence.kind === "project") {
    return {
      ...evidence,
      label: projects.get(evidence.id) ?? "Project",
      href: `/quests/projects/${encodeURIComponent(evidence.id)}`,
    };
  }
  if (evidence.kind === "quest") {
    return {
      ...evidence,
      label: quests.get(evidence.id) ?? "Quest",
      href: `/quests/${encodeURIComponent(evidence.id)}`,
    };
  }
  const projectId = events.get(evidence.id);
  return {
    ...evidence,
    label: "Project activity",
    href: projectId
      ? `/quests/projects/${encodeURIComponent(projectId)}#activity`
      : "/quests",
  };
}

function toSuggestion(
  signal: RelevanceSignal,
  evidenceFingerprint: string,
  itemTitles: Map<string, string>,
  projectTitles: Map<string, string>,
  questTitles: Map<string, string>,
  eventProjects: Map<string, string>,
): HideoutConnectionSuggestion {
  return {
    id: signal.id,
    title:
      itemTitles.get(
        signal.evidence.find((evidence) => evidence.kind === "library")?.id ??
          "",
      ) ?? "A saved source",
    explanation: signal.explanation,
    evidenceFingerprint,
    evidence: signal.evidence.map((evidence) =>
      mapEvidence(
        evidence,
        itemTitles,
        projectTitles,
        questTitles,
        eventProjects,
      ),
    ) as HideoutConnectionSuggestion["evidence"],
  };
}

/** Read one optional, factual Hideout connection from the canonical records. */
export async function loadRelevanceSuggestion(
  tx: RelevanceTransaction,
  currentDiscoverItemId: string | null,
): Promise<HideoutConnectionSuggestion | null> {
  const [
    clock,
    library,
    projects,
    projectLinks,
    questLinks,
    checkpoints,
    events,
    quests,
    prerequisites,
    discoverDecisions,
    relevanceDecisions,
  ] = await Promise.all([
    tx`SELECT CURRENT_TIMESTAMP AS now`,
    tx`SELECT id,title,status,tags,updated_at FROM content_items WHERE owner_key='local'`,
    tx`SELECT id,state,updated_at,name,last_decision,next_action,checkpoint_at FROM projects WHERE owner_key='local'`,
    tx`SELECT project_id,item_id FROM project_library_items`,
    tx`SELECT quest_id,item_id FROM quest_library_items`,
    tx`SELECT id,state,updated_at,last_decision,next_action,checkpoint_at FROM projects WHERE owner_key='local' AND checkpoint_at IS NOT NULL`,
    tx`SELECT id,project_id,event_type,created_at FROM project_events WHERE owner_key='local'`,
    tx`SELECT id,status,project_id,updated_at FROM quests WHERE owner_key='local'`,
    tx`SELECT quest_id,prerequisite_quest_id,removed_at FROM quest_prerequisites WHERE owner_key='local'`,
    tx`SELECT item_id,decision,skipped_until FROM library_discover_decisions`,
    tx`SELECT signal_id,decision,evidence_fingerprint,cooldown_until FROM discover_relevance_decisions WHERE owner_key='local'`,
  ]);
  const asOf = date(clock[0]?.now ?? new Date());
  const snapshot: RelevanceSnapshot = {
    currentDiscoverItemId,
    discoverDecisions: discoverDecisions.map((row) => ({
      itemId: String(row.item_id),
      decision: String(row.decision) as "kept" | "skipped",
      skippedUntil: nullableString(row.skipped_until),
    })),
    libraryItems: library.map((row) => ({
      id: String(row.id),
      status: String(row.status) as "active" | "archived",
      tags: Array.isArray(row.tags) ? row.tags.map(String) : [],
      updatedAt: date(row.updated_at),
    })),
    projects: projects.map((row) => ({
      id: String(row.id),
      state: String(
        row.state,
      ) as RelevanceSnapshot["projects"][number]["state"],
      updatedAt: date(row.updated_at),
    })),
    projectLinks: projectLinks.map((row) => ({
      itemId: String(row.item_id),
      projectId: String(row.project_id),
    })),
    questLinks: questLinks.map((row) => ({
      itemId: String(row.item_id),
      questId: String(row.quest_id),
    })),
    checkpoints: checkpoints.map((row) => ({
      projectId: String(row.id),
      lastDecision: String(row.last_decision ?? ""),
      nextAction: String(row.next_action ?? ""),
      savedAt: date(row.checkpoint_at),
    })),
    events: events.map((row) => ({
      id: String(row.id),
      projectId: String(row.project_id),
      eventType: String(row.event_type),
      createdAt: date(row.created_at),
    })),
    quests: quests.map((row) => ({
      id: String(row.id),
      status: String(
        row.status,
      ) as RelevanceSnapshot["quests"][number]["status"],
      projectId: nullableString(row.project_id),
      updatedAt: date(row.updated_at),
    })),
    prerequisites: prerequisites.map((row) => ({
      questId: String(row.quest_id),
      prerequisiteQuestId: String(row.prerequisite_quest_id),
      removedAt: nullableString(row.removed_at),
    })),
  };
  const signals = deriveRelevanceSignals(snapshot, {
    asOf,
    recentWindowMs: RECENT_WINDOW_MS,
    limit: 3,
  });
  const sourceVersions = new Map<string, string>([
    ...library.map(
      (row) => [`library:${String(row.id)}`, date(row.updated_at)] as const,
    ),
    ...projects.map(
      (row) => [`project:${String(row.id)}`, date(row.updated_at)] as const,
    ),
    ...quests.map(
      (row) => [`quest:${String(row.id)}`, date(row.updated_at)] as const,
    ),
    ...events.map(
      (row) => [`event:${String(row.id)}`, date(row.created_at)] as const,
    ),
  ]);
  const hidden = new Set(
    relevanceDecisions
      .filter((row) => {
        const fingerprint = String(row.evidence_fingerprint ?? "");
        const signal = signals.find(
          (candidate) => candidate.id === String(row.signal_id),
        );
        return Boolean(
          signal &&
          shouldHideRelevanceSuggestion({
            decision: String(row.decision),
            cooldownUntil: row.cooldown_until ? date(row.cooldown_until) : null,
            storedFingerprint: fingerprint,
            currentFingerprint: fingerprintForSignal(signal, sourceVersions),
            asOf,
          }),
        );
      })
      .map((row) => String(row.signal_id)),
  );
  const signal = signals.find((candidate) => !hidden.has(candidate.id));
  if (!signal) return null;
  const itemTitles = new Map(
    library.map((row) => [String(row.id), String(row.title ?? "Saved source")]),
  );
  const projectTitles = new Map(
    projects.map((row) => [String(row.id), String(row.name ?? "Project")]),
  );
  const questTitles = new Map(
    quests.map((row) => [String(row.id), String(row.title ?? "Quest")]),
  );
  const eventProjects = new Map(
    events.map((row) => [String(row.id), String(row.project_id)]),
  );
  const fingerprint = fingerprintForSignal(signal, sourceVersions);
  return toSuggestion(
    signal,
    fingerprint,
    itemTitles,
    projectTitles,
    questTitles,
    eventProjects,
  );
}

export type RelevanceDecision = "kept" | "snoozed" | "dismissed";

export async function decideRelevanceSuggestion(
  signalId: string,
  decision: RelevanceDecision,
  evidenceFingerprint: string,
  requestId: string,
) {
  const { sql } = getDb();
  await sql`
    INSERT INTO discover_relevance_decisions (owner_key, signal_id, request_id, decision, evidence_fingerprint, cooldown_until, updated_at)
    VALUES (
      'local',
      ${signalId},
      ${requestId},
      ${decision},
      ${evidenceFingerprint},
      CASE
        WHEN ${decision}='snoozed' THEN now() + interval '7 days'
        WHEN ${decision}='dismissed' THEN now() + interval '30 days'
        ELSE NULL
      END,
      now()
    )
    ON CONFLICT (owner_key, signal_id) DO UPDATE SET
      request_id=EXCLUDED.request_id,
      decision=EXCLUDED.decision,
      evidence_fingerprint=EXCLUDED.evidence_fingerprint,
      cooldown_until=EXCLUDED.cooldown_until,
      updated_at=now()
    WHERE discover_relevance_decisions.request_id <> EXCLUDED.request_id
      AND (discover_relevance_decisions.decision <> 'kept'
      OR EXCLUDED.decision='kept'
      )
  `;
}
