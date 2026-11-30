import { createHash } from "node:crypto";
import { canonicalQuestSourceProjection } from "../coordinator-codec";
import { canonicalJson } from "../../scripts/m20-canonical-json.mjs";
import {
  MOVEMENT_MAX_BYTES,
  movementSourceKind,
  type MovementMode,
  type MovementSource,
  type MovementSourceRef,
  type MovementTarget,
  type ReviewedMovementTarget,
} from "../movement-contract";
import type { getDb } from "./client";

type Tx = ReturnType<typeof getDb>["sql"];

function source(
  ref: MovementSourceRef,
  row: Record<string, unknown>,
  title: string,
  body: string,
  href: string,
): MovementSource | undefined {
  if (Buffer.byteLength(body) > MOVEMENT_MAX_BYTES) return;
  const version = Number(row.version);
  const checksum = createHash("sha256").update(body, "utf8").digest("hex");
  if (
    (ref.version !== undefined && version !== ref.version) ||
    (ref.checksum !== undefined && checksum !== ref.checksum)
  )
    return;
  return {
    kind: ref.kind,
    id: String(row.id),
    version,
    checksum,
    title,
    body,
    href,
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : row.updated_at == null
          ? null
          : String(row.updated_at),
  };
}

async function readSource(
  tx: Tx,
  ref: MovementSourceRef,
  options: { allowReview?: boolean } = {},
) {
  if (ref.kind === "library") {
    const [row] =
      await tx`SELECT id,version,title,body,updated_at FROM content_items
      WHERE id=${ref.id} AND owner_key='local' AND status='active'
        AND (${options.allowReview === true} OR kind <> 'Review')
        AND octet_length(body)<=${MOVEMENT_MAX_BYTES}`;
    if (row)
      return source(
        ref,
        row,
        String(row.title),
        String(row.body),
        `/library/${row.id}`,
      );
    return;
  }
  if (ref.kind === "project" || ref.kind === "project_checkpoint") {
    const [row] =
      await tx`SELECT id,version,name,description,state,checkpoint_at,last_decision,next_action,updated_at
      FROM projects WHERE id=${ref.id} AND owner_key='local' AND state<>'archived'`;
    if (!row) return;
    const title = String(row.name);
    const href = `/quests/projects/${row.id}`;
    if (ref.kind === "project") {
      return source(
        ref,
        row,
        title,
        canonicalJson({
          name: title,
          description: String(row.description ?? ""),
          state: String(row.state),
        }),
        href,
      );
    }
    const decision = String(row.last_decision ?? "").trim();
    const next = String(row.next_action ?? "").trim();
    if (!row.checkpoint_at || (!decision && !next)) return;
    return source(
      ref,
      row,
      `${title} checkpoint`,
      [
        `Decision: ${decision || "Not recorded."}`,
        `Next action: ${next || "Not recorded."}`,
      ].join("\n"),
      href,
    );
  }
  if (ref.kind === "quest") {
    const [row] =
      await tx`SELECT q.id,q.version,q.project_id,q.title,q.notes,q.estimate_minutes,
      q.status,q.blocked_reason,q.parent_quest_id,q.milestone_id,q.updated_at FROM quests q
      LEFT JOIN projects p ON p.id=q.project_id AND p.owner_key=q.owner_key
      WHERE q.id=${ref.id} AND q.owner_key='local'
        AND (q.project_id IS NULL OR p.state<>'archived')`;
    if (!row) return;
    const body = canonicalJson(
      canonicalQuestSourceProjection({
        kind: "quest",
        id: String(row.id),
        version: Number(row.version),
        projectId: row.project_id == null ? null : String(row.project_id),
        title: String(row.title),
        notes: String(row.notes ?? ""),
        estimateMinutes:
          row.estimate_minutes == null ? null : Number(row.estimate_minutes),
        status: row.status as Parameters<
          typeof canonicalQuestSourceProjection
        >[0]["status"],
        blockedReason:
          row.blocked_reason == null ? null : String(row.blocked_reason),
        parentQuestId:
          row.parent_quest_id == null ? null : String(row.parent_quest_id),
        milestoneId: row.milestone_id == null ? null : String(row.milestone_id),
      }),
    );
    return source(ref, row, String(row.title), body, `/tasks/${row.id}`);
  }
  if (ref.kind === "run") {
    const [row] =
      await tx`SELECT r.id,r.version,r.status,r.review_state,r.updated_at,
      COALESCE(q.title,c.title,'Movement run') AS title
      FROM agent_runs r
      LEFT JOIN quests q ON q.id=r.quest_id AND q.owner_key=r.owner_key
      LEFT JOIN content_items c ON c.id=r.content_item_id AND c.owner_key=r.owner_key
      WHERE r.id=${ref.id} AND r.owner_key='local'
        AND NOT (r.scope ? 'peopleContext')
        AND r.run_kind IN ('quest','library_enrichment','assistant_guide',
          'assistant_guide_live','assistant_briefing','assistant_coordinator')`;
    if (row)
      return source(
        ref,
        row,
        String(row.title),
        canonicalJson({
          title: String(row.title),
          status: String(row.status),
          reviewState:
            row.review_state == null ? null : String(row.review_state),
        }),
        `/runs/${row.id}`,
      );
  }
}

export async function readMovementSources(
  tx: Tx,
  selected: MovementSourceRef[],
  options: { allowReview?: boolean } = {},
) {
  const sources: MovementSource[] = [];
  const unresolved: MovementSourceRef[] = [];
  for (const ref of selected) {
    const resolved = await readSource(tx, ref, options);
    if (resolved) sources.push(resolved);
    else unresolved.push(ref);
  }
  return { sources, unresolved };
}

export async function readMovementTarget(
  tx: Tx,
  target: MovementTarget | null,
): Promise<ReviewedMovementTarget | null> {
  if (!target || target.kind !== "existing_project") return target;
  const [row] = await tx`SELECT id,name,version FROM projects
    WHERE id=${target.projectId} AND owner_key='local' AND state='active'`;
  return row
    ? {
        kind: "existing_project",
        projectId: String(row.id),
        version: Number(row.version),
        title: String(row.name),
      }
    : null;
}

export async function listMovementSources(tx: Tx, mode: MovementMode) {
  const [library, projects, quests, runs] = await Promise.all([
    tx`SELECT id,title,version,updated_at FROM content_items
      WHERE owner_key='local' AND status='active' AND kind <> 'Review'
      ORDER BY updated_at DESC,id LIMIT 25`,
    tx`SELECT id,name,state,checkpoint_at,version,updated_at FROM projects
      WHERE owner_key='local' AND state<>'archived' ORDER BY updated_at DESC,id LIMIT 25`,
    tx`SELECT q.id,q.title,q.version,q.updated_at FROM quests q LEFT JOIN projects p ON p.id=q.project_id
      AND p.owner_key=q.owner_key WHERE q.owner_key='local'
      AND (q.project_id IS NULL OR p.state<>'archived') ORDER BY q.updated_at DESC,q.id LIMIT 25`,
    mode === "coordinator"
      ? []
      : tx`SELECT r.id,r.version,r.updated_at,
      COALESCE(q.title,c.title,'Movement run') AS title
      FROM agent_runs r
      LEFT JOIN quests q ON q.id=r.quest_id AND q.owner_key=r.owner_key
      LEFT JOIN content_items c ON c.id=r.content_item_id AND c.owner_key=r.owner_key
      WHERE r.owner_key='local'
        AND NOT (r.scope ? 'peopleContext')
        AND r.run_kind IN ('quest','library_enrichment','assistant_guide',
          'assistant_guide_live','assistant_briefing','assistant_coordinator')
      ORDER BY r.created_at DESC,r.id LIMIT 25`,
  ]);
  const picker = (
    kind: MovementSourceRef["kind"],
    id: unknown,
    title: unknown,
    prefix: string,
    version: unknown,
  ) => ({
    kind,
    id: String(id),
    title: String(title),
    href: prefix + String(id),
    version: Number(version),
  });
  const options = [
    ...library.map((row) =>
      picker("library", row.id, row.title, "/library/", row.version),
    ),
    ...projects.map((row) =>
      picker("project", row.id, row.name, "/quests/projects/", row.version),
    ),
    ...projects
      .filter((row) => row.checkpoint_at)
      .map((row) =>
        picker(
          "project_checkpoint",
          row.id,
          `${row.name} checkpoint`,
          "/quests/projects/",
          row.version,
        ),
      ),
    ...quests.map((row) =>
      picker("quest", row.id, row.title, "/quests/", row.version),
    ),
    ...runs.map((row) =>
      picker("run", row.id, row.title, "/runs/", row.version),
    ),
  ];
  let briefingScope = {
    available: false,
    lastBriefingAt: null as string | null,
    changedSourceKeys: [] as string[],
  };
  if (mode === "briefing") {
    const [last] = await tx`
      SELECT finished_at, scope
      FROM agent_runs
      WHERE owner_key='local' AND run_kind='assistant_briefing'
        AND status='completed' AND review_state='accepted'
      ORDER BY finished_at DESC NULLS LAST, id DESC
      LIMIT 1
    `;
    const saved = last?.scope as { guideSources?: unknown } | undefined;
    const previous = Array.isArray(saved?.guideSources)
      ? saved.guideSources
      : [];
    const previousVersions = new Map(
      previous.flatMap((value) => {
        if (!value || typeof value !== "object") return [];
        const item = value as Record<string, unknown>;
        return typeof item.kind === "string" &&
          typeof item.id === "string" &&
          Number.isSafeInteger(Number(item.version))
          ? [[`${item.kind}:${item.id}`, Number(item.version)] as const]
          : [];
      }),
    );
    const changedSourceKeys = options
      .filter(({ kind, id, version }) => {
        const previousVersion = previousVersions.get(`${kind}:${id}`);
        return previousVersion !== undefined && version > previousVersion;
      })
      .map(({ kind, id }) => `${kind}:${id}`);
    briefingScope = {
      available: Boolean(last),
      lastBriefingAt: last?.finished_at ? String(last.finished_at) : null,
      changedSourceKeys,
    };
  }
  return {
    sources: options.filter(({ kind }) => movementSourceKind(mode, kind)),
    projects: projects
      .filter((row) => row.state === "active")
      .map((row) => ({ id: String(row.id), name: String(row.name) })),
    ...(mode === "briefing" ? { briefingScope } : {}),
  };
}
