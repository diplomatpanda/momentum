import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import {
  FORMAT,
  SCHEMA_VERSION,
  canonicalJson,
  makeRecords,
  manifestFor,
  provenance,
  validateCanonicalRows,
} from "./m20-export.mjs";
import {
  GALLERY_OCCURRENCE_MIGRATION,
  hasGalleryOccurrenceSchema,
} from "./m24-gallery-occurrence-storage.mjs";
import { splitReviewedImportMigrations } from "./vault/reviewed-migrations.mjs";

const OWNER_KEY = "local";
const RECURRENCE_MIGRATION = "0028_recurrence";
const COORDINATOR_RECEIPT_MIGRATION = "0034_m17_coordinator_apply_receipts";
const GENERATED_COLLECTION_MIGRATION = "0038_generated_collection_persistence";
// M25 is held outside the authoritative migration directory while its
// portability boundary is reviewed. A source may still have this additive
// schema, but its People rows remain unsupported by this project profile.
const FOLLOW_UP_MIGRATION = "0039_people_followups_privacy";
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export class ProjectExportReadError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "ProjectExportReadError";
    this.code = code;
    this.details = details;
  }
}

export class UnsupportedReachableStateError extends ProjectExportReadError {
  constructor(family, ids = []) {
    super(
      "unsupported_reachable_state",
      `reachable project state is not supported: ${family}`,
      { family, ids: [...ids].sort() },
    );
    this.name = "UnsupportedReachableStateError";
  }
}

function fail(code, message, details) {
  throw new ProjectExportReadError(code, message, details);
}

function idList(rows, key = "id") {
  return rows.map((row) => row[key]);
}

function iso(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  fail("invalid_timestamp", "database timestamp is not a date or string");
}

function assertGeneratedAt(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value) ||
    Number.isNaN(Date.parse(value))
  )
    fail(
      "invalid_generated_at",
      "generatedAt must be an exact UTC ISO timestamp",
    );
}

function sorted(rows, key = "id") {
  return [...rows].sort((left, right) =>
    String(left[key]).localeCompare(String(right[key])),
  );
}

function projectRecord(row) {
  return {
    id: row.id,
    requestId: row.request_id,
    name: row.name,
    description: row.description,
    state: row.state,
    archivedFromState: row.archived_from_state,
    lastDecision: row.last_decision,
    nextAction: row.next_action,
    checkpointAt: iso(row.checkpoint_at),
    ...(row.resume_quest_id ? { resumeQuestId: row.resume_quest_id } : {}),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    version: row.version,
  };
}

function contentRecord(row) {
  return {
    id: row.id,
    requestId: row.request_id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    originalUrl: row.original_url,
    userComment: row.user_comment,
    originalBody: row.original_body,
    originalUserComment: row.original_user_comment,
    tags: row.tags,
    status: row.status,
    capturedAt: iso(row.captured_at),
    archivedAt: iso(row.archived_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    version: row.version,
  };
}

function milestoneRecord(row) {
  return {
    id: row.id,
    requestId: row.request_id,
    projectId: row.project_id,
    title: row.title,
    position: row.position,
    completedAt: iso(row.completed_at),
    version: row.version,
  };
}

function questRecord(row) {
  return {
    id: row.id,
    requestId: row.request_id,
    projectId: row.project_id,
    title: row.title,
    notes: row.notes,
    estimateMinutes: row.estimate_minutes,
    status: row.status,
    blockedReason: row.blocked_reason,
    sourceItemId: row.source_item_id,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    version: row.version,
    ...(row.parent_quest_id !== undefined
      ? { parentQuestId: row.parent_quest_id }
      : {}),
    ...(row.milestone_id !== undefined
      ? { milestoneId: row.milestone_id }
      : {}),
  };
}

function prerequisiteRecord(row) {
  return {
    id: row.id,
    requestId: row.request_id,
    projectId: row.project_id,
    questId: row.quest_id,
    prerequisiteQuestId: row.prerequisite_quest_id,
    version: row.version,
    createdAt: iso(row.created_at),
    removedAt: iso(row.removed_at),
    removeRequestId: row.remove_request_id,
  };
}

function sourceLinks(project, quests, projectLinks, questLinks) {
  return [
    ...projectLinks.map((row) => ({
      id: `project:${project.id}:item:${row.item_id}`,
      targetType: "project",
      targetId: project.id,
      itemId: row.item_id,
      createdAt: iso(row.created_at),
    })),
    ...questLinks.map((row) => ({
      id: `quest:${row.quest_id}:item:${row.item_id}`,
      targetType: "quest",
      targetId: row.quest_id,
      itemId: row.item_id,
      createdAt: iso(row.created_at),
    })),
  ];
}

function eventRecord(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    eventType: row.event_type,
    payload: row.payload,
    createdAt: iso(row.created_at),
  };
}

function companionRecord(row) {
  return {
    id: row.id,
    templateId: row.template_id,
    name: row.name,
    role: row.role,
    purpose: row.purpose,
    instructions: row.instructions ?? "",
    specialties: row.specialties ?? [],
    version: row.version,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function attemptRecord(row, runEvents) {
  const reviewDecisions = runEvents
    .filter(
      (event) =>
        event.run_id === row.id &&
        ["changes_requested", "accepted"].includes(event.type),
    )
    .sort((left, right) => left.sequence - right.sequence)
    .map((event) => ({
      type: event.type,
      at: iso(event.created_at),
      note: typeof event.payload?.note === "string" ? event.payload.note : null,
      resultRunId:
        typeof event.payload?.resultRunId === "string"
          ? event.payload.resultRunId
          : null,
    }));
  return {
    id: row.id,
    requestId: row.request_id,
    previousRunId: row.previous_run_id,
    runKind: row.run_kind,
    questId: row.quest_id,
    contentItemId: row.content_item_id,
    agentId: row.agent_id,
    scenario: row.scenario,
    status: row.status,
    reviewState: row.review_state,
    adapterId: row.adapter_id,
    model: row.model,
    harnessVersion: row.harness_version,
    scope: Object.hasOwn(row.scope ?? {}, "assignmentPrompt")
      ? Object.fromEntries(
          Object.entries(row.scope).filter(
            ([key]) => key !== "assignmentPrompt",
          ),
        )
      : row.scope,
    reviewDecisions,
    version: row.version,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    startedAt: iso(row.started_at),
    finishedAt: iso(row.finished_at),
  };
}

function runEventRecord(row) {
  return {
    id: row.id,
    runId: row.run_id,
    sequence: row.sequence,
    type: row.type,
    payload: row.payload,
    requestId: row.request_id,
    createdAt: iso(row.created_at),
  };
}

function artifactScope(run) {
  const scope = run?.scope;
  if (
    !scope ||
    typeof scope !== "object" ||
    Array.isArray(scope) ||
    !Array.isArray(scope.items)
  )
    fail(
      "invalid_artifact_scope",
      "artifact owner run has no immutable source scope",
      { runId: run?.id },
    );
  for (const item of scope.items) {
    if (!item || typeof item !== "object" || Array.isArray(item))
      fail("invalid_artifact_scope", "artifact scope item is not an object", {
        runId: run.id,
      });
    const keys = Object.keys(item).sort();
    if (
      canonicalJson(keys) !==
      canonicalJson(["body", "bodySha256", "id", "title", "version"])
    )
      fail(
        "invalid_artifact_scope",
        "artifact scope item has unsupported fields",
        { runId: run.id },
      );
    if (
      typeof item.id !== "string" ||
      !UUID.test(item.id) ||
      !Number.isInteger(item.version) ||
      item.version < 1 ||
      typeof item.title !== "string" ||
      typeof item.body !== "string" ||
      typeof item.bodySha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(item.bodySha256) ||
      sha256(item.body) !== item.bodySha256
    )
      fail(
        "invalid_artifact_scope",
        "artifact scope source is not an immutable canonical item",
        { runId: run.id, itemId: item.id },
      );
  }
  return scope;
}

function artifactRecord(row, runsById) {
  const run = runsById.get(row.run_id);
  if (!run)
    fail(
      "missing_artifact_run",
      "artifact owner run is outside the selected snapshot",
      { artifactId: row.id },
    );
  return {
    id: row.id,
    runId: row.run_id,
    body: row.body,
    bodySha256: row.checksum,
    createdAt: iso(row.created_at),
    provenance: provenance(row.body, artifactScope(run)),
  };
}

function attachmentRecord(row) {
  return {
    id: row.id,
    path: `attachments/${row.checksum_sha256}`,
    sha256: row.checksum_sha256,
    size: Number(row.byte_size),
    mediaType: row.detected_media_type,
    sourceRefs: [
      { type: "content_item", id: row.content_item_id, field: "attachment" },
    ],
    sourceKey: row.source_key,
    originalReference: row.original_reference,
    sourceMediaType: row.source_media_type,
    detectedMediaType: row.detected_media_type,
    checksumSha256: row.checksum_sha256,
    byteSize: Number(row.byte_size),
    position: row.position,
    caption: row.caption,
  };
}

function noteRelationRecord(row) {
  return {
    id: row.id,
    requestId: row.request_id,
    callerId: row.caller_id,
    importId: row.import_id,
    sourceItemId: row.source_item_id,
    sourceVersion: row.source_version,
    sourceChecksum: row.source_checksum,
    occurrenceLocator: row.occurrence_locator,
    rawTarget: row.raw_target,
    rawFragment: row.raw_fragment,
    rawLabel: row.raw_label,
    relationType: row.relation_type,
    targetItemId: row.target_item_id,
    targetStatus: row.target_status,
    anchorStatus: row.anchor_status,
    targetCandidateIds: row.target_candidate_ids,
    relationStatus: row.relation_status,
    retiredAt: iso(row.retired_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    version: row.version,
  };
}

const SUPPORTED_SOURCE_MIGRATIONS = new Set([
  "0022_relevance_suggestions",
  "0023_workspace_templates",
  "0024_people_interactions",
  "0025_review_collections",
  "0026_synthetic_import_ledger",
  "0027_portfolio",
  RECURRENCE_MIGRATION,
  COORDINATOR_RECEIPT_MIGRATION,
  GALLERY_OCCURRENCE_MIGRATION,
  GENERATED_COLLECTION_MIGRATION,
  "0054_task_archive",
  "0055_weekly_rollover",
  "0056_companion_default_harness",
  "0057_agent_prompts",
  // Offline sync and media/upload migrations are additive. They do not add
  // records to the selected-project profile, so both legacy and current
  // databases remain readable by this projection.
  "0065_offline_sync",
  "0066_image_storage_representations",
  "0067_attachment_upload_sessions",
  "0068_offline_operation_receipts",
  "0069_attachment_upload_wire_identity",
  "0070_m17_scope_restore_qualification",
  "0071_offline_restore_generation",
  "0072_scratch_task_receipt_provenance",
]);

async function sourceRevision(tx) {
  const {
    base: applied,
    taskPlanning,
    taskArchive,
    weeklyRollover,
    companionHarness,
  } = splitReviewedImportMigrations(
    (await tx`SELECT id FROM schema_migrations ORDER BY id`).map(
      ({ id }) => id,
    ),
  );
  const followUpApplied = applied.filter((id) => id === FOLLOW_UP_MIGRATION);
  if (followUpApplied.length > 1)
    fail(
      "unsupported_source_profile",
      "source schema has a duplicate People follow-up migration marker",
    );
  const baseApplied = applied.filter((id) => id !== FOLLOW_UP_MIGRATION);
  const latest = baseApplied.at(-1);
  const expected = (await readdir(new URL("../migrations/", import.meta.url)))
    .filter((file) => file.endsWith(".sql"))
    .map((file) => file.slice(0, -4))
    .filter(
      (id) =>
        id <= latest &&
        (id !== RECURRENCE_MIGRATION ||
          baseApplied.includes(RECURRENCE_MIGRATION)),
    )
    .sort();
  if (
    !SUPPORTED_SOURCE_MIGRATIONS.has(latest) ||
    canonicalJson(expected) !== canonicalJson(baseApplied)
  )
    fail(
      "unsupported_source_profile",
      "source schema cannot be exported by this profile",
    );
  await hasGalleryOccurrenceSchema(tx);
  return {
    revision: Number(latest.slice(0, 4)),
    taskPlanning,
    taskArchive,
    weeklyRollover,
    companionHarness,
  };
}

// The selected M20 profile predates the HQ graph ledger. It can safely carry
// ordinary note relations, but it must not silently omit an owner-approved HQ
// graph batch. Use the whole PostgreSQL database backup/restore contract for
// that state so the graph ledger and its reversible receipts remain coupled to
// the canonical rows.
export async function assertHqGraphRecoveryBoundary(tx) {
  const tables = await tx`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema='public' AND table_name IN
      ('hq_graph_migration_batches', 'hq_graph_migration_entries')
    ORDER BY table_name
  `;
  if (tables.length !== 2) return true;
  const [state] = await tx`
    SELECT EXISTS (
      SELECT 1 FROM hq_graph_migration_entries
      WHERE status <> 'rolled_back'
    ) AS present
  `;
  if (state.present)
    fail(
      "unsupported_hq_graph_recovery",
      "selected M20 export excludes an applied HQ graph ledger; use a whole PostgreSQL dump/restore",
    );
  return true;
}

function portfolioReceiptTouchesSelection(
  result,
  projectId,
  questIds,
  requestId,
) {
  if (!result || typeof result !== "object" || Array.isArray(result))
    throw new UnsupportedReachableStateError("portfolio_batch_receipt", [
      requestId,
    ]);
  const selectedQuests = new Set(questIds);
  for (const key of ["applied", "conflicts"]) {
    if (!Array.isArray(result[key]))
      throw new UnsupportedReachableStateError("portfolio_batch_receipt", [
        requestId,
      ]);
    for (const operation of result[key]) {
      if (
        !operation ||
        (operation.kind !== "project" && operation.kind !== "quest") ||
        typeof operation.id !== "string" ||
        !UUID.test(operation.id)
      )
        throw new UnsupportedReachableStateError("portfolio_batch_receipt", [
          requestId,
        ]);
      if (
        (operation.kind === "project" && operation.id === projectId) ||
        (operation.kind === "quest" && selectedQuests.has(operation.id))
      )
        return true;
    }
  }
  return false;
}

async function assertPortfolioSourceBoundary(tx, projectId, questIds) {
  const [project] = await tx`
    SELECT id, priority, target_start_date, target_end_date
    FROM projects
    WHERE owner_key = 'local' AND id = ${projectId}
  `;
  if (
    Number(project.priority) !== 0 ||
    project.target_start_date !== null ||
    project.target_end_date !== null
  )
    throw new UnsupportedReachableStateError("portfolio_project_fields", [
      projectId,
    ]);
  if (questIds.length) {
    const nondefaultQuests = await tx`
      SELECT id
      FROM quests
      WHERE owner_key = 'local' AND id = ANY(${questIds}::uuid[])
        AND (priority <> 0 OR target_start_date IS NOT NULL OR target_end_date IS NOT NULL)
      ORDER BY id
    `;
    if (nondefaultQuests.length)
      throw new UnsupportedReachableStateError(
        "portfolio_quest_fields",
        idList(nondefaultQuests),
      );
  }
  const projectEvents = await tx`
    SELECT id, event_type, payload
    FROM project_events
    WHERE owner_key = 'local' AND project_id = ${projectId}
    ORDER BY id
  `;
  const meaningfulProjectEvents = projectEvents.filter((row) => {
    if (row.event_type === "portfolio_batch_applied") return true;
    const payload = row.payload;
    if (!payload || typeof payload !== "object") return true;
    if (
      !Object.hasOwn(payload, "priority") &&
      !Object.hasOwn(payload, "targetWindow")
    )
      return false;
    return !(
      payload.priority?.from === 0 &&
      payload.priority?.to === 0 &&
      payload.targetWindow?.from?.start === null &&
      payload.targetWindow?.from?.end === null &&
      payload.targetWindow?.to?.start === null &&
      payload.targetWindow?.to?.end === null
    );
  });
  if (meaningfulProjectEvents.length)
    throw new UnsupportedReachableStateError(
      "portfolio_project_event",
      idList(meaningfulProjectEvents),
    );
  if (questIds.length) {
    const questEvents = await tx`
      SELECT id
      FROM quest_events
      WHERE owner_key = 'local' AND quest_id = ANY(${questIds}::uuid[])
      ORDER BY id
    `;
    if (questEvents.length)
      throw new UnsupportedReachableStateError(
        "portfolio_quest_event",
        idList(questEvents),
      );
  }
  const receipts = await tx`
    SELECT request_id, result_json
    FROM portfolio_batch_receipts
    WHERE owner_key = 'local'
    ORDER BY request_id
  `;
  for (const receipt of receipts)
    if (
      portfolioReceiptTouchesSelection(
        receipt.result_json,
        projectId,
        questIds,
        receipt.request_id,
      )
    )
      throw new UnsupportedReachableStateError("portfolio_batch_receipt", [
        receipt.request_id,
      ]);
}

async function assertLaterSourceBoundary(
  tx,
  revision,
  { ownerKey, projectId, questIds, itemIds, attachments, noteRelations },
) {
  const unsupported = [];
  const [followUpSchema] = await tx`
    SELECT to_regclass('public.person_follow_up_actions') IS NOT NULL AS present
  `;
  const [recurrence] = await tx`
    SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE id=${RECURRENCE_MIGRATION}) AS present
  `;
  if (recurrence.present)
    unsupported.push([
      "recurrence_provenance",
      await tx`
        SELECT id FROM projects WHERE owner_key=${ownerKey} AND id=${projectId} AND recurrence_id IS NOT NULL
        UNION ALL
        SELECT id FROM quests WHERE owner_key=${ownerKey} AND id=ANY(${questIds}::uuid[]) AND recurrence_id IS NOT NULL
        ORDER BY id LIMIT 12
      `,
    ]);
  if (revision >= 24)
    unsupported.push(
      ...(followUpSchema?.present
        ? [
            [
              "people_follow_up_action",
              await tx`
                SELECT a.id
                FROM person_follow_up_actions a
                JOIN person_interactions i
                  ON i.owner_key = a.owner_key AND i.id = a.interaction_id
                WHERE a.owner_key = ${ownerKey}
                  AND i.source_item_id = ANY(${itemIds}::uuid[])
                ORDER BY a.id LIMIT 12
              `,
            ],
          ]
        : []),
      [
        "people_relationship",
        await tx`SELECT id FROM person_relationships WHERE owner_key=${ownerKey} AND (project_id=${projectId} OR quest_id = ANY(${questIds}::uuid[]) OR library_item_id = ANY(${itemIds}::uuid[])) ORDER BY id LIMIT 12`,
      ],
      [
        "people_interaction_source",
        await tx`
          SELECT id FROM person_interactions
          WHERE owner_key = ${ownerKey} AND source_item_id = ANY(${itemIds}::uuid[])
          UNION
          SELECT id FROM person_interaction_versions
          WHERE owner_key = ${ownerKey} AND source_item_id = ANY(${itemIds}::uuid[])
          UNION
          SELECT id FROM person_interaction_sources
          WHERE owner_key = ${ownerKey} AND source_item_id = ANY(${itemIds}::uuid[])
          ORDER BY id LIMIT 12
        `,
      ],
    );
  if (revision >= 25)
    unsupported.push([
      "review_collection_membership",
      await tx`SELECT DISTINCT collection_id AS id FROM review_collection_members WHERE owner_key=${ownerKey} AND item_id = ANY(${itemIds}::uuid[]) ORDER BY id LIMIT 12`,
    ]);
  if (revision >= Number(GENERATED_COLLECTION_MIGRATION.slice(0, 4)))
    unsupported.push([
      "generated_collection_properties",
      await tx`
        SELECT id FROM content_items
        WHERE owner_key = ${ownerKey} AND id = ANY(${itemIds}::uuid[])
          AND (review_stage IS NOT NULL OR review_priority IS NOT NULL)
        ORDER BY id LIMIT 12
      `,
    ]);
  if (revision >= 26) {
    const selectedIds = [
      projectId,
      ...questIds,
      ...itemIds,
      ...idList(attachments),
      ...idList(noteRelations),
    ];
    unsupported.push([
      "synthetic_import_destination",
      await tx`
        SELECT DISTINCT b.id
        FROM import_batches b
        JOIN import_ledger_entries e ON e.batch_id = b.id
        WHERE b.owner_key = ${ownerKey}
          AND (
            e.destination_id = ANY(${selectedIds}::uuid[])
            OR EXISTS (
              SELECT 1 FROM note_relations n
              WHERE n.owner_key = b.owner_key AND n.id = e.canonical_relation_id
                AND (
                  n.source_item_id = ANY(${itemIds}::uuid[])
                  OR n.target_item_id = ANY(${itemIds}::uuid[])
                  OR n.target_candidate_ids && ${itemIds}::uuid[]
                )
            )
          )
        ORDER BY b.id LIMIT 12
      `,
    ]);
  }
  if (revision >= Number(GALLERY_OCCURRENCE_MIGRATION.slice(0, 4)))
    unsupported.push([
      "gallery_occurrences",
      await tx`SELECT DISTINCT content_item_id AS id FROM content_item_gallery_occurrences WHERE owner_key=${ownerKey} AND content_item_id = ANY(${itemIds}::uuid[]) ORDER BY id LIMIT 12`,
    ]);
  for (const [family, rows] of unsupported)
    if (rows.length)
      throw new UnsupportedReachableStateError(family, idList(rows));
}

async function readSnapshot(tx, projectId, ownerKey) {
  await assertHqGraphRecoveryBoundary(tx);
  const { revision, taskPlanning, taskArchive } = await sourceRevision(tx);
  const projects = await tx`
    SELECT id, owner_key, request_id, name, description, state, archived_from_state,
           last_decision, next_action, to_jsonb(projects)->>'resume_quest_id' AS resume_quest_id,
           to_char(checkpoint_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS checkpoint_at,
           to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
           to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
           version
    FROM projects WHERE owner_key = ${ownerKey} AND id = ${projectId}
  `;
  if (projects.length !== 1)
    fail("project_not_found", "selected local project was not found", {
      projectId,
    });
  const project = projects[0];
  const milestones = await tx`
    SELECT id, owner_key, request_id, project_id, title, position,
           to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at,
           version
    FROM project_milestones
    WHERE project_id = ${projectId} AND owner_key = ${ownerKey} ORDER BY id
  `;
  const quests = await tx`
    SELECT id, owner_key, request_id, project_id, title, notes, estimate_minutes,
           status, blocked_reason, source_item_id, parent_quest_id, milestone_id,
           to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
           to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
           version
    FROM quests
    WHERE project_id = ${projectId} AND owner_key = ${ownerKey} ORDER BY id
  `;
  const questIds = idList(quests);
  if (taskArchive && questIds.length) {
    const archived = await tx`
      SELECT id FROM quests
      WHERE owner_key = ${ownerKey} AND id = ANY(${questIds}::uuid[])
        AND archived_at IS NOT NULL ORDER BY id
    `;
    if (archived.length)
      throw new UnsupportedReachableStateError(
        "archived_tasks",
        idList(archived),
      );
  }
  if (taskPlanning) {
    // The selected-project bundle cannot represent mixed weekly entries or
    // relationships outside the selected set. The full database export can.
    const groups = await tx`
      SELECT id FROM quest_groups
      WHERE owner_key = ${ownerKey} AND project_id = ${projectId}
      UNION
      SELECT quest_group_id AS id FROM quests
      WHERE owner_key = ${ownerKey} AND id = ANY(${questIds}::uuid[])
        AND quest_group_id IS NOT NULL
    `;
    if (groups.length)
      throw new UnsupportedReachableStateError(
        "quest_collections",
        idList(groups),
      );
    const crossProject = await tx`
      SELECT id FROM quest_prerequisites
      WHERE owner_key = ${ownerKey}
        AND (quest_id = ANY(${questIds}::uuid[]) OR prerequisite_quest_id = ANY(${questIds}::uuid[]))
        AND (project_id IS DISTINCT FROM ${projectId}::uuid
          OR NOT quest_id = ANY(${questIds}::uuid[])
          OR NOT prerequisite_quest_id = ANY(${questIds}::uuid[]))
    `;
    if (crossProject.length)
      throw new UnsupportedReachableStateError(
        "cross_project_task_prerequisites",
        idList(crossProject),
      );
    const externalParents = quests.filter(
      (task) =>
        task.parent_quest_id && !questIds.includes(task.parent_quest_id),
    );
    if (externalParents.length)
      throw new UnsupportedReachableStateError(
        "external_task_parent_history",
        idList(externalParents),
      );
  }
  if (project.resume_quest_id && !questIds.includes(project.resume_quest_id))
    throw new UnsupportedReachableStateError("project_resume_intent", [
      projectId,
    ]);
  if (revision >= 27)
    await assertPortfolioSourceBoundary(tx, projectId, questIds);
  if (revision >= 23) {
    const templateState = await tx`
      SELECT id FROM projects
      WHERE owner_key = ${ownerKey} AND id = ${projectId}
        AND (source_template_id IS NOT NULL OR source_template_kind IS NOT NULL OR source_template_version IS NOT NULL)
      UNION
      SELECT id FROM quests
      WHERE owner_key = ${ownerKey} AND id = ANY(${questIds}::uuid[])
        AND (source_template_id IS NOT NULL OR source_template_kind IS NOT NULL OR source_template_version IS NOT NULL)
      UNION
      SELECT request_id AS id FROM template_apply_receipts
      WHERE owner_key = ${ownerKey}
        AND (project_id = ${projectId} OR target_project_id = ${projectId} OR quest_ids && ${questIds}::uuid[])
      ORDER BY id
    `;
    if (templateState.length)
      throw new UnsupportedReachableStateError(
        "workspace_template_state",
        idList(templateState),
      );
  }
  const prerequisites = await tx`
    SELECT id, owner_key, request_id, project_id, quest_id, prerequisite_quest_id,
           version, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
           to_char(removed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS removed_at,
           remove_request_id
    FROM quest_prerequisites
    WHERE project_id = ${projectId} AND owner_key = ${ownerKey} ORDER BY id
  `;
  const projectEvents = await tx`
    SELECT id, owner_key, project_id, event_type, payload,
           to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
    FROM project_events
    WHERE project_id = ${projectId} AND owner_key = ${ownerKey} ORDER BY created_at, id
  `;
  const projectLinks = await tx`
    SELECT project_id, item_id,
           to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
    FROM project_library_items WHERE project_id = ${projectId} ORDER BY item_id
  `;
  const questLinks = questIds.length
    ? await tx`
        SELECT quest_id, item_id,
               to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
        FROM quest_library_items WHERE quest_id = ANY(${questIds}::uuid[])
        ORDER BY quest_id, item_id
      `
    : [];
  const itemIds = [
    ...new Set([...projectLinks, ...questLinks].map((row) => row.item_id)),
  ];
  for (const quest of quests)
    if (quest.source_item_id) itemIds.push(quest.source_item_id);
  const uniqueItemIds = [...new Set(itemIds)];
  let contentItems = uniqueItemIds.length
    ? await tx`
        SELECT id, owner_key, request_id, kind, title, body, original_url, user_comment,
               original_body, original_user_comment, tags, status,
               to_char(captured_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS captured_at,
               to_char(archived_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS archived_at,
               to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
               to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
               version
        FROM content_items
        WHERE owner_key = ${ownerKey} AND id = ANY(${uniqueItemIds}::uuid[]) ORDER BY id
      `
    : [];
  const authorizedItemIds = [...new Set(contentItems.map((row) => row.id))];
  if (authorizedItemIds.length !== uniqueItemIds.length)
    fail(
      "missing_content_item",
      "selected project graph references a missing local content item",
      { ids: uniqueItemIds.filter((id) => !authorizedItemIds.includes(id)) },
    );
  const runRows = questIds.length
    ? await tx`
        SELECT id, owner_key, quest_id, run_kind, content_item_id, agent_id, request_id,
               previous_run_id, scenario, adapter_id, model, harness_version,
               to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS started_at,
               to_char(finished_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS finished_at,
               status, review_state, scope, version,
               to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
               to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at
        FROM agent_runs
        WHERE owner_key = ${ownerKey} AND run_kind = 'quest'
          AND quest_id = ANY(${questIds}::uuid[]) ORDER BY id
      `
    : [];
  const reachableMovementIds = [
    ...new Set([...questIds, ...authorizedItemIds]),
  ];
  const movementRows = reachableMovementIds.length
    ? await tx`
        SELECT r.id
        FROM agent_runs r
        LEFT JOIN assistant_requests ar
          ON ar.owner_key = r.owner_key AND ar.id = r.assistant_request_id
        WHERE r.owner_key = ${ownerKey}
          AND r.run_kind IN (
            'assistant_guide', 'assistant_guide_live',
            'assistant_briefing', 'assistant_coordinator'
          )
          AND (
            EXISTS (
              SELECT 1 FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(r.scope->'items') = 'array'
                  THEN r.scope->'items' ELSE '[]'::jsonb END
              ) AS item
              WHERE item->>'id' = ANY(${reachableMovementIds}::text[])
            )
            OR EXISTS (
              SELECT 1 FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(r.scope->'guideSources') = 'array'
                  THEN r.scope->'guideSources' ELSE '[]'::jsonb END
              ) AS source
              WHERE source->>'id' = ANY(${reachableMovementIds}::text[])
            )
            OR EXISTS (
              SELECT 1 FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(ar.scope->'items') = 'array'
                  THEN ar.scope->'items' ELSE '[]'::jsonb END
              ) AS item
              WHERE item->>'id' = ANY(${reachableMovementIds}::text[])
            )
          )
        ORDER BY r.id
      `
    : [];
  if (movementRows.length)
    throw new UnsupportedReachableStateError(
      "movement_run",
      idList(movementRows),
    );
  const badRunRows = authorizedItemIds.length
    ? await tx`
        SELECT id FROM agent_runs
        WHERE owner_key = ${ownerKey} AND run_kind <> 'quest'
          AND content_item_id = ANY(${authorizedItemIds}::uuid[]) ORDER BY id
      `
    : [];
  if (badRunRows.length)
    throw new UnsupportedReachableStateError(
      "library_enrichment_run",
      idList(badRunRows),
    );
  const runScopes = new Map(runRows.map((run) => [run.id, artifactScope(run)]));
  const scopeItemIds = [
    ...new Set(
      [...runScopes.values()].flatMap((scope) =>
        scope.items.map((item) => item.id),
      ),
    ),
  ];
  const missingScopeItemIds = scopeItemIds.filter(
    (id) => !contentItems.some((item) => item.id === id),
  );
  if (missingScopeItemIds.length) {
    const scopeItems = await tx`
      SELECT id, owner_key, request_id, kind, title, body, original_url, user_comment,
             original_body, original_user_comment, tags, status,
             to_char(captured_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS captured_at,
             to_char(archived_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS archived_at,
             to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
             to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
             version
      FROM content_items
      WHERE owner_key = ${ownerKey} AND id = ANY(${missingScopeItemIds}::uuid[]) ORDER BY id
    `;
    if (scopeItems.length !== missingScopeItemIds.length)
      fail(
        "missing_artifact_scope_item",
        "artifact scope references a missing local content item",
        { ids: missingScopeItemIds },
      );
    contentItems = [...contentItems, ...scopeItems];
  }
  for (const run of runRows) {
    const scope = runScopes.get(run.id);
    for (const item of scope.items) {
      const source = contentItems.find((candidate) => candidate.id === item.id);
      if (
        !source ||
        source.version !== item.version ||
        sha256(source.body) !== item.bodySha256
      )
        fail(
          "artifact_scope_source_mismatch",
          "artifact scope source does not match its immutable local content row",
          { runId: run.id, itemId: item.id },
        );
    }
  }
  const noteSourceIds = [...new Set(contentItems.map((row) => row.id))];
  const noteRelations = noteSourceIds.length
    ? await tx`
        SELECT id, owner_key, request_id, caller_id, import_id, source_item_id, source_version,
               source_checksum, occurrence_locator, raw_target, raw_fragment, raw_label,
               relation_type, target_item_id, target_status, anchor_status, target_candidate_ids,
               relation_status,
               to_char(retired_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS retired_at,
               to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
               to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,
               version
        FROM note_relations
        WHERE owner_key = ${ownerKey} AND source_item_id = ANY(${noteSourceIds}::uuid[]) ORDER BY id
      `
    : [];
  const relationReferencedIds = [
    ...new Set(
      noteRelations.flatMap((row) =>
        [row.target_item_id, ...(row.target_candidate_ids ?? [])].filter(
          Boolean,
        ),
      ),
    ),
  ];
  const missingRelationItems = relationReferencedIds.filter(
    (id) => !contentItems.some((item) => item.id === id),
  );
  if (missingRelationItems.length)
    fail(
      "note_relation_dependency_outside_closure",
      "note relation target or candidate is outside the authorized closure",
      { ids: missingRelationItems },
    );
  const reachableItemIds = [...new Set(contentItems.map((row) => row.id))];
  for (const relation of noteRelations) {
    if (!noteSourceIds.includes(relation.source_item_id))
      fail(
        "note_relation_source_outside_closure",
        "note relation source is outside the authorized closure",
        { id: relation.id },
      );
    for (const id of [
      relation.target_item_id,
      ...(relation.target_candidate_ids ?? []),
    ].filter(Boolean))
      if (!reachableItemIds.includes(id))
        fail(
          "note_relation_dependency_outside_closure",
          "note relation target or candidate is outside the authorized closure",
          { id: relation.id },
        );
  }
  const runIds = idList(runRows);
  const runEvents = runIds.length
    ? await tx`
        SELECT id, run_id, sequence, type, payload, request_id,
               to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
        FROM run_events WHERE run_id = ANY(${runIds}::uuid[])
        ORDER BY run_id, sequence, id
      `
    : [];
  const artifacts = runIds.length
    ? await tx`
        SELECT id, run_id, body, checksum,
               to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
        FROM run_artifacts WHERE run_id = ANY(${runIds}::uuid[]) ORDER BY run_id
      `
    : [];
  const agentIds = [...new Set(runRows.map((row) => row.agent_id))];
  const agents = agentIds.length
    ? await tx`
        SELECT id, owner_key, template_id, name, role, purpose, instructions, specialties,
               version,
               to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
               to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at
        FROM agents WHERE owner_key = ${ownerKey} AND id = ANY(${agentIds}::uuid[]) ORDER BY id
      `
    : [];
  const attachments = reachableItemIds.length
    ? await tx`SELECT * FROM content_item_attachments WHERE owner_key = ${ownerKey} AND content_item_id = ANY(${reachableItemIds}::uuid[]) ORDER BY content_item_id, position, id`
    : [];
  const attachmentChecksums = [
    ...new Set(attachments.map((row) => row.checksum_sha256)),
  ];
  const assetBlobs = attachmentChecksums.length
    ? await tx`SELECT * FROM content_asset_blobs WHERE owner_key = ${ownerKey} AND checksum_sha256 = ANY(${attachmentChecksums}::text[]) ORDER BY checksum_sha256`
    : [];
  const assetByChecksum = new Map(
    assetBlobs.map((row) => [row.checksum_sha256, row]),
  );
  for (const attachment of attachments) {
    if (Number(attachment.version) !== 1)
      throw new UnsupportedReachableStateError("attachment_edit_version", [
        attachment.id,
      ]);
    const blob = assetByChecksum.get(attachment.checksum_sha256);
    if (!blob)
      fail(
        "missing_asset_ledger",
        "reachable attachment has no local asset ledger row",
        { id: attachment.id },
      );
    if (blob.state !== "published")
      throw new UnsupportedReachableStateError("unpublished_asset_blob", [
        attachment.checksum_sha256,
      ]);
    if (Number(blob.byte_size) !== Number(attachment.byte_size))
      fail(
        "asset_size_mismatch",
        "asset ledger and attachment sizes disagree",
        { checksum: attachment.checksum_sha256 },
      );
  }
  const unsupported = [
    [
      "library_item_preview",
      await tx`SELECT item_id AS id FROM library_item_previews WHERE item_id = ANY(${reachableItemIds}::uuid[])`,
    ],
    [
      "library_discover_decision",
      await tx`SELECT item_id AS id FROM library_discover_decisions WHERE item_id = ANY(${reachableItemIds}::uuid[])`,
    ],
    [
      "library_suggestion",
      await tx`SELECT id FROM library_suggestions WHERE owner_key = ${ownerKey} AND content_item_id = ANY(${reachableItemIds}::uuid[])`,
    ],
    [
      "discover_relevance_decision",
      await tx`SELECT signal_id AS id FROM discover_relevance_decisions WHERE owner_key = ${ownerKey} AND source_item_id = ANY(${reachableItemIds}::uuid[])`,
    ],
    [
      "people_field_source",
      await tx`SELECT id FROM person_field_sources WHERE owner_key = ${ownerKey} AND source_item_id = ANY(${reachableItemIds}::uuid[])`,
    ],
    [
      "person_alias_source",
      await tx`SELECT id FROM person_aliases WHERE owner_key = ${ownerKey} AND source_item_id = ANY(${reachableItemIds}::uuid[])`,
    ],
  ];
  for (const [family, rows] of unsupported)
    if (rows.length)
      throw new UnsupportedReachableStateError(family, idList(rows));
  await assertLaterSourceBoundary(tx, revision, {
    ownerKey,
    projectId,
    questIds,
    itemIds: reachableItemIds,
    attachments,
    noteRelations,
  });
  for (const row of projectEvents)
    if (
      ![
        "project_created",
        "checkpoint_saved",
        "project_state_changed",
        "project_resumed",
      ].includes(row.event_type)
    )
      throw new UnsupportedReachableStateError("project_event", [row.id]);
  for (const row of runEvents)
    if (!["changes_requested", "accepted"].includes(row.type))
      throw new UnsupportedReachableStateError("run_event", [row.id]);
  return {
    project,
    milestones,
    quests,
    prerequisites,
    projectEvents,
    projectLinks,
    questLinks,
    contentItems,
    noteRelations,
    runRows,
    runEvents,
    artifacts,
    agents,
    attachments,
    assetBlobs,
  };
}

function assertGraph(snapshot) {
  const questIds = new Set(snapshot.quests.map((row) => row.id));
  for (const row of snapshot.quests) {
    if (row.parent_quest_id && !questIds.has(row.parent_quest_id))
      fail(
        "missing_quest_parent",
        "quest parent is outside the selected project",
        { id: row.id },
      );
    if (
      row.milestone_id &&
      !snapshot.milestones.some(
        (milestone) => milestone.id === row.milestone_id,
      )
    )
      fail(
        "missing_milestone",
        "quest milestone is outside the selected project",
        { id: row.id },
      );
    if (
      row.source_item_id &&
      !snapshot.contentItems.some((item) => item.id === row.source_item_id)
    )
      fail(
        "missing_quest_source",
        "quest source is outside the selected project",
        { id: row.id },
      );
  }
  const visiting = new Set();
  const visited = new Set();
  const byId = new Map(snapshot.quests.map((row) => [row.id, row]));
  const visit = (id) => {
    if (visited.has(id)) return;
    if (visiting.has(id))
      fail("quest_cycle", "selected project contains a quest parent cycle", {
        id,
      });
    visiting.add(id);
    const parent = byId.get(id)?.parent_quest_id;
    if (parent) visit(parent);
    visiting.delete(id);
    visited.add(id);
  };
  for (const row of snapshot.quests) visit(row.id);
  const prereq = new Map();
  for (const row of snapshot.prerequisites) {
    if (!questIds.has(row.quest_id) || !questIds.has(row.prerequisite_quest_id))
      fail(
        "prerequisite_outside_project",
        "prerequisite edge leaves the selected project",
        { id: row.id },
      );
    if (!row.removed_at)
      prereq.set(row.quest_id, [
        ...(prereq.get(row.quest_id) ?? []),
        row.prerequisite_quest_id,
      ]);
  }
  const edgeVisit = (id, path = new Set()) => {
    if (path.has(id))
      fail(
        "prerequisite_cycle",
        "selected project contains a prerequisite cycle",
        { id },
      );
    const next = new Set(path).add(id);
    for (const parent of prereq.get(id) ?? []) edgeVisit(parent, next);
  };
  for (const id of questIds) edgeVisit(id);
  for (const run of snapshot.runRows) {
    if (!["completed", "failed", "cancelled"].includes(run.status))
      throw new UnsupportedReachableStateError("non_terminal_quest_run", [
        run.id,
      ]);
    if (run.status === "completed" && !run.review_state)
      throw new UnsupportedReachableStateError(
        "completed_unreviewed_quest_run",
        [run.id],
      );
    if (!snapshot.agents.some((agent) => agent.id === run.agent_id))
      fail("missing_agent", "quest run agent is not owned by local workspace", {
        id: run.id,
      });
  }
}

export async function readSelectedProjectGraph(
  sql,
  projectId,
  { ownerKey = OWNER_KEY, generatedAt } = {},
) {
  if (ownerKey !== OWNER_KEY)
    fail("unsupported_owner", "only the local owner is exportable", {
      ownerKey,
    });
  if (!UUID.test(projectId))
    fail("invalid_project_id", "selected project id must be a UUID", {
      projectId,
    });
  if (typeof generatedAt !== "string")
    fail(
      "generated_at_required",
      "projection requires an explicit generatedAt for determinism",
    );
  assertGeneratedAt(generatedAt);
  const result = await sql.begin(
    "isolation level repeatable read read only",
    async (tx) => {
      const snapshot = await readSnapshot(tx, projectId, ownerKey);
      assertGraph(snapshot);
      const runsById = new Map(snapshot.runRows.map((run) => [run.id, run]));
      const fixture = {
        generatedAt,
        projects: [projectRecord(snapshot.project)],
        contentItems: sorted(snapshot.contentItems).map(contentRecord),
        milestones: sorted(snapshot.milestones).map(milestoneRecord),
        quests: sorted(snapshot.quests).map(questRecord),
        prerequisites: sorted(snapshot.prerequisites).map(prerequisiteRecord),
        sourceLinks: sourceLinks(
          snapshot.project,
          snapshot.quests,
          snapshot.projectLinks,
          snapshot.questLinks,
        ),
        projectEvents: snapshot.projectEvents.map(eventRecord),
        companions: sorted(snapshot.agents).map(companionRecord),
        attempts: sorted(snapshot.runRows).map((row) =>
          attemptRecord(row, snapshot.runEvents),
        ),
        runEvents: snapshot.runEvents.map(runEventRecord),
        artifacts: sorted(snapshot.artifacts).map((row) =>
          artifactRecord(row, runsById),
        ),
        attachments: snapshot.attachments.map(attachmentRecord),
        noteRelations: snapshot.noteRelations.map(noteRelationRecord),
      };
      const rows = makeRecords(fixture, { schemaVersion: SCHEMA_VERSION });
      const recordsBytes = Buffer.from(
        `${rows.map((row) => canonicalJson(row)).join("\n")}\n`,
        "utf8",
      );
      const digest = await import("node:crypto").then(({ createHash }) =>
        createHash("sha256").update(recordsBytes).digest("hex"),
      );
      const manifest = manifestFor(fixture, rows, digest, {
        schemaVersion: SCHEMA_VERSION,
      });
      validateCanonicalRows(rows, manifest);
      return { manifest, rows, recordsSha256: digest, projectId, ownerKey };
    },
  );
  return result;
}

export { FORMAT, SCHEMA_VERSION };
