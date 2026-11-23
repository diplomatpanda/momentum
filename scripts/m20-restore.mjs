import { canonicalJson, validateBundle } from "./m20-export.mjs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RESTORE_ORDER = [
  "content_item",
  "project",
  "milestone",
  "quest",
  "quest_prerequisite",
  "source_link",
  "project_event",
  "companion",
  "attempt",
  "run_event",
  "artifact",
];

const TARGET_TABLES = [
  "content_items",
  "projects",
  "project_milestones",
  "quests",
  "quest_prerequisites",
  "project_library_items",
  "quest_library_items",
  "project_events",
  "agent_runs",
  "run_events",
  "run_artifacts",
];

function rowKey(row) {
  return `${row.type}:${row.id}`;
}

function iso(value) {
  return value == null
    ? null
    : value instanceof Date
      ? value.toISOString()
      : String(value);
}

function number(value) {
  return Number(value);
}

function mapDbRows(type, rows) {
  return rows.map((row) => {
    const record =
      type === "content_item"
        ? {
            id: String(row.id),
            requestId: String(row.request_id),
            kind: String(row.kind),
            title: String(row.title),
            body: String(row.body),
            originalUrl:
              row.original_url == null ? null : String(row.original_url),
            userComment:
              row.user_comment == null ? null : String(row.user_comment),
            originalBody:
              row.original_body == null ? null : String(row.original_body),
            originalUserComment:
              row.original_user_comment == null
                ? null
                : String(row.original_user_comment),
            tags: row.tags ?? [],
            status: String(row.status),
            capturedAt: iso(row.captured_at),
            archivedAt: iso(row.archived_at),
            createdAt: iso(row.created_at),
            updatedAt: iso(row.updated_at),
            version: number(row.version),
          }
        : type === "project"
          ? {
              id: String(row.id),
              requestId: String(row.request_id),
              name: String(row.name),
              description: String(row.description),
              state: String(row.state),
              archivedFromState:
                row.archived_from_state == null
                  ? null
                  : String(row.archived_from_state),
              lastDecision: String(row.last_decision),
              nextAction: String(row.next_action),
              checkpointAt: iso(row.checkpoint_at),
              createdAt: iso(row.created_at),
              updatedAt: iso(row.updated_at),
              version: number(row.version),
            }
          : type === "milestone"
            ? {
                id: String(row.id),
                requestId: String(row.request_id),
                projectId: String(row.project_id),
                title: String(row.title),
                position: number(row.position),
                completedAt: iso(row.completed_at),
                version: number(row.version),
              }
            : type === "quest"
              ? {
                  id: String(row.id),
                  requestId: String(row.request_id),
                  projectId:
                    row.project_id == null ? null : String(row.project_id),
                  title: String(row.title),
                  notes: String(row.notes),
                  estimateMinutes:
                    row.estimate_minutes == null
                      ? null
                      : number(row.estimate_minutes),
                  status: String(row.status),
                  blockedReason:
                    row.blocked_reason == null
                      ? null
                      : String(row.blocked_reason),
                  sourceItemId:
                    row.source_item_id == null
                      ? null
                      : String(row.source_item_id),
                  createdAt: iso(row.created_at),
                  updatedAt: iso(row.updated_at),
                  version: number(row.version),
                }
              : type === "quest_prerequisite"
                ? {
                    id: String(row.id),
                    requestId: String(row.request_id),
                    projectId: String(row.project_id),
                    questId: String(row.quest_id),
                    prerequisiteQuestId: String(row.prerequisite_quest_id),
                    version: number(row.version),
                    createdAt: iso(row.created_at),
                    removedAt: iso(row.removed_at),
                    removeRequestId:
                      row.remove_request_id == null
                        ? null
                        : String(row.remove_request_id),
                  }
                : type === "source_link"
                  ? row.target_type === "project"
                    ? {
                        id: `project:${row.project_id}:item:${row.item_id}`,
                        targetType: "project",
                        targetId: String(row.project_id),
                        itemId: String(row.item_id),
                        createdAt: iso(row.created_at),
                      }
                    : {
                        id: `quest:${row.quest_id}:item:${row.item_id}`,
                        targetType: "quest",
                        targetId: String(row.quest_id),
                        itemId: String(row.item_id),
                        createdAt: iso(row.created_at),
                      }
                  : type === "project_event"
                    ? {
                        id: String(row.id),
                        projectId: String(row.project_id),
                        eventType: String(row.event_type),
                        payload: row.payload,
                        createdAt: iso(row.created_at),
                      }
                    : type === "attempt"
                      ? {
                          id: String(row.id),
                          requestId: String(row.request_id),
                          previousRunId:
                            row.previous_run_id == null
                              ? null
                              : String(row.previous_run_id),
                          runKind: String(row.run_kind),
                          questId:
                            row.quest_id == null ? null : String(row.quest_id),
                          contentItemId:
                            row.content_item_id == null
                              ? null
                              : String(row.content_item_id),
                          agentId: String(row.agent_id),
                          scenario: String(row.scenario),
                          status: String(row.status),
                          reviewState:
                            row.review_state == null
                              ? null
                              : String(row.review_state),
                          adapterId: String(row.adapter_id),
                          model: row.model == null ? null : String(row.model),
                          harnessVersion:
                            row.harness_version == null
                              ? null
                              : String(row.harness_version),
                          scope: row.scope,
                          reviewDecisions: [],
                          version: number(row.version),
                          createdAt: iso(row.created_at),
                          updatedAt: iso(row.updated_at),
                          startedAt: iso(row.started_at),
                          finishedAt: iso(row.finished_at),
                        }
                      : type === "run_event"
                        ? {
                            id: String(row.id),
                            runId: String(row.run_id),
                            sequence: number(row.sequence),
                            type: String(row.type),
                            payload: row.payload,
                            requestId:
                              row.request_id == null
                                ? null
                                : String(row.request_id),
                            createdAt: iso(row.created_at),
                          }
                        : {
                            id: String(row.id),
                            runId: String(row.run_id),
                            body: String(row.body),
                            bodySha256: String(row.checksum),
                            createdAt: iso(row.created_at),
                            provenance: {
                              sources: [],
                              citations: [],
                              unknownMarkers: [],
                            },
                          };
    return { type, id: record.id, record };
  });
}

function grouped(rows, type) {
  return rows.filter((row) => row.type === type);
}

export async function buildRestorePlan(bundleDirectory) {
  const validated = await validateBundle(bundleDirectory, {
    includeRecords: true,
  });
  const rows = validated.rows;
  const unsupported = rows.filter(
    (row) => !RESTORE_ORDER.includes(row.type) && row.type !== "attachment",
  );
  if (unsupported.length)
    throw new Error(`unsupported restore record type: ${unsupported[0].type}`);
  const pendingAttachments = grouped(rows, "attachment").map((row) => ({
    id: row.id,
    path: row.record.path,
    sha256: row.record.sha256,
    sourceRefs: row.record.sourceRefs,
    status: "pending_m24_attachment_contract",
  }));
  const orderedRows = RESTORE_ORDER.flatMap((type) =>
    grouped(rows, type),
  ).filter((row) => row.type !== "companion");
  return {
    bundle: validated.bundle,
    manifest: validated.manifest,
    rows,
    orderedRows,
    pendingAttachments,
    counts: validated.counts,
  };
}

export async function dryRunRestore(bundleDirectory) {
  const plan = await buildRestorePlan(bundleDirectory);
  return {
    mode: "dry_run",
    schemaVersion: plan.manifest.schemaVersion,
    counts: plan.counts,
    restoreOrder: RESTORE_ORDER,
    pendingAttachments: plan.pendingAttachments,
  };
}

async function assertDisposableDestination(tx, destinationName) {
  if (
    typeof destinationName !== "string" ||
    !/^momentum_m20_[a-z0-9_]+$/i.test(destinationName)
  )
    throw new Error(
      "restore requires an explicitly named disposable M20 destination",
    );
  const [database] = await tx`SELECT current_database() AS name`;
  if (String(database?.name) !== destinationName)
    throw new Error(
      "destination identity does not match the explicit disposable target",
    );
  const [schema] = await tx`
    SELECT
      to_regclass('public.content_items') AS content_items,
      to_regclass('public.projects') AS projects,
      to_regclass('public.project_milestones') AS project_milestones,
      to_regclass('public.quests') AS quests,
      to_regclass('public.quest_prerequisites') AS quest_prerequisites,
      to_regclass('public.project_library_items') AS project_library_items,
      to_regclass('public.quest_library_items') AS quest_library_items,
      to_regclass('public.project_events') AS project_events,
      to_regclass('public.agent_runs') AS agent_runs,
      to_regclass('public.run_events') AS run_events,
      to_regclass('public.run_artifacts') AS run_artifacts,
      to_regclass('public.agents') AS agents
  `;
  for (const table of TARGET_TABLES.concat("agents"))
    if (!schema?.[table]) throw new Error(`destination is missing ${table}`);
}

async function destinationCounts(tx) {
  const [row] = await tx`
    SELECT
      (SELECT count(*) FROM content_items) AS content_items,
      (SELECT count(*) FROM projects) AS projects,
      (SELECT count(*) FROM project_milestones) AS project_milestones,
      (SELECT count(*) FROM quests) AS quests,
      (SELECT count(*) FROM quest_prerequisites) AS quest_prerequisites,
      (SELECT count(*) FROM project_library_items) AS project_library_items,
      (SELECT count(*) FROM quest_library_items) AS quest_library_items,
      (SELECT count(*) FROM project_events) AS project_events,
      (SELECT count(*) FROM agent_runs) AS agent_runs,
      (SELECT count(*) FROM run_events) AS run_events,
      (SELECT count(*) FROM run_artifacts) AS run_artifacts
  `;
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key, Number(value)]),
  );
}

function hasRows(counts) {
  return Object.values(counts).some((count) => count > 0);
}

async function companionIdentity(tx, rows) {
  for (const row of grouped(rows, "companion")) {
    const [existing] = await tx`
      SELECT id,template_id,name,role,purpose,instructions,specialties,version
      FROM agents WHERE id=${row.record.id} AND owner_key='local'
    `;
    if (!existing)
      throw new Error(`canonical companion is missing: ${row.record.id}`);
    const actual = {
      id: String(existing.id),
      templateId: String(existing.template_id),
      name: String(existing.name),
      role: String(existing.role),
      purpose: String(existing.purpose),
      instructions: String(existing.instructions),
      specialties: existing.specialties ?? [],
      version: Number(existing.version),
    };
    const expected = {
      id: row.record.id,
      templateId: row.record.templateId,
      name: row.record.name,
      role: row.record.role,
      purpose: row.record.purpose,
      instructions: row.record.instructions,
      specialties: row.record.specialties,
      version: row.record.version,
    };
    if (canonicalJson(actual) !== canonicalJson(expected))
      throw new Error(
        `canonical companion identity mismatch: ${row.record.id}`,
      );
  }
}

async function existingRows(tx) {
  const rows = [];
  rows.push(
    ...mapDbRows(
      "content_item",
      await tx`SELECT * FROM content_items WHERE owner_key='local'`,
    ),
  );
  rows.push(
    ...mapDbRows(
      "project",
      await tx`SELECT * FROM projects WHERE owner_key='local'`,
    ),
  );
  rows.push(
    ...mapDbRows(
      "milestone",
      await tx`SELECT * FROM project_milestones WHERE owner_key='local'`,
    ),
  );
  rows.push(
    ...mapDbRows(
      "quest",
      await tx`SELECT * FROM quests WHERE owner_key='local'`,
    ),
  );
  rows.push(
    ...mapDbRows(
      "quest_prerequisite",
      await tx`SELECT * FROM quest_prerequisites WHERE owner_key='local'`,
    ),
  );
  rows.push(
    ...mapDbRows(
      "source_link",
      (
        await tx`SELECT project_id,item_id,created_at,'project' AS target_type FROM project_library_items`
      ).concat(
        await tx`SELECT quest_id,item_id,created_at,'quest' AS target_type FROM quest_library_items`,
      ),
    ),
  );
  rows.push(
    ...mapDbRows(
      "project_event",
      await tx`SELECT * FROM project_events WHERE owner_key='local'`,
    ),
  );
  const attemptRows = mapDbRows(
    "attempt",
    await tx`SELECT * FROM agent_runs WHERE owner_key='local'`,
  );
  const runEventRows = mapDbRows(
    "run_event",
    await tx`SELECT * FROM run_events`,
  );
  for (const attempt of attemptRows) {
    attempt.record.reviewDecisions = runEventRows
      .filter(
        (event) =>
          event.record.runId === attempt.id &&
          ["changes_requested", "accepted"].includes(event.record.type),
      )
      .sort((a, b) => a.record.sequence - b.record.sequence)
      .map((event) => ({
        type: event.record.type,
        at: event.record.createdAt,
        note:
          typeof event.record.payload.note === "string"
            ? event.record.payload.note
            : null,
        resultRunId:
          typeof event.record.payload.resultRunId === "string"
            ? event.record.payload.resultRunId
            : null,
      }));
  }
  rows.push(...attemptRows);
  rows.push(...runEventRows);
  rows.push(...mapDbRows("artifact", await tx`SELECT * FROM run_artifacts`));
  return rows;
}

function comparableRecord(row) {
  const withoutDerived =
    row.type === "artifact"
      ? Object.fromEntries(
          Object.entries(row.record).filter(([key]) => key !== "provenance"),
        )
      : row.record;
  return normalizeDatabaseValue(withoutDerived);
}

function normalizeDatabaseValue(value, key = "") {
  if (Array.isArray(value))
    return value.map((entry) => normalizeDatabaseValue(entry));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([childKey, childValue]) => [
        childKey,
        normalizeDatabaseValue(childValue, childKey),
      ]),
    );
  if (
    typeof value === "string" &&
    /^(?:checkpointAt|createdAt|updatedAt|capturedAt|archivedAt|completedAt|startedAt|finishedAt|at)$/i.test(
      key,
    ) &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value)
  ) {
    const [whole, fraction = ""] = value.slice(0, -1).split(".");
    return `${whole}.${fraction.padEnd(3, "0").slice(0, 3)}Z`;
  }
  return value;
}

function equalRows(expected, actual) {
  const actualByKey = new Map(
    actual.map(rowKey).map((key, index) => [key, actual[index]]),
  );
  if (actual.length !== expected.length) return false;
  return expected.every(
    (row) =>
      canonicalJson(comparableRecord(row)) ===
      canonicalJson(
        comparableRecord(
          actualByKey.get(rowKey(row)) ?? { record: null, type: row.type },
        ),
      ),
  );
}

async function insertRow(tx, row) {
  const r = row.record;
  switch (row.type) {
    case "content_item":
      return tx`INSERT INTO content_items(id,owner_key,request_id,kind,title,body,original_url,user_comment,original_body,original_user_comment,tags,status,captured_at,archived_at,created_at,updated_at,version)
        VALUES(${r.id},'local',${r.requestId},${r.kind},${r.title},${r.body},${r.originalUrl},${r.userComment},${r.originalBody},${r.originalUserComment},${r.tags},${r.status},${r.capturedAt},${r.archivedAt},${r.createdAt},${r.updatedAt},${r.version})`;
    case "project":
      return tx`INSERT INTO projects(id,owner_key,request_id,name,description,state,archived_from_state,last_decision,next_action,checkpoint_at,created_at,updated_at,version)
        VALUES(${r.id},'local',${r.requestId},${r.name},${r.description},${r.state},${r.archivedFromState},${r.lastDecision},${r.nextAction},${r.checkpointAt},${r.createdAt},${r.updatedAt},${r.version})`;
    case "milestone":
      return tx`INSERT INTO project_milestones(id,owner_key,request_id,project_id,title,position,completed_at,version)
        VALUES(${r.id},'local',${r.requestId},${r.projectId},${r.title},${r.position},${r.completedAt},${r.version})`;
    case "quest":
      return tx`INSERT INTO quests(id,owner_key,request_id,project_id,title,notes,estimate_minutes,status,blocked_reason,created_at,updated_at,version,source_item_id)
        VALUES(${r.id},'local',${r.requestId},${r.projectId},${r.title},${r.notes},${r.estimateMinutes},${r.status},${r.blockedReason},${r.createdAt},${r.updatedAt},${r.version},${r.sourceItemId})`;
    case "quest_prerequisite":
      return tx`INSERT INTO quest_prerequisites(id,owner_key,request_id,project_id,quest_id,prerequisite_quest_id,version,created_at,removed_at,remove_request_id)
        VALUES(${r.id},'local',${r.requestId},${r.projectId},${r.questId},${r.prerequisiteQuestId},${r.version},${r.createdAt},${r.removedAt},${r.removeRequestId})`;
    case "source_link":
      if (r.targetType === "project")
        return tx`INSERT INTO project_library_items(project_id,item_id,created_at) VALUES(${r.targetId},${r.itemId},${r.createdAt})`;
      return tx`INSERT INTO quest_library_items(quest_id,item_id,created_at) VALUES(${r.targetId},${r.itemId},${r.createdAt})`;
    case "project_event":
      return tx`INSERT INTO project_events(id,owner_key,project_id,event_type,payload,created_at)
        VALUES(${r.id},'local',${r.projectId},${r.eventType},${JSON.stringify(r.payload)}::text::jsonb,${r.createdAt})`;
    case "attempt":
      return tx`INSERT INTO agent_runs(id,owner_key,quest_id,run_kind,content_item_id,agent_id,request_id,previous_run_id,scenario,adapter_id,model,harness_version,started_at,finished_at,status,review_state,scope,version,created_at,updated_at)
        VALUES(${r.id},'local',${r.questId},${r.runKind},${r.contentItemId},${r.agentId},${r.requestId},${r.previousRunId},${r.scenario},${r.adapterId},${r.model},${r.harnessVersion},${r.startedAt},${r.finishedAt},${r.status},${r.reviewState},${JSON.stringify(r.scope)}::text::jsonb,${r.version},${r.createdAt},${r.updatedAt})`;
    case "run_event":
      return tx`INSERT INTO run_events(id,run_id,sequence,type,payload,request_id,created_at)
        VALUES(${r.id},${r.runId},${r.sequence},${r.type},${JSON.stringify(r.payload)}::text::jsonb,${r.requestId},${r.createdAt})`;
    case "artifact":
      return tx`INSERT INTO run_artifacts(id,run_id,body,checksum,created_at)
        VALUES(${r.id},${r.runId},${r.body},${r.bodySha256},${r.createdAt})`;
    default:
      throw new Error(`unsupported restore record type: ${row.type}`);
  }
}

export async function restoreToDisposable({
  sql,
  bundleDirectory,
  destinationName,
  disposable = false,
}) {
  if (!disposable) throw new Error("restore requires disposable:true");
  if (!sql || typeof sql.begin !== "function")
    throw new Error("restore requires an explicit SQL client");
  const plan = await buildRestorePlan(bundleDirectory);
  return sql.begin(async (tx) => {
    await assertDisposableDestination(tx, destinationName);
    await companionIdentity(tx, plan.rows);
    const counts = await destinationCounts(tx);
    const actual = await existingRows(tx);
    if (hasRows(counts)) {
      if (equalRows(plan.orderedRows, actual))
        return {
          mode: "replay",
          counts: plan.counts,
          pendingAttachments: plan.pendingAttachments,
        };
      throw new Error("destination is nonempty or conflicts with the bundle");
    }
    for (const row of plan.orderedRows) await insertRow(tx, row);
    return {
      mode: "restored",
      counts: plan.counts,
      restoredRecords: plan.orderedRows.length,
      pendingAttachments: plan.pendingAttachments,
    };
  });
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2);
  const bundleIndex = args.indexOf("--bundle");
  const bundle = bundleIndex >= 0 ? args[bundleIndex + 1] : undefined;
  if (!args.includes("--dry-run") || !bundle) {
    console.error(
      "Usage: node scripts/m20-restore.mjs --dry-run --bundle <validated-bundle>",
    );
    process.exitCode = 2;
  } else {
    dryRunRestore(bundle)
      .then((result) => console.log(JSON.stringify(result)))
      .catch((error) => {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
      });
  }
}
