import { getDb } from "./client";
import { selectDiscoverItem } from "./discover";
import type {
  HideoutBriefing,
  HideoutQuest,
  HideoutSuggestion,
  HideoutTrail,
  HideoutView,
} from "../hideout";

type Row = Record<string, unknown>;
type HideoutTransaction = ReturnType<typeof getDb>["sql"];

function nullableString(value: unknown) {
  return value === null || value === undefined ? null : String(value);
}

function date(value: unknown) {
  return value instanceof Date ? value.toISOString() : String(value);
}

function hideoutQuest(row: Row): HideoutQuest {
  return {
    id: String(row.id),
    title: String(row.title),
    status: String(row.status) as HideoutQuest["status"],
    blockedReason: nullableString(row.blocked_reason)?.trim() || null,
    estimateMinutes:
      row.estimate_minutes === null || row.estimate_minutes === undefined
        ? null
        : Number(row.estimate_minutes),
    projectId: nullableString(row.project_id),
    projectName: nullableString(row.project_name),
    ...(row.run_id
      ? {
          attentionRun: {
            id: String(row.run_id),
            kind:
              row.run_status === "awaiting_approval"
                ? "approval"
                : row.run_status === "blocked"
                  ? "blocked"
                  : "review",
            ...(row.run_error ? { reason: String(row.run_error) } : {}),
          } as const,
        }
      : {}),
  };
}

async function loadNext(tx: HideoutTransaction) {
  const rows = await tx`
    SELECT q.id, q.title, q.status, q.blocked_reason, q.estimate_minutes,
           q.project_id, p.name AS project_name
    FROM quests q
    LEFT JOIN projects p ON p.id = q.project_id
    WHERE q.owner_key='local'
      AND q.status IN ('in_progress', 'ready')
      AND NOT COALESCE(q.blocked_reason ~ '[^[:space:]]', FALSE)
      AND NOT EXISTS (
        SELECT 1 FROM quest_prerequisites qp
        JOIN quests prerequisite ON prerequisite.id=qp.prerequisite_quest_id
        WHERE qp.quest_id=q.id AND qp.owner_key='local' AND qp.removed_at IS NULL
          AND prerequisite.status <> 'done'
      )
      AND (q.project_id IS NULL OR (p.owner_key='local' AND p.state IN ('idea', 'exploring', 'active')))
      AND NOT EXISTS (
        SELECT 1 FROM agent_runs r WHERE r.owner_key='local' AND r.quest_id=q.id
          AND r.status IN ('queued','running','awaiting_approval')
      )
      AND COALESCE((
        SELECT r.status FROM agent_runs r WHERE r.owner_key='local' AND r.quest_id=q.id
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT 1
      ), '') <> 'blocked'
    ORDER BY CASE q.status WHEN 'in_progress' THEN 0 ELSE 1 END,
             q.updated_at DESC, q.id
    LIMIT 1
  `;
  return rows[0] ? hideoutQuest(rows[0]) : null;
}

async function loadAttention(tx: HideoutTransaction, nextId: string | null) {
  const rows = await tx`
    SELECT q.id, q.title, q.status, q.blocked_reason, q.estimate_minutes,
           q.project_id, p.name AS project_name, r.id AS run_id, r.status AS run_status,
           r.error_message AS run_error
    FROM quests q
    LEFT JOIN projects p ON p.id = q.project_id
    LEFT JOIN LATERAL (
      SELECT r.id, r.status, r.error_message, r.review_state
      FROM agent_runs r
      WHERE r.owner_key='local' AND r.quest_id=q.id
      ORDER BY r.created_at DESC, r.id DESC
      LIMIT 1
    ) r ON r.status IN ('blocked','awaiting_approval')
      OR (r.status='completed' AND r.review_state='pending')
    WHERE q.owner_key='local'
      AND q.status IN ('review', 'in_progress', 'ready')
      AND ((r.id IS NOT NULL AND r.status <> 'blocked') OR q.project_id IS NULL OR (p.owner_key='local' AND p.state IN ('idea', 'exploring', 'active')))
      AND (${nextId}::uuid IS NULL OR q.id <> ${nextId})
      AND (
        r.id IS NOT NULL OR
        q.status = 'review' OR
        q.blocked_reason ~ '[^[:space:]]' OR
        (q.status = 'ready' AND NOT EXISTS (
          SELECT 1 FROM quest_prerequisites qp
          JOIN quests prerequisite ON prerequisite.id=qp.prerequisite_quest_id
          WHERE qp.quest_id=q.id AND qp.owner_key='local' AND qp.removed_at IS NULL
            AND prerequisite.status <> 'done'
        ))
      )
    ORDER BY CASE
      WHEN r.status='awaiting_approval' THEN 0
      WHEN r.status='completed' THEN 1
      WHEN q.status = 'review' THEN 2
      WHEN r.status = 'blocked' THEN 3
      WHEN q.blocked_reason ~ '[^[:space:]]' THEN 4
      ELSE 5
    END, q.updated_at DESC, q.id
    LIMIT 3
  `;
  return rows.map(hideoutQuest);
}

async function loadTrail(tx: HideoutTransaction, next: HideoutQuest | null) {
  if (!next?.projectId || !next.projectName) return null;
  const rows = await tx`
    SELECT id, title, completed_at
    FROM project_milestones
    WHERE project_id = ${next.projectId}
    ORDER BY position, id
  `;
  const trail: HideoutTrail = {
    projectId: next.projectId,
    projectName: next.projectName,
    milestones: rows.map((row) => ({
      id: String(row.id),
      title: String(row.title),
      completed: row.completed_at !== null && row.completed_at !== undefined,
    })),
  };
  return trail;
}

async function loadProjectContinuity(tx: HideoutTransaction) {
  const projects = await tx`
    SELECT p.id,p.name,p.state,p.checkpoint_at,p.last_decision,p.next_action,
           latest_event.created_at AS latest_activity_at
    FROM projects p
    LEFT JOIN LATERAL (
      SELECT e.created_at
      FROM project_events e
      WHERE e.project_id=p.id AND e.owner_key='local' AND e.event_type <> 'project_created'
      ORDER BY e.created_at DESC,e.id DESC
      LIMIT 1
    ) latest_event ON true
    WHERE p.owner_key='local' AND p.state IN ('active','paused')
      AND (
        p.checkpoint_at IS NOT NULL
        OR latest_event.created_at IS NOT NULL
        OR EXISTS (
          SELECT 1 FROM quests q
          WHERE q.owner_key='local' AND q.project_id=p.id AND q.status IN ('ready','in_progress','review')
        )
      )
    ORDER BY GREATEST(p.updated_at,COALESCE(latest_event.created_at,p.updated_at)) DESC,p.id
    LIMIT 1
  `;
  if (!projects[0]) return null;
  const project = projects[0];
  const [nextQuests, reviews] = await Promise.all([
    tx`
      SELECT q.id,q.title,q.status
      FROM quests q
      WHERE q.owner_key='local' AND q.project_id=${project.id}
        AND ${project.state} = 'active'
        AND q.status IN ('in_progress','ready')
        AND NOT COALESCE(q.blocked_reason ~ '[^[:space:]]', FALSE)
        AND NOT EXISTS (
          SELECT 1 FROM quest_prerequisites qp
          JOIN quests prerequisite ON prerequisite.id=qp.prerequisite_quest_id
          WHERE qp.quest_id=q.id AND qp.owner_key='local' AND qp.removed_at IS NULL
            AND prerequisite.owner_key='local' AND prerequisite.status <> 'done'
        )
        AND NOT EXISTS (
          SELECT 1 FROM agent_runs r WHERE r.owner_key='local' AND r.quest_id=q.id
            AND r.status IN ('queued','running','awaiting_approval')
        )
        AND COALESCE((
          SELECT r_latest.status FROM agent_runs r_latest
          WHERE r_latest.owner_key='local' AND r_latest.quest_id=q.id
          ORDER BY r_latest.created_at DESC,r_latest.id DESC
          LIMIT 1
        ),'') <> 'blocked'
      ORDER BY CASE q.status WHEN 'in_progress' THEN 0 ELSE 1 END,
               q.updated_at DESC,q.id
      LIMIT 1
    `,
    tx`
      SELECT q.id AS quest_id,q.title AS quest_title,r.id AS run_id,
             r.status AS run_status,r.review_state
      FROM quests q
      LEFT JOIN LATERAL (
        SELECT r_latest.id,r_latest.status,r_latest.review_state
        FROM agent_runs r_latest
        WHERE r_latest.owner_key='local' AND r_latest.quest_id=q.id
        ORDER BY r_latest.created_at DESC,r_latest.id DESC
        LIMIT 1
      ) r ON true
      WHERE q.owner_key='local' AND q.project_id=${project.id}
        AND (
          q.status='review'
          OR r.status IN ('awaiting_approval','blocked')
          OR (r.status='completed' AND r.review_state='pending')
        )
      ORDER BY CASE
        WHEN r.status='awaiting_approval' THEN 0
        WHEN r.status='completed' THEN 1
        WHEN q.status='review' THEN 2
        WHEN r.status='blocked' THEN 3
        ELSE 4
      END,q.updated_at DESC,q.id
      LIMIT 1
    `,
  ]);
  const checkpoint = project.checkpoint_at
    ? {
        lastDecision: String(project.last_decision ?? ""),
        nextAction: String(project.next_action ?? ""),
        savedAt: date(project.checkpoint_at),
      }
    : null;
  const review = reviews[0]
    ? {
        questId: String(reviews[0].quest_id),
        questTitle: String(reviews[0].quest_title),
        runId: reviews[0].run_id ? String(reviews[0].run_id) : null,
        label:
          reviews[0].run_status === "awaiting_approval"
            ? ("Approval" as const)
            : reviews[0].run_status === "blocked"
              ? ("Blocked" as const)
              : ("Review" as const),
      }
    : null;
  return {
    projectId: String(project.id),
    projectName: String(project.name),
    projectState: String(project.state) as "active" | "paused",
    selectionReason:
      "Most recently updated active or paused project with a saved checkpoint, activity, or actionable quest.",
    checkpoint,
    latestActivityAt: project.latest_activity_at
      ? date(project.latest_activity_at)
      : null,
    nextQuest: nextQuests[0]
      ? {
          id: String(nextQuests[0].id),
          title: String(nextQuests[0].title),
          status: String(nextQuests[0].status) as HideoutQuest["status"],
        }
      : null,
    review,
  };
}

function buildBriefing(
  continuity: Awaited<ReturnType<typeof loadProjectContinuity>>,
  attention: HideoutQuest[],
): HideoutBriefing {
  const blocker = attention.find(
    (item) => item.blockedReason || item.attentionRun?.kind === "blocked",
  );
  const attentionQuestIds = new Set(attention.map((item) => item.id));
  const attentionRunIds = new Set(
    attention.flatMap((item) =>
      item.attentionRun ? [item.attentionRun.id] : [],
    ),
  );
  const review =
    continuity?.review &&
    !attentionQuestIds.has(continuity.review.questId) &&
    !(continuity.review.runId && attentionRunIds.has(continuity.review.runId))
      ? continuity.review
      : null;
  const checkpoint = continuity?.checkpoint
    ? {
        projectId: continuity.projectId,
        ...continuity.checkpoint,
      }
    : null;
  const nextAction = continuity
    ? continuity.checkpoint?.nextAction.trim()
      ? {
          href: `/quests/projects/${continuity.projectId}`,
          label: continuity.checkpoint.nextAction.trim(),
          source: "checkpoint" as const,
        }
      : continuity.nextQuest
        ? {
            href: `/quests/${continuity.nextQuest.id}`,
            label: continuity.nextQuest.title,
            source: "quest" as const,
          }
        : null
    : null;
  return {
    project: continuity
      ? {
          id: continuity.projectId,
          name: continuity.projectName,
          state: continuity.projectState,
        }
      : null,
    checkpoint,
    blocker: blocker
      ? {
          id: blocker.id,
          title: blocker.title,
          projectId: blocker.projectId,
          reason:
            blocker.blockedReason ??
            blocker.attentionRun?.reason ??
            "This quest is blocked.",
        }
      : null,
    nextAction,
    review,
  };
}

async function loadSuggestion(
  tx: HideoutTransaction,
  projectId: string | null,
): Promise<HideoutSuggestion | null> {
  const item = await selectDiscoverItem(tx, projectId);
  return item ? { id: item.id, title: item.title, reason: item.reason } : null;
}

export async function getHideoutView(): Promise<HideoutView> {
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const next = await loadNext(tx);
    const [attention, trail, suggestion, continuity] = await Promise.all([
      loadAttention(tx, next?.id ?? null),
      loadTrail(tx, next),
      loadSuggestion(tx, next?.projectId ?? null),
      loadProjectContinuity(tx),
    ]);
    const attentionQuestIds = new Set(attention.map((item) => item.id));
    const attentionRunIds = new Set(
      attention.flatMap((item) =>
        item.attentionRun ? [item.attentionRun.id] : [],
      ),
    );
    const dedupedContinuity =
      continuity && next?.projectId !== continuity.projectId
        ? {
            ...continuity,
            nextQuest:
              continuity.nextQuest &&
              !attentionQuestIds.has(continuity.nextQuest.id)
                ? continuity.nextQuest
                : null,
            review:
              continuity.review &&
              !attentionQuestIds.has(continuity.review.questId) &&
              !(
                continuity.review.runId &&
                attentionRunIds.has(continuity.review.runId)
              )
                ? continuity.review
                : null,
          }
        : null;
    return {
      next,
      attention,
      trail,
      suggestion,
      continuity: dedupedContinuity,
      briefing: buildBriefing(continuity, attention),
    };
  });
}

export async function getCurrentDiscoverItem() {
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const next = await loadNext(tx);
    return selectDiscoverItem(tx, next?.projectId ?? null);
  });
}
