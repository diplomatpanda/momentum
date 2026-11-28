import { createHash } from "node:crypto";
import { getDb } from "./client";
import { recordProjectEvent } from "./project-events";
import { recordQuestEvent } from "./quest-events";
import { mapQuestRow } from "./workspace-projections";
import {
  WorkspaceError,
  type Project,
  type Quest,
  type QuestStatus,
} from "../workspace";
import type { Priority, TargetWindow } from "../portfolio";
import { openRunPredicate } from "./run-state";

type Row = Record<string, unknown>;
type Operation = {
  kind: "project" | "quest";
  id: string;
  version: number;
  patch: {
    status?: QuestStatus;
    priority?: Priority;
    targetWindow?: TargetWindow;
  };
};
export type PortfolioBatchInput = {
  requestId: string;
  operations: Operation[];
};
export type PortfolioConflict = {
  kind: "project" | "quest";
  id: string;
  reason: "stale" | "active_run" | "archived" | "invalid_transition";
  expectedVersion: number;
  currentVersion: number | null;
  current: Project | Quest | null;
};
export type PortfolioBatchResult = {
  requestId: string;
  replayed: boolean;
  outcome: "applied" | "partial" | "conflict";
  applied: Array<{ kind: "project" | "quest"; id: string; version: number }>;
  conflicts: PortfolioConflict[];
};

export class PortfolioBatchError extends WorkspaceError {
  constructor(
    message: string,
    status: 400 | 404 | 409 = 409,
    readonly reason?: "request_reuse_mismatch",
  ) {
    super(message, status);
    this.name = "PortfolioBatchError";
  }
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, entry]) => [key, canonical(entry)]),
    );
  }
  return value;
}
function fingerprint(input: PortfolioBatchInput) {
  const normalized = {
    operations: [...input.operations]
      .map((operation) => ({
        kind: operation.kind,
        id: operation.id,
        version: operation.version,
        patch: operation.patch,
      }))
      .sort((a, b) => `${a.kind}:${a.id}`.localeCompare(`${b.kind}:${b.id}`)),
  };
  return createHash("sha256")
    .update(JSON.stringify(canonical(normalized)))
    .digest("hex");
}
function priority(value: unknown): Priority {
  const parsed = Number(value ?? 0);
  return ([0, 1, 2, 3, 4] as const).includes(parsed as Priority)
    ? (parsed as Priority)
    : 0;
}
function dateOnly(value: unknown) {
  return value == null ? null : String(value).slice(0, 10);
}
function mapProject(row: Row): Project {
  return {
    id: String(row.id),
    name: String(row.name),
    description: String(row.description ?? ""),
    state: String(row.state) as Project["state"],
    archivedFromState: row.archived_from_state
      ? (String(row.archived_from_state) as Exclude<
          Project["state"],
          "archived"
        >)
      : null,
    checkpoint: row.checkpoint_at
      ? {
          lastDecision: String(row.last_decision ?? ""),
          nextAction: String(row.next_action ?? ""),
          savedAt: String(row.checkpoint_at),
        }
      : null,
    resumeQuestId: row.resume_quest_id ? String(row.resume_quest_id) : null,
    priority: priority(row.priority),
    targetStartDate: dateOnly(row.target_start_date),
    targetEndDate: dateOnly(row.target_end_date),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    version: Number(row.version),
    sourceTemplate:
      row.source_template_id &&
      row.source_template_kind &&
      row.source_template_version
        ? {
            id: String(row.source_template_id),
            kind: String(row.source_template_kind) as "project" | "quest",
            version: Number(row.source_template_version),
          }
        : null,
    parentProjectId: row.parent_project_id
      ? String(row.parent_project_id)
      : null,
    parentProjectName: row.parent_project_name
      ? String(row.parent_project_name)
      : null,
    areaId: row.area_id ? String(row.area_id) : null,
    directAreaId: row.area_id ? String(row.area_id) : null,
    areaName: row.area_name ? String(row.area_name) : null,
    inheritedArea: false,
    breadcrumbs: [],
  };
}
function activeRun(row: Row) {
  return row.active_run_id
    ? { id: String(row.active_run_id), status: String(row.active_run_status) }
    : null;
}

export async function applyPortfolioBatch(input: PortfolioBatchInput) {
  const { sql } = getDb();
  const hash = fingerprint(input);
  const lockKey = `momentum:portfolio:local:${input.requestId}`;
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}::text, 131))`;
    const [receipt] = await tx`
      SELECT fingerprint, http_status, result_json
      FROM portfolio_batch_receipts
      WHERE owner_key='local' AND request_id=${input.requestId}
      FOR UPDATE
    `;
    if (receipt) {
      if (String(receipt.fingerprint) !== hash)
        throw new PortfolioBatchError(
          "Request ID was already used for a different batch.",
          409,
          "request_reuse_mismatch",
        );
      const result = receipt.result_json as PortfolioBatchResult;
      return {
        status: Number(receipt.http_status),
        result: { ...result, replayed: true },
      };
    }

    const questOps = input.operations.filter(
      (operation) => operation.kind === "quest",
    );
    const projectOps = input.operations.filter(
      (operation) => operation.kind === "project",
    );
    const allIds = new Set(
      input.operations.map((operation) => `${operation.kind}:${operation.id}`),
    );
    if (allIds.size !== input.operations.length)
      throw new PortfolioBatchError(
        "A batch cannot contain duplicate targets.",
        400,
      );

    for (const operation of [...questOps].sort((a, b) =>
      a.id.localeCompare(b.id),
    )) {
      const [row] =
        await tx`SELECT * FROM quests WHERE id=${operation.id} AND owner_key='local'`;
      if (!row) throw new PortfolioBatchError("Quest not found.", 404);
    }
    for (const operation of [...projectOps].sort((a, b) =>
      a.id.localeCompare(b.id),
    )) {
      const [row] =
        await tx`SELECT id FROM projects WHERE id=${operation.id} AND owner_key='local'`;
      if (!row) throw new PortfolioBatchError("Project not found.", 404);
    }
    const lockedQuests = new Map<string, Row>();
    for (const operation of [...questOps].sort((a, b) =>
      a.id.localeCompare(b.id),
    )) {
      const [row] =
        await tx`SELECT q.*, r.id AS active_run_id, r.status AS active_run_status
        FROM quests q LEFT JOIN LATERAL (
          SELECT r_latest.id,r_latest.status FROM agent_runs r_latest
          WHERE r_latest.owner_key='local' AND r_latest.quest_id=q.id
            AND ${openRunPredicate(tx, "r_latest")}
          ORDER BY r_latest.created_at DESC,r_latest.id DESC LIMIT 1
        ) r ON true
        WHERE q.id=${operation.id} AND q.owner_key='local' FOR UPDATE OF q`;
      if (!row) throw new PortfolioBatchError("Quest not found.", 404);
      lockedQuests.set(operation.id, row as Row);
    }
    const projectIds = new Set<string>(
      projectOps.map((operation) => operation.id),
    );
    // Derive dependent project locks from the already-locked quest snapshot;
    // an unlocked pre-read can be stale during a relink.
    for (const row of lockedQuests.values())
      if (row.project_id) projectIds.add(String(row.project_id));
    const lockedProjects = new Map<string, Row>();
    for (const id of [...projectIds].sort()) {
      const [row] =
        await tx`SELECT * FROM projects WHERE id=${id} AND owner_key='local' FOR UPDATE`;
      if (!row) throw new PortfolioBatchError("Project not found.", 404);
      lockedProjects.set(id, row as Row);
    }
    const applied: PortfolioBatchResult["applied"] = [];
    const conflicts: PortfolioConflict[] = [];
    for (const operation of input.operations) {
      const row =
        operation.kind === "quest"
          ? lockedQuests.get(operation.id)
          : lockedProjects.get(operation.id);
      if (!row) throw new PortfolioBatchError("Target not found.", 404);
      const currentVersion = Number(row.version);
      const current =
        operation.kind === "quest" ? mapQuestRow(row) : mapProject(row);
      if (currentVersion !== operation.version) {
        conflicts.push({
          kind: operation.kind,
          id: operation.id,
          reason: "stale",
          expectedVersion: operation.version,
          currentVersion,
          current,
        });
        continue;
      }
      if (operation.kind === "quest") {
        const run = activeRun(row);
        const project = row.project_id
          ? lockedProjects.get(String(row.project_id))
          : null;
        if (project?.state === "archived") {
          conflicts.push({
            kind: operation.kind,
            id: operation.id,
            reason: "archived",
            expectedVersion: operation.version,
            currentVersion,
            current,
          });
          continue;
        }
        if (operation.patch.status !== undefined && run) {
          conflicts.push({
            kind: operation.kind,
            id: operation.id,
            reason: "active_run",
            expectedVersion: operation.version,
            currentVersion,
            current,
          });
          continue;
        }
        const target = operation.patch.targetWindow;
        const nextPriority = operation.patch.priority ?? priority(row.priority);
        const nextStart =
          target === undefined ? dateOnly(row.target_start_date) : target.start;
        const nextEnd =
          target === undefined ? dateOnly(row.target_end_date) : target.end;
        const [updated] = await tx`UPDATE quests SET
          status=${operation.patch.status ?? String(row.status)},
          priority=${nextPriority}, target_start_date=${nextStart}, target_end_date=${nextEnd},
          updated_at=${new Date().toISOString()}, version=version+1
          WHERE id=${operation.id} AND owner_key='local' AND version=${operation.version}
          RETURNING *`;
        if (!updated)
          throw new PortfolioBatchError("Quest changed during batch.", 409);
        const payload = {
          requestId: input.requestId,
          previous: {
            status: row.status,
            priority: priority(row.priority),
            targetWindow: {
              start: dateOnly(row.target_start_date),
              end: dateOnly(row.target_end_date),
            },
          },
          next: {
            status: updated.status,
            priority: priority(updated.priority),
            targetWindow: {
              start: dateOnly(updated.target_start_date),
              end: dateOnly(updated.target_end_date),
            },
          },
          source: "portfolio_batch",
        };
        if (updated.project_id)
          await recordProjectEvent(
            tx,
            String(updated.project_id),
            "portfolio_batch_applied",
            { questId: operation.id, ...payload },
          );
        else
          await recordQuestEvent(
            tx,
            operation.id,
            "portfolio_batch_applied",
            payload,
            input.requestId,
          );
        applied.push({
          kind: operation.kind,
          id: operation.id,
          version: Number(updated.version),
        });
      } else {
        const target = operation.patch.targetWindow;
        const nextPriority = operation.patch.priority ?? priority(row.priority);
        const nextStart =
          target === undefined ? dateOnly(row.target_start_date) : target.start;
        const nextEnd =
          target === undefined ? dateOnly(row.target_end_date) : target.end;
        const [updated] =
          await tx`UPDATE projects SET priority=${nextPriority}, target_start_date=${nextStart}, target_end_date=${nextEnd}, updated_at=${new Date().toISOString()}, version=version+1 WHERE id=${operation.id} AND owner_key='local' AND version=${operation.version} RETURNING *`;
        if (!updated)
          throw new PortfolioBatchError("Project changed during batch.", 409);
        await recordProjectEvent(tx, operation.id, "portfolio_batch_applied", {
          requestId: input.requestId,
          previous: {
            priority: priority(row.priority),
            targetWindow: {
              start: dateOnly(row.target_start_date),
              end: dateOnly(row.target_end_date),
            },
          },
          next: {
            priority: priority(updated.priority),
            targetWindow: {
              start: dateOnly(updated.target_start_date),
              end: dateOnly(updated.target_end_date),
            },
          },
          source: "portfolio_batch",
        });
        applied.push({
          kind: operation.kind,
          id: operation.id,
          version: Number(updated.version),
        });
      }
    }
    const result: PortfolioBatchResult = {
      requestId: input.requestId,
      replayed: false,
      outcome:
        conflicts.length === 0
          ? "applied"
          : applied.length
            ? "partial"
            : "conflict",
      applied,
      conflicts,
    };
    const status = result.outcome === "conflict" ? 409 : 200;
    await tx`INSERT INTO portfolio_batch_receipts (owner_key, request_id, fingerprint, http_status, result_json) VALUES ('local', ${input.requestId}, ${hash}, ${status}, ${JSON.stringify(result)}::text::jsonb)`;
    return { status, result };
  });
}
