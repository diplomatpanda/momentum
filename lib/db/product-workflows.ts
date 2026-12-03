import "server-only";

import { getDb } from "./client";
import { retiredOfflineWorkflowMessage } from "../offline-workflow-retirement";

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

export const RETIRED_WORKFLOW_MESSAGE = retiredOfflineWorkflowMessage;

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
