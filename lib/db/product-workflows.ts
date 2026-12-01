import "server-only";

import { randomUUID } from "node:crypto";
import { getHideoutWork } from "./hideout-work";
import { getDb, newEntityId } from "./client";
import { followUpTimeZone } from "./people-follow-ups";
import { currentWorkspaceWeek } from "../weekly-shortlist";

export type WorkflowKind =
  | "weekly-closeout"
  | "work-session"
  | "handoff"
  | "source-impact"
  | "getting-started"
  | "outcomes"
  | "review-digest"
  | "presentation";

export type WorkflowRow = {
  id: string;
  workflowKind: WorkflowKind;
  requestId: string;
  status: string;
  payload: Record<string, unknown>;
  version: number;
  createdAt: string;
  updatedAt: string;
};

const WORKFLOW_KINDS = new Set<WorkflowKind>([
  "weekly-closeout",
  "work-session",
  "handoff",
  "source-impact",
  "getting-started",
  "outcomes",
  "review-digest",
  "presentation",
]);

export function isWorkflowKind(value: string): value is WorkflowKind {
  return WORKFLOW_KINDS.has(value as WorkflowKind);
}

function mapWorkflow(row: Record<string, unknown>): WorkflowRow {
  return {
    id: String(row.id),
    workflowKind: String(row.workflowKind) as WorkflowKind,
    requestId: String(row.requestId),
    status: String(row.status),
    payload: (row.payload ?? {}) as Record<string, unknown>,
    version: Number(row.version),
    createdAt: new Date(String(row.createdAt)).toISOString(),
    updatedAt: new Date(String(row.updatedAt)).toISOString(),
  };
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return (
      "{" +
      Object.keys(record)
        .sort()
        .map((key) => JSON.stringify(key) + ":" + stableJson(record[key]))
        .join(",") +
      "}"
    );
  }
  return JSON.stringify(value);
}

export async function listWorkflows(kind: WorkflowKind, limit = 25) {
  const { sql } = getDb();
  const rows = await sql`
    SELECT id, workflow_kind AS "workflowKind", request_id AS "requestId",
      status, payload, version, created_at AS "createdAt", updated_at AS "updatedAt"
    FROM product_workflows
    WHERE owner_key='local' AND workflow_kind=${kind}
    ORDER BY updated_at DESC, id DESC LIMIT ${Math.min(Math.max(limit, 1), 100)}
  `;
  return rows.map((row) => mapWorkflow(row));
}

export async function saveWorkflow(input: {
  kind: WorkflowKind;
  requestId: string;
  payload: Record<string, unknown>;
  status?: string;
  expectedVersion?: number;
}) {
  const { sql } = getDb();
  const status = input.status ?? "draft";
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${input.requestId}, 931))`;
    const existing = await tx`
      SELECT id, workflow_kind AS "workflowKind", request_id AS "requestId",
        status, payload, version, created_at AS "createdAt", updated_at AS "updatedAt"
      FROM product_workflows WHERE owner_key='local' AND request_id=${input.requestId}
    `;
    if (existing.length) {
      const row = mapWorkflow(existing[0]);
      if (row.workflowKind !== input.kind)
        throw new Error("Request ID belongs to another workflow.");
      if (
        input.expectedVersion !== undefined &&
        row.version !== input.expectedVersion
      )
        throw new Error("This workflow changed in another tab.");
      if (
        row.status === status &&
        stableJson(row.payload) === stableJson(input.payload)
      )
        return { workflow: row, created: false, changed: false };
      const [updated] = await tx`
        UPDATE product_workflows
        SET payload=${JSON.stringify(input.payload)}::jsonb, status=${status},
            version=version+1, updated_at=now()
        WHERE id=${row.id}
        RETURNING id, workflow_kind AS "workflowKind", request_id AS "requestId",
          status, payload, version, created_at AS "createdAt", updated_at AS "updatedAt"
      `;
      return { workflow: mapWorkflow(updated), created: false, changed: true };
    }
    const [created] = await tx`
      INSERT INTO product_workflows
        (id, owner_key, workflow_kind, request_id, status, payload)
      VALUES (${newEntityId("workflow", input.requestId)}, 'local', ${input.kind}, ${input.requestId}, ${status}, ${JSON.stringify(input.payload)}::jsonb)
      RETURNING id, workflow_kind AS "workflowKind", request_id AS "requestId",
        status, payload, version, created_at AS "createdAt", updated_at AS "updatedAt"
    `;
    return { workflow: mapWorkflow(created), created: true, changed: true };
  });
}

export async function recordActivity(input: {
  eventKind: string;
  subjectType: string;
  subjectId?: string | null;
  summary: string;
  metadata?: Record<string, unknown>;
}) {
  const { sql } = getDb();
  await sql`
    INSERT INTO product_activity_events
      (id, owner_key, event_kind, subject_type, subject_id, summary, metadata)
    VALUES (${randomUUID()}, 'local', ${input.eventKind}, ${input.subjectType},
      ${input.subjectId ?? null}, ${input.summary}, ${JSON.stringify(input.metadata ?? {})}::jsonb)
  `;
}

export async function listActivity(limit = 100) {
  const { sql } = getDb();
  const rows = await sql`
    SELECT id, event_kind AS "eventKind", subject_type AS "subjectType", subject_id AS "subjectId",
      summary, occurred_at AS "occurredAt", href FROM (
        SELECT id,event_kind,subject_type,subject_id,summary,occurred_at, NULL::text AS href
        FROM product_activity_events WHERE owner_key='local'
        UNION ALL SELECT id,'capture','library',id,title,captured_at,'/library/'||id FROM content_items WHERE owner_key='local'
        UNION ALL SELECT x.id,'converted to '||x.target_kind,'library',c.id,c.title,x.created_at,
          CASE WHEN x.target_kind='task' AND x.target_id IS NOT NULL THEN '/tasks/'||x.target_id ELSE '/library/'||c.id END
          FROM scratch_conversions x JOIN content_items c ON c.id=x.source_item_id AND c.owner_key=x.owner_key WHERE x.owner_key='local'
        UNION ALL SELECT e.id,e.event_type,'task',q.id,q.title,e.created_at,'/tasks/'||q.id FROM quest_events e
          JOIN quests q ON q.id=e.quest_id AND q.owner_key=e.owner_key WHERE e.owner_key='local'
        UNION ALL SELECT e.id,e.event_type,'project',p.id,p.name,e.created_at,'/quests/projects/'||p.id FROM project_events e
          JOIN projects p ON p.id=e.project_id AND p.owner_key=e.owner_key WHERE e.owner_key='local'
        UNION ALL SELECT e.id,e.type,'run',r.id,COALESCE(q.title,c.title,'Agent decision'),e.created_at,'/runs/'||r.id
          FROM run_events e JOIN agent_runs r ON r.id=e.run_id
          LEFT JOIN quests q ON q.id=r.quest_id AND q.owner_key=r.owner_key
          LEFT JOIN content_items c ON c.id=r.content_item_id AND c.owner_key=r.owner_key
          WHERE r.owner_key='local' AND e.type IN ('accepted','discarded','changes_requested','approval_granted','approval_denied')
      ) events ORDER BY occurred_at DESC,id DESC LIMIT ${Math.min(Math.max(limit, 1), 250)}
  `;
  return rows.map((row) => ({
    ...row,
    occurredAt: new Date(String(row.occurredAt)).toISOString(),
  }));
}

export async function weeklyCloseoutData(weekStart = currentWorkspaceWeek()) {
  const work = await getHideoutWork(weekStart);
  const tasks = new Map(
    work.items
      .flatMap((item) =>
        item.kind === "task" ? [item] : item.kind === "quest" ? item.tasks : [],
      )
      .map((t) => [t.id, t]),
  );
  return {
    weekStart,
    items: [...tasks.values()].map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      projectName: t.project?.name ?? null,
      estimateMinutes: t.estimateMinutes,
      ready:
        t.status === "ready" &&
        !t.blockedReason &&
        !t.prerequisiteBlocked &&
        !t.hasOpenRun,
    })),
  };
}
export async function workSessionChoices(weekStart = currentWorkspaceWeek()) {
  return (await weeklyCloseoutData(weekStart)).items.filter((t) => t.ready);
}

export async function handoffChoices() {
  const { sql } = getDb();
  return sql`
    SELECT id, name, description, state, last_decision AS "lastDecision",
      next_action AS "nextAction", updated_at AS "updatedAt"
     , COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'id',c.id,'title',c.title,'kind',c.kind,'version',c.version,
          'href',COALESCE(c.original_url,'/library/'||c.id),
          'context',c.user_comment,'excerpt',left(c.body,500)
        ) ORDER BY c.title,c.id)
      FROM project_library_items x JOIN content_items c ON c.id=x.item_id AND c.owner_key=projects.owner_key
      WHERE x.project_id=projects.id AND c.status='active'),'[]'::jsonb) AS sources
    FROM projects WHERE owner_key='local' AND state <> 'archived'
    ORDER BY priority DESC, updated_at DESC, name
  `;
}

export async function sourceImpactChoices(contentItemId?: string) {
  const { sql } = getDb();
  if (!contentItemId)
    return sql`
    SELECT id, title, kind, version, updated_at AS "updatedAt"
    FROM content_items WHERE owner_key='local' AND status <> 'archived'
    ORDER BY updated_at DESC LIMIT 50
  `;
  const [item] = await sql`
    SELECT id, title, kind, version, body, original_url AS "originalUrl",
      user_comment AS "userComment", updated_at AS "updatedAt"
    FROM content_items WHERE owner_key='local' AND id=${contentItemId}
  `;
  const links = await sql`
    SELECT 'project' AS "subjectType", p.id, p.name AS title,'/quests/projects/'||p.id AS href, null::text AS "usedVersion"
    FROM project_library_items x JOIN projects p ON p.id=x.project_id WHERE p.owner_key='local' AND x.item_id=${contentItemId}
    UNION SELECT 'task', q.id,q.title,'/tasks/'||q.id,null::text FROM quests q WHERE q.owner_key='local'
      AND (q.source_item_id=${contentItemId} OR EXISTS(SELECT 1 FROM quest_library_items x WHERE x.quest_id=q.id AND x.item_id=${contentItemId}))
    UNION SELECT 'run',r.id,COALESCE(r.scope->>'goal','Saved agent output'),'/runs/'||r.id,ref->>'version'
      FROM agent_runs r CROSS JOIN LATERAL jsonb_array_elements(
        (CASE WHEN jsonb_typeof(r.scope->'items')='array' THEN r.scope->'items' ELSE '[]'::jsonb END) ||
        (CASE WHEN jsonb_typeof(r.scope->'guideSources')='array' THEN r.scope->'guideSources' ELSE '[]'::jsonb END)
      ) ref WHERE r.owner_key='local' AND ref->>'id'=${contentItemId}
    ORDER BY title
  `;
  return { item, links };
}

export async function outcomeSummary() {
  const { sql } = getDb();
  const [summary, preference] = await Promise.all([
    sql`
    SELECT CASE
        WHEN ar.run_kind IN ('task','review','project','quest') THEN ar.run_kind
        ELSE 'unknown' END AS "taskType",
      COALESCE(a.name, 'Unknown companion') AS companion,
      count(*)::int AS reviews,
      count(*) FILTER (WHERE ar.review_state='accepted')::int AS accepted,
      count(*) FILTER (WHERE ar.review_state IN ('changes_requested','rejected'))::int AS revised
    FROM agent_runs ar LEFT JOIN agents a ON a.id=ar.agent_id
    WHERE ar.owner_key='local' AND ar.review_state IS NOT NULL
    GROUP BY ar.run_kind, a.name ORDER BY reviews DESC
  `,
    sql`SELECT CASE
          WHEN payload->>'useForAuto' IN ('true', 'false')
          THEN (payload->>'useForAuto')::boolean
          ELSE false
        END AS enabled
      FROM product_workflows
      WHERE owner_key='local' AND workflow_kind='outcomes' AND status='recorded'
      ORDER BY updated_at DESC LIMIT 1`,
  ]);
  return {
    summary,
    autoOptIn: preference[0]?.enabled === true,
  };
}

/** A presentation-safe projection: counts and allowlisted statuses only. */
export async function presentationData() {
  const { sql } = getDb();
  const rows = await sql`
    SELECT 'this-week' AS section,q.status, count(*)::int AS count
    FROM weekly_quest_memberships m
    JOIN quests q ON q.owner_key=m.owner_key AND q.id=m.quest_id
    WHERE m.owner_key='local' AND m.week_start=${currentWorkspaceWeek()}
    GROUP BY q.status
    UNION ALL SELECT 'tasks',status,count(*)::int FROM quests WHERE owner_key='local' AND archived_at IS NULL GROUP BY status
    UNION ALL SELECT 'library',status,count(*)::int FROM content_items WHERE owner_key='local' GROUP BY status
    UNION ALL SELECT 'review',state,count(*)::int FROM movement_review_items WHERE owner_key='local' GROUP BY state
    ORDER BY section,status
  `;
  const allowed = new Set([
    "ready",
    "in_progress",
    "review",
    "queued",
    "running",
    "needs_review",
    "waiting",
    "backlog",
    "pending",
    "snoozed",
    "kept",
    "converted",
    "archived",
    "deleted",
    "deferred",
    "blocked",
    "paused",
    "failed",
    "completed",
    "done",
    "active",
    "open",
  ]);
  const statuses = (key: string) =>
    rows
      .filter((row) => row.section === key)
      .map((row) => ({
        status: String(row.status),
        count: Number(row.count),
      }))
      .filter((row) => allowed.has(row.status))
      .map((row) => ({
        status: row.status === "done" ? "completed" : row.status,
        count: row.count,
      }));
  return {
    navigation: [
      { href: "#this-week", label: "Hideout" },
      { href: "#tasks", label: "Tasks" },
      { href: "#library", label: "Library" },
      { href: "#review", label: "Review" },
    ],
    sections: [
      { key: "this-week", label: "This Week" },
      { key: "tasks", label: "Tasks" },
      { key: "library", label: "Library" },
      { key: "review", label: "Review" },
    ].map((section) => ({ ...section, statuses: statuses(section.key) })),
  };
}

export async function digestData() {
  const { sql } = getDb();
  const [suggestions, followUps, decisions, latest] = await Promise.all([
    sql`SELECT s.id,s.content_item_id AS "itemId", s.status, c.title, s.updated_at AS "updatedAt"
      FROM library_suggestions s JOIN content_items c ON c.id=s.content_item_id
      WHERE s.owner_key='local' AND s.status IN ('pending','awaiting_review')
      ORDER BY s.updated_at DESC LIMIT 50`,
    sql`SELECT id,person_id AS "personId", summary, follow_up_on AS "dueAt", follow_up_status AS state
      FROM person_interactions WHERE owner_key='local' AND follow_up_status IN ('pending','snoozed')
        AND follow_up_on <= m25_follow_up_date(now(),${followUpTimeZone()}) AND (follow_up_status<>'snoozed' OR follow_up_snoozed_until<=m25_follow_up_date(now(),${followUpTimeZone()})) ORDER BY follow_up_on LIMIT 50`,
    sql`SELECT r.id, r.created_at AS "createdAt",
        COALESCE(q.title, c.title, 'Unresolved agent decision') AS summary,
        '/runs/' || r.id AS href
      FROM agent_runs r
      LEFT JOIN quests q ON q.owner_key=r.owner_key AND q.id=r.quest_id
      LEFT JOIN content_items c ON c.owner_key=r.owner_key AND c.id=r.content_item_id
      WHERE r.owner_key='local' AND r.status='completed' AND r.review_state='pending'
      ORDER BY r.created_at LIMIT 50`,
    sql`SELECT payload FROM product_workflows
      WHERE owner_key='local' AND workflow_kind='review-digest'
      ORDER BY updated_at DESC, id DESC LIMIT 1`,
  ]);
  return {
    suggestions: suggestions.map((row) => ({
      ...row,
      href: `/library/${String(row.itemId)}#suggestions`,
    })),
    followUps: followUps.map((row) => ({
      ...row,
      href: `/library?view=people&person=${String(row.personId)}#interaction-${String(row.id)}`,
    })),
    decisions,
    digestCollection: latest[0]?.payload?.digestCollection ?? null,
  };
}

type DigestSchedule = { enabled: boolean; time: string };

export async function collectDigest(input: {
  requestId: string;
  dueKey: string;
  schedule: DigestSchedule;
}) {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$/.test(input.dueKey))
    throw new Error("The digest due key is invalid.");
  if (!/^[0-9]{2}:[0-9]{2}$/.test(input.schedule.time))
    throw new Error("The digest time is invalid.");
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`digest:${input.dueKey}`}, 931))`;
    const [claimed] = await tx`
      SELECT id, workflow_kind AS "workflowKind", request_id AS "requestId",
        status, payload, version, created_at AS "createdAt", updated_at AS "updatedAt"
      FROM product_workflows
      WHERE owner_key='local' AND workflow_kind='review-digest'
        AND payload->>'digestDueKey'=${input.dueKey}
      ORDER BY updated_at DESC, id DESC LIMIT 1
    `;
    if (claimed) return { workflow: mapWorkflow(claimed), collected: false };

    const [previous] = await tx`
      SELECT payload FROM product_workflows
      WHERE owner_key='local' AND workflow_kind='review-digest'
      ORDER BY updated_at DESC, id DESC LIMIT 1
    `;
    const [suggestions, followUps, decisions] = await Promise.all([
      tx`SELECT s.id,s.content_item_id AS "itemId", s.status, c.title, s.updated_at AS "updatedAt",
          '/library/' || s.content_item_id || '#suggestions' AS href
        FROM library_suggestions s JOIN content_items c ON c.id=s.content_item_id
        WHERE s.owner_key='local' AND s.status IN ('pending','awaiting_review')
        ORDER BY s.updated_at DESC LIMIT 50`,
      tx`SELECT id,person_id AS "personId", summary, follow_up_on AS "dueAt", follow_up_status AS state,
          '/library?view=people&person=' || person_id || '#interaction-' || id AS href
        FROM person_interactions
        WHERE owner_key='local' AND follow_up_status IN ('pending','snoozed')
          AND follow_up_on <= m25_follow_up_date(now(),${followUpTimeZone()}) AND (follow_up_status<>'snoozed' OR follow_up_snoozed_until<=m25_follow_up_date(now(),${followUpTimeZone()})) ORDER BY follow_up_on LIMIT 50`,
      tx`SELECT r.id, r.created_at AS "createdAt",
          COALESCE(q.title, c.title, 'Unresolved agent decision') AS summary,
          '/runs/' || r.id AS href
        FROM agent_runs r
        LEFT JOIN quests q ON q.owner_key=r.owner_key AND q.id=r.quest_id
        LEFT JOIN content_items c ON c.owner_key=r.owner_key AND c.id=r.content_item_id
        WHERE r.owner_key='local' AND r.status='completed' AND r.review_state='pending'
        ORDER BY r.created_at LIMIT 50`,
    ]);
    const collection = {
      dueKey: input.dueKey,
      collectedAt: new Date().toISOString(),
      suggestions,
      followUps,
      decisions,
    };
    const payload = {
      ...((previous?.payload ?? {}) as Record<string, unknown>),
      schedule: input.schedule,
      digestDueKey: input.dueKey,
      digestCollection: collection,
    };
    const [row] = await tx`
      INSERT INTO product_workflows
        (id, owner_key, workflow_kind, request_id, status, payload)
      VALUES (${randomUUID()}, 'local', 'review-digest', ${input.requestId},
        'collected', ${JSON.stringify(payload)}::jsonb)
      ON CONFLICT (request_id) DO UPDATE SET updated_at=product_workflows.updated_at
      RETURNING id, workflow_kind AS "workflowKind", request_id AS "requestId",
        status, payload, version, created_at AS "createdAt", updated_at AS "updatedAt"
    `;
    return { workflow: mapWorkflow(row), collected: true };
  });
}

export async function verifiedBackups() {
  const { sql } = getDb();
  return sql`SELECT id, backup_label AS "backupLabel", checksum_sha256 AS checksum,
    captured_at AS "capturedAt", restored_at AS "restoredAt",
    (SELECT coalesce(jsonb_object_agg(entry.key,entry.value),'{}'::jsonb)
     FROM jsonb_each(CASE WHEN jsonb_typeof(included)='object' THEN included ELSE '{}'::jsonb END) AS entry
     WHERE jsonb_typeof(entry.value)='number' AND entry.key IN (
       'content_item','attachment','project','milestone','quest','quest_group','quest_prerequisite',
       'source_link','project_event','companion','attempt','run_event','artifact','note_relation',
       'collection','collection_member','interaction','person','review_item','review_source'
     )) AS included,verifier, verified_at AS "verifiedAt"
    FROM verified_backup_receipts WHERE owner_key='local' AND verified=true AND verifier='momentum-bundle-verifier/1'
    ORDER BY captured_at DESC LIMIT 25`;
}
