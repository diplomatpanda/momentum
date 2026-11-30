import "server-only";

import { randomUUID } from "node:crypto";
import { getDb } from "./client";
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
      if (row.workflowKind !== input.kind) throw new Error("Request ID belongs to another workflow.");
      if (input.expectedVersion !== undefined && row.version !== input.expectedVersion)
        throw new Error("This workflow changed in another tab.");
      const [updated] = await tx`
        UPDATE product_workflows
        SET payload=${JSON.stringify(input.payload)}::jsonb, status=${status},
            version=version+1, updated_at=now()
        WHERE id=${row.id}
        RETURNING id, workflow_kind AS "workflowKind", request_id AS "requestId",
          status, payload, version, created_at AS "createdAt", updated_at AS "updatedAt"
      `;
      return { workflow: mapWorkflow(updated), created: false };
    }
    const [created] = await tx`
      INSERT INTO product_workflows
        (id, owner_key, workflow_kind, request_id, status, payload)
      VALUES (${randomUUID()}, 'local', ${input.kind}, ${input.requestId}, ${status}, ${JSON.stringify(input.payload)}::jsonb)
      RETURNING id, workflow_kind AS "workflowKind", request_id AS "requestId",
        status, payload, version, created_at AS "createdAt", updated_at AS "updatedAt"
    `;
    return { workflow: mapWorkflow(created), created: true };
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
    SELECT id, event_kind AS "eventKind", subject_type AS "subjectType",
      subject_id AS "subjectId", summary, metadata, occurred_at AS "occurredAt"
    FROM product_activity_events WHERE owner_key='local'
    ORDER BY occurred_at DESC, id DESC LIMIT ${Math.min(Math.max(limit, 1), 250)}
  `;
  return rows.map((row) => ({ ...row, occurredAt: new Date(String(row.occurredAt)).toISOString() }));
}

export async function weeklyCloseoutData(weekStart = currentWorkspaceWeek()) {
  const { sql } = getDb();
  const rows = await sql`
    SELECT m.position, q.id, q.title, q.status, q.notes,
      p.id AS "projectId", p.name AS "projectName"
    FROM weekly_quest_memberships m
    LEFT JOIN quests q ON q.id=m.quest_id AND q.owner_key=m.owner_key
    LEFT JOIN projects p ON p.id=q.project_id AND p.owner_key=q.owner_key
    WHERE m.owner_key='local' AND m.week_start=${weekStart} AND m.quest_id IS NOT NULL
    ORDER BY m.position
  `;
  return { weekStart, items: rows };
}

export async function workSessionChoices(weekStart = currentWorkspaceWeek()) {
  const { sql } = getDb();
  return sql`
    SELECT q.id, q.title, q.status, q.estimate_minutes AS "estimateMinutes",
      q.project_id AS "projectId", p.name AS "projectName", m.position
    FROM weekly_quest_memberships m
    JOIN quests q ON q.id=m.quest_id AND q.owner_key=m.owner_key
    LEFT JOIN projects p ON p.id=q.project_id AND p.owner_key=q.owner_key
    WHERE m.owner_key='local' AND m.week_start=${weekStart}
      AND q.archived_at IS NULL AND q.status NOT IN ('done','completed')
    ORDER BY m.position
  `;
}

export async function handoffChoices() {
  const { sql } = getDb();
  return sql`
    SELECT id, name, description, state, last_decision AS "lastDecision",
      next_action AS "nextAction", updated_at AS "updatedAt"
    FROM projects WHERE owner_key='local' AND state <> 'archived'
    ORDER BY priority DESC, updated_at DESC, name
  `;
}

export async function sourceImpactChoices(contentItemId?: string) {
  const { sql } = getDb();
  if (!contentItemId) return sql`
    SELECT id, title, kind, version, updated_at AS "updatedAt"
    FROM content_items WHERE owner_key='local' AND status <> 'archived'
    ORDER BY updated_at DESC LIMIT 50
  `;
  const [item] = await sql`
    SELECT id, title, kind, version, body, updated_at AS "updatedAt"
    FROM content_items WHERE owner_key='local' AND id=${contentItemId}
  `;
  const links = await sql`
    SELECT 'project' AS "subjectType", p.id, p.name AS title
    FROM project_library_items x JOIN projects p ON p.id=x.project_id
    WHERE x.owner_key='local' AND x.content_item_id=${contentItemId}
    UNION ALL
    SELECT 'quest' AS "subjectType", q.id, q.title
    FROM quest_library_items x JOIN quests q ON q.id=x.quest_id
    WHERE x.owner_key='local' AND x.content_item_id=${contentItemId}
    ORDER BY title
  `;
  return { item, links };
}

export async function outcomeSummary() {
  const { sql } = getDb();
  return sql`
    SELECT COALESCE(ar.run_kind, 'unknown') AS "taskType",
      COALESCE(a.name, 'Unknown companion') AS companion,
      count(*)::int AS reviews,
      count(*) FILTER (WHERE ar.review_state='accepted')::int AS accepted,
      count(*) FILTER (WHERE ar.review_state IN ('changes_requested','rejected'))::int AS revised
    FROM agent_runs ar LEFT JOIN agents a ON a.id=ar.agent_id
    WHERE ar.owner_key='local' AND ar.review_state IS NOT NULL
    GROUP BY ar.run_kind, a.name ORDER BY reviews DESC
  `;
}

export async function digestData() {
  const { sql } = getDb();
  const [suggestions, followUps] = await Promise.all([
    sql`SELECT s.id, s.status, c.title, s.updated_at AS "updatedAt"
      FROM library_suggestions s JOIN content_items c ON c.id=s.content_item_id
      WHERE s.owner_key='local' AND s.status IN ('pending','awaiting_review') ORDER BY s.updated_at DESC LIMIT 50`,
    sql`SELECT id, summary, follow_up_on AS "dueAt", follow_up_status AS state
      FROM person_interactions WHERE owner_key='local' AND follow_up_status IN ('pending','snoozed')
        AND follow_up_on <= current_date ORDER BY follow_up_on LIMIT 50`,
  ]);
  return { suggestions, followUps };
}

export async function verifiedBackups() {
  const { sql } = getDb();
  return sql`SELECT id, backup_label AS "backupLabel", checksum_sha256 AS checksum,
    captured_at AS "capturedAt", restored_at AS "restoredAt", included,
    verifier, verified_at AS "verifiedAt"
    FROM verified_backup_receipts WHERE owner_key='local' AND verified=true
    ORDER BY captured_at DESC LIMIT 25`;
}

export async function createVerifiedBackupReceipt(input: {
  requestId: string;
  backupLabel: string;
  checksum: string;
  capturedAt: string;
  restoredAt?: string | null;
  included?: Record<string, unknown>;
  verifier: string;
}) {
  const { sql } = getDb();
  const [row] = await sql`
    INSERT INTO verified_backup_receipts
      (id, request_id, backup_label, checksum_sha256, captured_at, restored_at,
       included, verified, verifier, verified_at)
    VALUES (${randomUUID()}, ${input.requestId}, ${input.backupLabel}, ${input.checksum},
      ${input.capturedAt}, ${input.restoredAt ?? null}, ${JSON.stringify(input.included ?? {})}::jsonb,
      true, ${input.verifier}, now())
    ON CONFLICT (request_id) DO NOTHING
    RETURNING id, backup_label AS "backupLabel", checksum_sha256 AS checksum,
      captured_at AS "capturedAt", restored_at AS "restoredAt", included,
      verifier, verified_at AS "verifiedAt"
  `;
  if (!row) {
    const [existing] = await sql`
      SELECT id, backup_label AS "backupLabel", checksum_sha256 AS checksum,
        captured_at AS "capturedAt", restored_at AS "restoredAt", included,
        verifier, verified_at AS "verifiedAt"
      FROM verified_backup_receipts WHERE owner_key='local' AND request_id=${input.requestId}
    `;
    if (!existing || String(existing.checksum) !== input.checksum)
      throw new Error("This request ID belongs to a different backup receipt.");
    return existing;
  }
  await recordActivity({ eventKind: "recovery.verified", subjectType: "backup", subjectId: row.id, summary: `Verified backup ${input.backupLabel}` });
  return row;
}
