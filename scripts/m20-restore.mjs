import {
  assertFreeBytes,
  canonicalJson,
  copyFileVerified,
  provenance,
  streamFileDigest,
  validateBundle,
} from "./m20-export.mjs";
import {
  restoreRecurrenceBundle,
  validateRecurrenceBundle,
} from "./m13-recurrence-portable.mjs";
import {
  GALLERY_OCCURRENCE_MIGRATION,
  insertGalleryOccurrenceRow,
  readGalleryOccurrenceRows,
} from "./m24-gallery-occurrence-storage.mjs";
import {
  MOVEMENT_REVIEW_TABLES,
  REVIEWED_IMPORT_TABLES,
  splitReviewedImportMigrations,
} from "./vault/reviewed-migrations.mjs";
import { resetOfflineSyncState } from "./m20-selection-restore.mjs";
import { randomUUID } from "node:crypto";
import { mkdir, lstat, readdir, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RESTORE_ORDER = [
  "content_item",
  "project",
  "quest_group",
  "milestone",
  "quest",
  "quest_prerequisite",
  "source_link",
  "project_event",
  "companion",
  "attempt",
  "run_event",
  "artifact",
  "note_relation",
];
const HABIT_RESTORE_ORDER = ["habit", "habit_check_in"];
const RECURRING_TASK_RESTORE_ORDER = [
  "recurring_task",
  "recurring_task_occurrence",
];

const EXPECTED_CORE_MIGRATIONS = Array.from(
  { length: 17 },
  (_, index) =>
    `${String(index + 1).padStart(4, "0")}_${
      [
        "content_items",
        "content_item_originals",
        "content_item_tags",
        "workspace",
        "workspace_library",
        "project_checkpoints",
        "agents",
        "agent_grants",
        "agent_runs",
        "harness_execution",
        "library_enrichment",
        "library_previews_discover",
        "workstation_relay",
        "library_search_trigrams",
        "quest_prerequisites",
        "media_attachments",
        "weekly_shortlist",
      ][index]
    }`,
);
const MOVEMENT_MIGRATION = "0018_movement_assistant";
const COORDINATOR_SCHEMA_MIGRATION = "0033_m17_coordinator_schema";
const COORDINATOR_RECEIPT_MIGRATION = "0034_m17_coordinator_apply_receipts";
const GROUPING_MIGRATION = "0019_quest_grouping";
const NOTE_RELATIONS_MIGRATION = "0020_note_relations";
const PEOPLE_MIGRATION = "0021_people_identity";
const RELEVANCE_MIGRATION = "0022_relevance_suggestions";
const TEMPLATES_MIGRATION = "0023_workspace_templates";
const INTERACTIONS_MIGRATION = "0024_people_interactions";
const COLLECTIONS_MIGRATION = "0025_review_collections";
const LEDGER_MIGRATION = "0026_synthetic_import_ledger";
const PORTFOLIO_MIGRATION = "0027_portfolio";
const RECURRENCE_MIGRATION = "0028_recurrence";
const GENERATED_COLLECTION_MIGRATION = "0038_generated_collection_persistence";
const FOLLOW_UP_MIGRATION = "0039_people_followups_privacy";
const RECURRENCE_PUBLIC_TABLES = [
  "recurrences",
  "recurrence_occurrences",
  "recurrence_receipts",
  "recurrence_events",
];
const EXPECTED_PUBLIC_TABLES = [
  "agent_grants",
  "agent_runs",
  "agents",
  "content_asset_blobs",
  "content_items",
  "content_item_attachments",
  "library_discover_decisions",
  "library_item_previews",
  "library_suggestions",
  "project_events",
  "project_library_items",
  "project_milestones",
  "projects",
  "quest_library_items",
  "quest_prerequisites",
  "quests",
  "run_approvals",
  "run_artifacts",
  "run_events",
  "schema_migrations",
  "worker_heartbeat",
  "weekly_quest_memberships",
  "weekly_weeks",
  "workstation_events",
  "workstation_requests",
  "workstation_runners",
];
const HABIT_PUBLIC_TABLES = ["habits", "habit_check_ins"];
const RECURRING_TASK_PUBLIC_TABLES = [
  "recurring_tasks",
  "recurring_task_occurrences",
  "recurring_task_receipts",
];
const MOVEMENT_PUBLIC_TABLES = [
  ...EXPECTED_PUBLIC_TABLES,
  "assistant_requests",
];
const GROUPING_PUBLIC_TABLES = MOVEMENT_PUBLIC_TABLES;
const NOTE_RELATIONS_PUBLIC_TABLES = [
  ...GROUPING_PUBLIC_TABLES,
  "note_relations",
];
const TEMPLATES_PUBLIC_TABLES = [
  ...NOTE_RELATIONS_PUBLIC_TABLES,
  "project_templates",
  "quest_templates",
  "template_apply_receipts",
];
const PEOPLE_PUBLIC_TABLES = [
  "people",
  "person_aliases",
  "person_field_sources",
  "person_identity_decisions",
  "person_merge_candidates",
  "person_versions",
];
const INTERACTIONS_PUBLIC_TABLES = [
  "person_interactions",
  "person_interaction_versions",
  "person_interaction_sources",
  "person_relationships",
  "person_relationship_removals",
];
const FOLLOW_UP_PUBLIC_TABLES = ["person_follow_up_actions"];
const MOVEMENT_REVIEW_PUBLIC_TABLES = [...MOVEMENT_REVIEW_TABLES];
const HQ_PUBLIC_TABLES = [
  "project_areas",
  "note_features",
  "note_review_outcomes",
  "hq_migration_batches",
  "hq_migration_entries",
  "hq_migration_effects",
  "hq_graph_migration_batches",
  "hq_graph_migration_entries",
];
const FOLLOW_UP_GUARD_TRIGGERS = [
  "m25_legacy_follow_up_guard",
  "m25_legacy_snapshot_follow_up_guard",
  "person_follow_up_actions_validate",
  "person_follow_up_actions_no_update",
  "person_follow_up_actions_no_delete",
];
const FOLLOW_UP_GUARD_CONSTRAINTS = [
  "person_interactions_follow_up_state_ck",
  "person_interaction_versions_follow_up_state_ck",
  "person_interaction_versions_owner_interaction_version_uq",
  "people_owner_id_uq",
  "person_interactions_owner_person_id_uq",
  "person_follow_up_actions_person_fk",
  "person_follow_up_actions_interaction_fk",
  "person_follow_up_actions_version_pair_ck",
  "person_follow_up_actions_snapshot_fk",
  "person_follow_up_actions_interaction_version_uq",
];
const COLLECTIONS_PUBLIC_TABLES = [
  "review_collections",
  "review_collection_members",
  "review_collection_action_receipts",
];
const LEDGER_PUBLIC_TABLES = [
  "import_batches",
  "import_ledger_entries",
  "import_blob_leases",
  "import_operation_receipts",
];
const PORTFOLIO_PUBLIC_TABLES = ["portfolio_batch_receipts", "quest_events"];
const EMPTY_OPERATIONAL_TABLES = [
  "run_approvals",
  "worker_heartbeat",
  "library_suggestions",
  "library_item_previews",
  "library_discover_decisions",
  "workstation_runners",
  "workstation_requests",
  "workstation_events",
  "weekly_weeks",
  "weekly_quest_memberships",
];
const OFFLINE_SYNC_TABLES = [
  "offline_sync_bootstrap_records",
  "offline_sync_bootstraps",
  "offline_sync_changes",
  "offline_sync_state",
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

function mapDbRows(type, rows, { includeGrouping = false } = {}) {
  return rows.map((row) => {
    const record =
      type === "recurring_task"
        ? {
            id: String(row.id), requestId: String(row.request_id), title: String(row.title),
            projectId: row.project_id == null ? null : String(row.project_id),
            questGroupId: row.quest_group_id == null ? null : String(row.quest_group_id),
            legacyRecurrenceId: row.legacy_recurrence_id == null ? null : String(row.legacy_recurrence_id),
            legacyTemplateId: row.legacy_template_id == null ? null : String(row.legacy_template_id),
            legacyTemplateVersion: row.legacy_template_version == null ? null : number(row.legacy_template_version),
            timezone: String(row.timezone), startDate: String(row.start_date),
            endDate: row.end_date == null ? null : String(row.end_date), frequency: String(row.frequency),
            scheduleInterval: number(row.schedule_interval), weekdays: (row.weekdays ?? []).map(String),
            monthDay: row.month_day == null ? null : row.month_day === "last" ? "last" : number(row.month_day), dueOffsetDays: number(row.due_offset_days),
            state: String(row.state), archivedFromState: row.archived_from_state == null ? null : String(row.archived_from_state),
            archivedAt: iso(row.archived_at), lastSatisfiedOn: row.last_satisfied_on == null ? null : String(row.last_satisfied_on),
            createdAt: iso(row.created_at), updatedAt: iso(row.updated_at), version: number(row.version),
          }
        : type === "recurring_task_occurrence"
          ? {
              id: String(row.id), recurringTaskId: String(row.recurring_task_id), occurrenceKey: String(row.occurrence_key),
              scheduledOn: String(row.scheduled_on), dueOn: String(row.due_on), state: String(row.state),
              completedAt: iso(row.completed_at), createdAt: iso(row.created_at), updatedAt: iso(row.updated_at), version: number(row.version),
            }
          : type === "habit"
        ? {
            id: String(row.id),
            requestId: String(row.request_id),
            title: String(row.title),
            weekdays: (row.weekdays ?? []).map(String),
            state: String(row.state),
            archivedAt: iso(row.archived_at),
            createdAt: iso(row.created_at),
            updatedAt: iso(row.updated_at),
            version: number(row.version),
          }
        : type === "habit_check_in"
          ? {
              id: String(row.id),
              habitId: String(row.habit_id),
              checkInDate: String(row.check_in_date),
              completed: Boolean(row.completed),
              createdAt: iso(row.created_at),
              updatedAt: iso(row.updated_at),
              version: number(row.version),
            }
          : type === "quest_group"
            ? {
                id: String(row.id),
                requestId: String(row.request_id),
                projectId: row.project_id == null ? null : String(row.project_id),
                title: String(row.title),
                notes: String(row.notes),
                legacyRootTaskId: row.legacy_root_task_id == null ? null : String(row.legacy_root_task_id),
                createdAt: iso(row.created_at),
                updatedAt: iso(row.updated_at),
                version: number(row.version),
              }
          : type === "content_item"
            ? {
                id: String(row.id),
                requestId: String(row.request_id),
                kind: String(row.kind),
                title: String(row.title),
                body: String(row.body),
                originalUrl:
                  row.original_url == null ? null : String(row.original_url),
                originalBody:
                  row.original_body == null ? null : String(row.original_body),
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
                  ...(row.resume_quest_id
                    ? { resumeQuestId: String(row.resume_quest_id) }
                    : {}),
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
                      ...(includeGrouping
                        ? {
                            parentQuestId:
                              row.parent_quest_id == null
                                ? null
                                : String(row.parent_quest_id),
                            milestoneId:
                              row.milestone_id == null
                                ? null
                                : String(row.milestone_id),
                          }
                        : {}),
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
                                row.quest_id == null
                                  ? null
                                  : String(row.quest_id),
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
                              model:
                                row.model == null ? null : String(row.model),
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
                            : type === "attachment"
                              ? {
                                  id: String(row.id),
                                  contentItemId: String(row.content_item_id),
                                  sourceKey: String(row.source_key),
                                  originalReference: String(
                                    row.original_reference,
                                  ),
                                  sourceMediaType:
                                    row.source_media_type == null
                                      ? null
                                      : String(row.source_media_type),
                                  detectedMediaType: String(
                                    row.detected_media_type,
                                  ),
                                  checksumSha256: String(row.checksum_sha256),
                                  byteSize: number(row.byte_size),
                                  position: number(row.position),
                                  caption:
                                    row.caption == null
                                      ? null
                                      : String(row.caption),
                                  version: number(row.version ?? 1),
                                }
                              : type === "note_relation"
                                ? {
                                    id: String(row.id),
                                    requestId: String(row.request_id),
                                    callerId: String(row.caller_id),
                                    importId:
                                      row.import_id == null
                                        ? null
                                        : String(row.import_id),
                                    sourceItemId: String(row.source_item_id),
                                    sourceVersion: number(row.source_version),
                                    sourceChecksum: String(
                                      row.source_checksum,
                                    ).toLowerCase(),
                                    occurrenceLocator: String(
                                      row.occurrence_locator,
                                    ),
                                    rawTarget: String(row.raw_target),
                                    rawFragment:
                                      row.raw_fragment == null
                                        ? null
                                        : String(row.raw_fragment),
                                    rawLabel:
                                      row.raw_label == null
                                        ? null
                                        : String(row.raw_label),
                                    relationType: String(row.relation_type),
                                    targetItemId:
                                      row.target_item_id == null
                                        ? null
                                        : String(row.target_item_id),
                                    targetStatus: String(row.target_status),
                                    anchorStatus: String(row.anchor_status),
                                    targetCandidateIds: (
                                      row.target_candidate_ids ?? []
                                    ).map((id) => String(id)),
                                    relationStatus: String(row.relation_status),
                                    retiredAt: iso(row.retired_at),
                                    createdAt: iso(row.created_at),
                                    updatedAt: iso(row.updated_at),
                                    version: number(row.version),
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

function byStableId(a, b) {
  return a.id.localeCompare(b.id);
}

function occurrenceOrder(value) {
  const match = /^line:(\d+):(\d+)$/.exec(value ?? "");
  return match
    ? [Number(match[1]), Number(match[2])]
    : [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
}

function byNoteRelationOccurrence(a, b) {
  const source = a.record.sourceItemId.localeCompare(b.record.sourceItemId);
  if (source) return source;
  const [aLine, aColumn] = occurrenceOrder(a.record.occurrenceLocator);
  const [bLine, bColumn] = occurrenceOrder(b.record.occurrenceLocator);
  return (
    aLine - bLine ||
    aColumn - bColumn ||
    a.record.occurrenceLocator.localeCompare(b.record.occurrenceLocator) ||
    a.id.localeCompare(b.id)
  );
}

function sortAttempts(rows) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const visiting = new Set();
  const visited = new Set();
  const ordered = [];
  const visit = (row) => {
    if (visited.has(row.id)) return;
    if (visiting.has(row.id))
      throw new Error("attempt previousRunId chain is cyclic");
    visiting.add(row.id);
    if (row.record.previousRunId !== null) {
      const previous = byId.get(row.record.previousRunId);
      if (!previous)
        throw new Error("attempt previousRunId predecessor is missing");
      visit(previous);
    }
    visiting.delete(row.id);
    visited.add(row.id);
    ordered.push(row);
  };
  [...rows].sort(byStableId).forEach(visit);
  return ordered;
}

function sortQuests(rows) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const visiting = new Set();
  const visited = new Set();
  const ordered = [];
  const visit = (row) => {
    if (visited.has(row.id)) return;
    if (visiting.has(row.id)) throw new Error("quest parent cycle");
    visiting.add(row.id);
    if (row.record.parentQuestId) {
      const parent = byId.get(row.record.parentQuestId);
      if (!parent) throw new Error("quest parent reference is broken");
      visit(parent);
    }
    visiting.delete(row.id);
    visited.add(row.id);
    ordered.push(row);
  };
  [...rows].sort(byStableId).forEach(visit);
  return ordered;
}

const SHA256 = /^[a-f0-9]{64}$/;
const MAX_MEDIA_BYTES = 512 * 1024 * 1024;

async function assertPrivateRoot(root) {
  if (typeof root !== "string" || !root || resolve(root) !== root)
    throw new Error("media restore requires an absolute private asset root");
  const absolute = resolve(root);
  await assertNoSymlinkAncestors(absolute);
  try {
    const entry = await lstat(absolute);
    assertPrivateDirectory(entry, "media restore asset root");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    await mkdir(absolute, { recursive: true, mode: 0o700 });
    const entry = await lstat(absolute);
    assertPrivateDirectory(entry, "media restore asset root");
  }
  return absolute;
}

function assertPrivateDirectory(entry, label) {
  if (!entry.isDirectory() || entry.isSymbolicLink())
    throw new Error(`${label} must be a private directory`);
  if (process.platform !== "win32" && (entry.mode & 0o077) !== 0)
    throw new Error(`${label} permissions are too broad`);
}

async function assertNoSymlinkAncestors(target) {
  let current = resolve(target);
  const ancestors = [];
  while (true) {
    ancestors.push(current);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  for (const ancestor of ancestors.reverse()) {
    try {
      const entry = await lstat(ancestor);
      if (entry.isSymbolicLink())
        throw new Error("media restore asset path contains a symbolic link");
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
}

async function provisionMedia(plan, assetRoot) {
  if (!plan.mediaAttachments.length) return [];
  const root = await assertPrivateRoot(assetRoot);
  const uniqueSizes = new Map(
    plan.mediaAttachments.map((row) => [
      row.record.checksumSha256,
      row.record.byteSize,
    ]),
  );
  await assertFreeBytes(
    root,
    [...uniqueSizes.values()].reduce((sum, size) => sum + size, 0),
    "media restore staging",
  );
  const provisioned = new Map();
  for (const row of plan.mediaAttachments) {
    const record = row.record;
    if (
      !SHA256.test(record.checksumSha256) ||
      record.byteSize > MAX_MEDIA_BYTES
    )
      throw new Error(`invalid media attachment bytes: ${row.id}`);
    if (provisioned.has(record.checksumSha256)) continue;
    const source = join(plan.bundle, record.path);
    try {
      await streamFileDigest(source, {
        expectedSha256: record.checksumSha256,
        expectedSize: record.byteSize,
        label: "media attachment bytes",
      });
    } catch {
      throw new Error(`media attachment bytes checksum mismatch: ${row.id}`);
    }
    const destination = join(
      root,
      record.checksumSha256.slice(0, 2),
      record.checksumSha256,
    );
    await assertNoSymlinkAncestors(destination);
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
    const destinationParent = await lstat(dirname(destination));
    assertPrivateDirectory(destinationParent, "managed asset directory");
    let existing = false;
    try {
      const entry = await lstat(destination);
      if (entry.isSymbolicLink() || !entry.isFile() || entry.nlink !== 1)
        throw new Error(
          "managed asset destination is not an immutable regular file",
        );
      let current;
      try {
        current = await streamFileDigest(destination, {
          expectedSha256: record.checksumSha256,
          expectedSize: record.byteSize,
          label: "managed asset",
        });
      } catch {
        throw new Error(
          `managed asset checksum mismatch: ${record.checksumSha256}`,
        );
      }
      if (current.size !== record.byteSize)
        throw new Error(
          `managed asset checksum mismatch: ${record.checksumSha256}`,
        );
      existing = true;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    if (!existing) {
      const stagingDirectory = join(root, ".staging");
      await assertNoSymlinkAncestors(stagingDirectory);
      await mkdir(stagingDirectory, { recursive: true, mode: 0o700 });
      const stagingEntry = await lstat(stagingDirectory);
      assertPrivateDirectory(stagingEntry, "managed asset staging directory");
      const stagedNames = (await readdir(stagingDirectory)).filter((name) =>
        new RegExp(`^\\.asset-${record.checksumSha256}-[0-9a-f-]+\\.tmp$`).test(
          name,
        ),
      );
      let stagedPath = null;
      for (const name of stagedNames.sort()) {
        const candidate = join(stagingDirectory, name);
        await assertNoSymlinkAncestors(candidate);
        const entry = await lstat(candidate);
        if (entry.isSymbolicLink() || !entry.isFile() || entry.nlink !== 1)
          throw new Error(
            "managed asset staging entry is not an immutable regular file",
          );
        try {
          await streamFileDigest(candidate, {
            expectedSha256: record.checksumSha256,
            expectedSize: record.byteSize,
            label: "managed asset staging",
          });
        } catch {
          throw new Error(
            `managed asset staging checksum mismatch: ${record.checksumSha256}`,
          );
        }
        stagedPath = candidate;
        break;
      }
      if (!stagedPath) {
        stagedPath = join(
          stagingDirectory,
          `.asset-${record.checksumSha256}-${randomUUID()}.tmp`,
        );
        try {
          await copyFileVerified(source, stagedPath, {
            expectedSha256: record.checksumSha256,
            expectedSize: record.byteSize,
            label: "media attachment bytes",
          });
        } catch {
          throw new Error(
            `media attachment bytes checksum mismatch: ${row.id}`,
          );
        }
      }
      try {
        await rename(stagedPath, destination);
      } catch (error) {
        if (error?.code !== "EEXIST") {
          await rm(stagedPath, { force: true });
          throw error;
        }
        try {
          await streamFileDigest(destination, {
            expectedSha256: record.checksumSha256,
            expectedSize: record.byteSize,
            label: "managed asset",
          });
        } catch {
          throw new Error(
            `managed asset checksum mismatch: ${record.checksumSha256}`,
          );
        }
        await rm(stagedPath, { force: true });
      }
      try {
        await streamFileDigest(destination, {
          expectedSha256: record.checksumSha256,
          expectedSize: record.byteSize,
          label: "managed asset",
        });
      } catch {
        throw new Error(
          `managed asset checksum mismatch: ${record.checksumSha256}`,
        );
      }
    }
    provisioned.set(record.checksumSha256, {
      checksumSha256: record.checksumSha256,
      byteSize: record.byteSize,
      path: destination,
    });
  }
  return [...provisioned.values()];
}

export async function buildRestorePlan(bundleDirectory) {
  const validated = await validateBundle(bundleDirectory, {
    includeRecords: true,
  });
  const rows = sanitizeRetiredLibraryMetadataRows(validated.rows);
  const habits = rows.some(
    (row) => row.type === "habit" || row.type === "habit_check_in",
  );
  const recurringTasks = rows.some(
    (row) =>
      row.type === "recurring_task" || row.type === "recurring_task_occurrence",
  );
  const questGroups = rows.some((row) => row.type === "quest_group");
  const restoreOrder = [
    ...(habits ? HABIT_RESTORE_ORDER : []),
    ...RESTORE_ORDER,
    ...(recurringTasks ? RECURRING_TASK_RESTORE_ORDER : []),
  ];
  const unsupported = rows.filter(
    (row) => !restoreOrder.includes(row.type) && row.type !== "attachment",
  );
  if (unsupported.length)
    throw new Error(`unsupported restore record type: ${unsupported[0].type}`);
  const unsupportedAttempts = rows.filter(
    (row) =>
      row.type === "attempt" &&
      !["quest", "library_enrichment"].includes(row.record.runKind),
  );
  if (unsupportedAttempts.length)
    throw new Error(
      `unsupported restore run kind: ${unsupportedAttempts[0].record.runKind}`,
    );
  const grouping = rows.some(
    (row) =>
      row.type === "quest" &&
      (Object.hasOwn(row.record, "parentQuestId") ||
        Object.hasOwn(row.record, "milestoneId")),
  );
  const noteRelations = rows.some((row) => row.type === "note_relation");
  const pendingAttachments = grouped(rows, "attachment").map((row) => ({
    id: row.id,
    path: row.record.path,
    sha256: row.record.sha256,
    sourceRefs: row.record.sourceRefs,
    ...(row.record.sourceKey !== undefined
      ? {
          sourceKey: row.record.sourceKey,
          position: row.record.position,
          caption: row.record.caption,
          status: "validated_m24_media_attachment",
        }
      : { status: "pending_m24_attachment_contract" }),
  }));
  const mediaAttachments = grouped(rows, "attachment")
    .filter((row) => row.record.sourceKey !== undefined)
    .sort(
      (a, b) =>
        a.record.sourceRefs
          .find((ref) => ref.type === "content_item")
          .id.localeCompare(
            b.record.sourceRefs.find((ref) => ref.type === "content_item").id,
          ) ||
        a.record.position - b.record.position ||
        a.record.sourceKey.localeCompare(b.record.sourceKey) ||
        byStableId(a, b),
    );
  const unsupportedMediaAttachments = mediaAttachments
    .filter((row) => {
      const contentRefs = row.record.sourceRefs.filter(
        (ref) => ref.type === "content_item",
      );
      return (
        contentRefs.length !== 1 ||
        row.record.sourceRefs.some((ref) => ref.type !== "content_item")
      );
    })
    .map((row) => ({
      id: row.id,
      sourceRefs: row.record.sourceRefs,
      status: "unsupported_m24_media_source_refs",
      reason:
        "media source references include provenance that the current destination schema cannot persist losslessly",
    }));
  const orderedRows = restoreOrder
    .flatMap((type) => {
      const typeRows = grouped(rows, type);
      if (type === "attempt") return sortAttempts(typeRows);
      if (
        type === "quest" &&
        typeRows.some((row) => row.record.parentQuestId !== undefined)
      )
        return sortQuests(typeRows);
      if (type === "note_relation")
        return [...typeRows].sort(byNoteRelationOccurrence);
      return [...typeRows].sort((a, b) =>
        type === "project_event"
          ? a.record.projectId.localeCompare(b.record.projectId) ||
            a.record.createdAt.localeCompare(b.record.createdAt) ||
            byStableId(a, b)
          : type === "run_event"
            ? a.record.runId.localeCompare(b.record.runId) ||
              a.record.sequence - b.record.sequence ||
              byStableId(a, b)
            : byStableId(a, b),
      );
    })
    .filter((row) => row.type !== "companion");
  return {
    bundle: validated.bundle,
    manifest: validated.manifest,
    rows,
    orderedRows,
    pendingAttachments,
    mediaAttachments,
    unsupportedMediaAttachments,
    grouping,
    questGroups,
    noteRelations,
    habits,
    recurringTasks,
    restoreOrder,
    counts: validated.counts,
  };
}

/**
 * Project legacy portable rows onto the post-retirement contract. The bundle
 * checksum is verified by validateBundle before this projection, so old
 * inputs remain auditable while retired values can never reach SQL inserts.
 */
export function sanitizeRetiredLibraryMetadataRows(rows) {
  return rows.map((row) => {
    if (row.type === "content_item") {
      const retired = new Set([
        "context",
        "userComment",
        "originalUserComment",
        "reviewStage",
        "reviewPriority",
        "user_comment",
        "original_user_comment",
        "review_stage",
        "review_priority",
      ]);
      const record = Object.fromEntries(
        Object.entries(row.record).filter(([key]) => !retired.has(key)),
      );
      return { ...row, record };
    }
    if (row.type === "attempt" && row.record.runKind === "library_enrichment") {
      const scope = row.record.scope;
      if (scope && Object.hasOwn(scope, "questNotes"))
        return {
          ...row,
          record: { ...row.record, scope: { ...scope, questNotes: null } },
        };
    }
    return row;
  });
}

export async function dryRunRestore(bundleDirectory) {
  const {
    readRecoveryManifestFormat,
    SELECTED_RECOVERY_FORMAT,
    validateSelectedBundle,
  } = await import("./m20-selection.mjs");
  if (
    (await readRecoveryManifestFormat(bundleDirectory)) ===
    SELECTED_RECOVERY_FORMAT
  ) {
    const { manifest, recordCounts, recordsSha256 } =
      await validateSelectedBundle(bundleDirectory);
    await assertCliSelectedProfile(manifest);
    return { mode: "dry_run", recordCounts, recordsSha256 };
  }
  const plan = await buildRestorePlan(bundleDirectory);
  return {
    mode: "dry_run",
    schemaVersion: plan.manifest.schemaVersion,
    counts: plan.counts,
    grouping: plan.grouping,
    noteRelations: plan.noteRelations,
    restoreOrder: plan.restoreOrder,
    pendingAttachments: plan.pendingAttachments,
    unsupportedMediaAttachments: plan.unsupportedMediaAttachments,
    mediaAttachments: plan.mediaAttachments.map((row) => ({
      id: row.id,
      sourceKey: row.record.sourceKey,
      position: row.record.position,
      checksumSha256: row.record.checksumSha256,
      byteSize: row.record.byteSize,
      caption: row.record.caption,
    })),
  };
}

const SEEDED_AGENTS = [
  [
    "b2d3b6a5-9e68-4f49-8c1d-5c2f3e0d7a01",
    "scout",
    "Scout",
    "Research companion",
    "Finds and compares useful sources.",
    "Compare the supplied evidence and identify uncertainty and missing sources.",
    ["Source comparison", "Research summaries"],
  ],
  [
    "b2d3b6a5-9e68-4f49-8c1d-5c2f3e0d7a02",
    "patch",
    "Patch",
    "Build companion",
    "Turns clear ideas into working drafts.",
    "Explain technical tradeoffs and suggest a practical next step.",
    ["Technical analysis", "Planning"],
  ],
  [
    "b2d3b6a5-9e68-4f49-8c1d-5c2f3e0d7a03",
    "muse",
    "Muse",
    "Writing companion",
    "Helps shape a thoughtful first draft.",
    "Develop a clear draft grounded in the supplied brief.",
    ["Drafting", "Editing"],
  ],
  [
    "b2d3b6a5-9e68-4f49-8c1d-5c2f3e0d7a04",
    "sage",
    "Sage",
    "Planning companion",
    "Helps turn scattered thoughts into a gentle next step.",
    "Distill the supplied material into a useful reference.",
    ["Synthesis", "Knowledge organization"],
  ],
  [
    "b2d3b6a5-9e68-4f49-8c1d-5c2f3e0d7a05",
    "pip",
    "Pip",
    "Triage companion",
    "Keeps small tasks moving without adding noise.",
    "Break the work into clear, manageable next steps.",
    ["Checklists", "Task breakdown"],
  ],
].map(([id, templateId, name, role, purpose, instructions, specialties]) => ({
  id,
  templateId,
  name,
  role,
  purpose,
  instructions,
  specialties,
  version: 1,
}));
const MOVEMENT_AGENT = {
  ownerKey: "local",
  id: "b2d3b6a5-9e68-4f49-8c1d-5c2f3e0d7a06",
  templateId: "movement",
  name: "Movement",
  role: "Workspace guide",
  purpose: "Answers questions from selected Momentum records.",
  instructions:
    "Use only the supplied project checkpoints and Library facts. Cite each useful claim and say when evidence is missing.",
  specialties: ["Workspace guidance", "Source grounding"],
  version: 1,
};

const GENERALIST_AGENT = {
  ownerKey: "local",
  id: "c624e67d-92b4-4c11-b0c5-8f4a581847d5",
  templateId: "opencode-generalist",
  name: "Generalist",
  role: "OpenCode Go generalist",
  purpose: "Drafts task results from reviewed evidence.",
  instructions: "",
  specialties: [],
  version: 1,
};

export async function assertDisposableDestination(
  tx,
  state,
  galleryOccurrences,
  { recurrence = false } = {},
) {
  if (!/^momentum_m20_[a-z0-9_]+$/i.test(state.name))
    throw new Error(
      "restore requires an explicitly named disposable M20 destination",
    );
  const [database] = await tx`SELECT current_database() AS name`;
  if (String(database?.name) !== state.name)
    throw new Error(
      "destination identity does not match the explicit disposable target",
    );
  const [attestation] = await tx`
    SELECT nonce FROM pg_temp.momentum_restore_attestation
    WHERE nonce=${state.nonce}
  `;
  if (!attestation)
    throw new Error("disposable restore attestation is missing or stale");
  const migrations = await tx`SELECT id FROM schema_migrations ORDER BY id`;
  const migrationLedger = migrations.map((row) => String(row.id));
  const {
    base: migrationIds,
    reviewed: hasReviewedImportSchema,
    movementReview: hasMovementReviewSchema,
    taskPlanning: hasTaskPlanningSchema,
    hqMigration: hasHqSchema,
    taskArchive: hasTaskArchive,
    weeklyRollover: hasWeeklyRollover,
    companionHarness: hasCompanionHarness,
    agentPrompts: hasAgentPrompts,
    noteRelationResolutions: hasNoteRelationResolutions,
    workflowPromptCatalog,
    nativeSources,
    scratchUndo,
    productWorkflows,
    offlineSync,
    attachmentUploadSessions,
    offlineOperationReceipts,
    attachmentUploadWireIdentity,
    crewProfilesAssets,
    generalistRunIdentity,
    libraryMetadataRetirement,
    workspaceAssistant,
    habitTracking,
  } = splitReviewedImportMigrations(migrationLedger);
  const followUpMarkers = migrationIds.filter(
    (id) => id === FOLLOW_UP_MIGRATION,
  );
  if (followUpMarkers.length > 1)
    throw new Error(
      "destination has duplicate People follow-up migration markers",
    );
  const baseMigrationIds = migrationIds.filter(
    (id) => id !== FOLLOW_UP_MIGRATION,
  );
  // splitReviewedImportMigrations checks the complete ordered HQ and later suffix.
  if (hasTaskArchive) {
    const [archiveColumn] = await tx`
      SELECT 1 FROM information_schema.columns
      WHERE table_schema='public' AND table_name='quests'
        AND column_name='archived_at'
        AND data_type='timestamp with time zone' AND is_nullable='YES'
    `;
    if (!archiveColumn) throw new Error("Task archive schema is incomplete");
  }
  if (hasWeeklyRollover) {
    const [rolloverTable] = await tx`
      SELECT 1 FROM information_schema.tables
      WHERE table_schema='public' AND table_name='weekly_rollover_receipts'
    `;
    if (!rolloverTable) throw new Error("Weekly rollover schema is incomplete");
    const rolloverColumns = await tx`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema='public' AND table_name='weekly_rollover_receipts'
        AND column_name IN ('owner_key','week_start','previous_week_start','processed_cutoff','carried_count','created_at')
    `;
    if (rolloverColumns.length !== 6)
      throw new Error("Weekly rollover receipt schema is incomplete");
  }
  if (hasCompanionHarness) {
    const [harnessColumn] = await tx`
      SELECT 1 FROM information_schema.columns
      WHERE table_schema='public' AND table_name='agents'
        AND column_name='default_harness_id' AND data_type='text'
        AND is_nullable='NO' AND column_default LIKE '%opencode-go%'
    `;
    if (!harnessColumn)
      throw new Error("Companion harness schema is incomplete");
  }
  const coreMigrations =
    canonicalJson(baseMigrationIds) === canonicalJson(EXPECTED_CORE_MIGRATIONS);
  const movementMigrations =
    canonicalJson(baseMigrationIds) ===
    canonicalJson([...EXPECTED_CORE_MIGRATIONS, MOVEMENT_MIGRATION]);
  const groupingMigrations =
    canonicalJson(baseMigrationIds) ===
    canonicalJson([
      ...EXPECTED_CORE_MIGRATIONS,
      MOVEMENT_MIGRATION,
      GROUPING_MIGRATION,
    ]);
  const noteRelationMigrations =
    canonicalJson(baseMigrationIds) ===
    canonicalJson([
      ...EXPECTED_CORE_MIGRATIONS,
      MOVEMENT_MIGRATION,
      NOTE_RELATIONS_MIGRATION,
    ]);
  const groupedNoteRelationIds = [
    ...EXPECTED_CORE_MIGRATIONS,
    MOVEMENT_MIGRATION,
    GROUPING_MIGRATION,
    NOTE_RELATIONS_MIGRATION,
  ];
  const groupingNoteRelationMigrations =
    canonicalJson(baseMigrationIds) === canonicalJson(groupedNoteRelationIds);
  const peopleMigrationIds = [...groupedNoteRelationIds, PEOPLE_MIGRATION];
  const relevanceMigrationIds = [...peopleMigrationIds, RELEVANCE_MIGRATION];
  const templateMigrationIds = [...relevanceMigrationIds, TEMPLATES_MIGRATION];
  const interactionsMigrationIds = [
    ...templateMigrationIds,
    INTERACTIONS_MIGRATION,
  ];
  const ledgerMigrationIds = [
    ...interactionsMigrationIds,
    COLLECTIONS_MIGRATION,
    LEDGER_MIGRATION,
  ];
  const portfolioMigrationIds = [...ledgerMigrationIds, PORTFOLIO_MIGRATION];
  const coordinatorMigrationIds = [
    ...portfolioMigrationIds,
    COORDINATOR_SCHEMA_MIGRATION,
    COORDINATOR_RECEIPT_MIGRATION,
  ];
  const coordinatorRecurrenceMigrationIds = [
    ...portfolioMigrationIds,
    RECURRENCE_MIGRATION,
    COORDINATOR_SCHEMA_MIGRATION,
    COORDINATOR_RECEIPT_MIGRATION,
  ];
  const coordinatorGalleryMigrationIds = [
    ...coordinatorRecurrenceMigrationIds,
    GALLERY_OCCURRENCE_MIGRATION,
  ];
  const coordinatorNoRecurrenceGalleryMigrationIds = [
    ...coordinatorMigrationIds,
    GALLERY_OCCURRENCE_MIGRATION,
  ];
  const generatedCollectionMigrationIds = [
    ...coordinatorGalleryMigrationIds,
    GENERATED_COLLECTION_MIGRATION,
  ];
  const hasCoordinatorSchema = [
    coordinatorMigrationIds,
    coordinatorRecurrenceMigrationIds,
    coordinatorGalleryMigrationIds,
    coordinatorNoRecurrenceGalleryMigrationIds,
    generatedCollectionMigrationIds,
  ].some((ids) => canonicalJson(baseMigrationIds) === canonicalJson(ids));
  const hasGeneratedCollectionPersistence =
    !libraryMetadataRetirement &&
    canonicalJson(baseMigrationIds) ===
      canonicalJson(generatedCollectionMigrationIds);
  const hasGeneratedCollectionSchema =
    hasGeneratedCollectionPersistence || Boolean(libraryMetadataRetirement);
  const hasFollowUpSchema =
    followUpMarkers.length === 1 && hasGeneratedCollectionSchema;
  if (hasReviewedImportSchema && !hasFollowUpSchema)
    throw new Error("reviewed import requires the exact previous schema");
  const hasRecurrenceSchema =
    canonicalJson(baseMigrationIds) ===
      canonicalJson([
        ...portfolioMigrationIds,
        RECURRENCE_MIGRATION,
        GALLERY_OCCURRENCE_MIGRATION,
      ]) ||
    canonicalJson(baseMigrationIds) ===
      canonicalJson(coordinatorGalleryMigrationIds) ||
    hasGeneratedCollectionSchema;
  const hasImportedGallerySchema =
    hasRecurrenceSchema ||
    canonicalJson(baseMigrationIds) ===
      canonicalJson([...portfolioMigrationIds, GALLERY_OCCURRENCE_MIGRATION]) ||
    canonicalJson(baseMigrationIds) ===
      canonicalJson(coordinatorNoRecurrenceGalleryMigrationIds);
  const hasHabitSchema = Boolean(habitTracking);
  const hasRecurringTaskSchema = migrationLedger.includes("0080_recurring_tasks");
  if (recurrence && !hasRecurrenceSchema)
    throw new Error(
      "recurrence restore requires the exact disposable 0028 and 0036 migration set",
    );
  if (galleryOccurrences !== undefined && !hasImportedGallerySchema)
    throw new Error(
      "imported gallery bundle requires the gallery occurrence migration",
    );
  const hasPortfolioSchema =
    canonicalJson(baseMigrationIds) === canonicalJson(portfolioMigrationIds) ||
    hasImportedGallerySchema ||
    hasCoordinatorSchema;
  const hasCollectionsSchema =
    canonicalJson(baseMigrationIds) ===
      canonicalJson([...interactionsMigrationIds, COLLECTIONS_MIGRATION]) ||
    canonicalJson(baseMigrationIds) === canonicalJson(ledgerMigrationIds) ||
    hasPortfolioSchema;
  const hasLedgerSchema =
    canonicalJson(baseMigrationIds) === canonicalJson(ledgerMigrationIds) ||
    hasPortfolioSchema;
  const hasLedgerOrPortfolioSchema = hasLedgerSchema || hasPortfolioSchema;
  const hasInteractionsSchema =
    canonicalJson(baseMigrationIds) ===
      canonicalJson(interactionsMigrationIds) ||
    hasCollectionsSchema ||
    hasLedgerSchema;
  const hasTemplateSchema =
    canonicalJson(baseMigrationIds) === canonicalJson(templateMigrationIds) ||
    hasInteractionsSchema;
  const hasRelevanceSchema =
    canonicalJson(baseMigrationIds) === canonicalJson(relevanceMigrationIds) ||
    hasTemplateSchema;
  const hasPeopleSchema =
    canonicalJson(baseMigrationIds) === canonicalJson(peopleMigrationIds) ||
    hasRelevanceSchema ||
    hasLedgerSchema;
  if (
    !coreMigrations &&
    !movementMigrations &&
    !groupingMigrations &&
    !noteRelationMigrations &&
    !groupingNoteRelationMigrations &&
    !hasPeopleSchema &&
    !hasLedgerOrPortfolioSchema &&
    !hasCoordinatorSchema &&
    !hasFollowUpSchema &&
    !hasHabitSchema
  )
    throw new Error(
      "destination migration set is not the exact disposable set",
    );
  const hasGroupingSchema =
    groupingMigrations || groupingNoteRelationMigrations || hasPeopleSchema;
  const hasNoteRelationsSchema =
    noteRelationMigrations || groupingNoteRelationMigrations || hasPeopleSchema;
  const hasMovementSchema =
    movementMigrations ||
    hasGroupingSchema ||
    hasNoteRelationsSchema ||
    hasCoordinatorSchema;
  const tables = await tx`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema='public' AND table_type='BASE TABLE'
    ORDER BY table_name
  `;
  const actualTables = tables.map((row) => String(row.table_name));
  const expectedTables = [
    ...(hasTemplateSchema
      ? TEMPLATES_PUBLIC_TABLES
      : hasNoteRelationsSchema
        ? NOTE_RELATIONS_PUBLIC_TABLES
        : hasGroupingSchema
          ? GROUPING_PUBLIC_TABLES
          : hasMovementSchema
            ? MOVEMENT_PUBLIC_TABLES
            : EXPECTED_PUBLIC_TABLES),
    ...(hasPeopleSchema ? PEOPLE_PUBLIC_TABLES : []),
    ...(hasRelevanceSchema ? ["discover_relevance_decisions"] : []),
    ...(hasInteractionsSchema ? INTERACTIONS_PUBLIC_TABLES : []),
    ...(hasCollectionsSchema ? COLLECTIONS_PUBLIC_TABLES : []),
    ...(hasGeneratedCollectionPersistence
      ? ["review_collection_refresh_proofs"]
      : []),
    ...(hasLedgerOrPortfolioSchema ? LEDGER_PUBLIC_TABLES : []),
    ...(hasPortfolioSchema ? PORTFOLIO_PUBLIC_TABLES : []),
    ...(hasRecurrenceSchema ? RECURRENCE_PUBLIC_TABLES : []),
    ...(hasCoordinatorSchema
      ? ["coordinator_apply_receipts", "coordinator_apply_results"]
      : []),
    ...(hasImportedGallerySchema ? ["content_item_gallery_occurrences"] : []),
    ...(hasFollowUpSchema ? FOLLOW_UP_PUBLIC_TABLES : []),
    ...(hasReviewedImportSchema ? REVIEWED_IMPORT_TABLES : []),
    ...(hasMovementReviewSchema ? MOVEMENT_REVIEW_PUBLIC_TABLES : []),
    ...(hasTaskPlanningSchema ? ["quest_groups"] : []),
    ...(hasHqSchema ? HQ_PUBLIC_TABLES : []),
    ...(hasWeeklyRollover ? ["weekly_rollover_receipts"] : []),
    ...(hasAgentPrompts ? ["agent_prompts"] : []),
    ...(hasNoteRelationResolutions ? ["note_relation_resolutions"] : []),
    ...(workflowPromptCatalog ? ["agent_prompt_history"] : []),
    ...(nativeSources ? ["native_source_provenance"] : []),
    ...(scratchUndo ? ["scratch_conversions"] : []),
    ...(productWorkflows
      ? [
          "product_workflows",
          "product_activity_events",
          "verified_backup_receipts",
        ]
      : []),
    ...(offlineSync ? OFFLINE_SYNC_TABLES : []),
    ...(attachmentUploadSessions ? ["attachment_upload_sessions"] : []),
    ...(offlineOperationReceipts ? ["offline_operation_receipts"] : []),
    ...(crewProfilesAssets ? ["crew_assets", "crew_agent_assets"] : []),
    ...(workspaceAssistant ? ["workspace_assistant_turns"] : []),
    ...(hasHabitSchema ? HABIT_PUBLIC_TABLES : []),
    ...(hasRecurringTaskSchema ? RECURRING_TASK_PUBLIC_TABLES : []),
  ].sort();
  if (canonicalJson(actualTables) !== canonicalJson(expectedTables))
    throw new Error(
      "destination schema inventory is not the exact disposable schema",
    );
  if (hasFollowUpSchema) {
    const [guards] = await tx`
      SELECT
        (SELECT count(*) FROM pg_trigger
         WHERE NOT tgisinternal
           AND tgname = ANY(${FOLLOW_UP_GUARD_TRIGGERS}::text[])) AS trigger_count,
        (SELECT count(*) FROM pg_constraint
         WHERE conname = ANY(${FOLLOW_UP_GUARD_CONSTRAINTS}::text[])) AS constraint_count
    `;
    if (
      Number(guards.trigger_count) !== FOLLOW_UP_GUARD_TRIGGERS.length ||
      Number(guards.constraint_count) !== FOLLOW_UP_GUARD_CONSTRAINTS.length
    )
      throw new Error("destination People follow-up guards are not canonical");
  }
  if (offlineSync) {
    const stateRows = await tx`
      SELECT id, epoch, next_sequence, retention_started_at
      FROM offline_sync_state
      ORDER BY id
    `;
    if (
      stateRows.length !== 1 ||
      stateRows[0].id !== true ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
        String(stateRows[0].epoch),
      ) ||
      Number(stateRows[0].next_sequence) < 1 ||
      Number.isNaN(Date.parse(String(stateRows[0].retention_started_at)))
    )
      throw new Error("destination offline sync state is not canonical");
  }
  if (attachmentUploadSessions || offlineOperationReceipts) {
    const [uploadRows] = attachmentUploadSessions
      ? await tx`SELECT count(*) AS count FROM attachment_upload_sessions`
      : [{ count: 0 }];
    const [receiptRows] = offlineOperationReceipts
      ? await tx`SELECT count(*) AS count FROM offline_operation_receipts`
      : [{ count: 0 }];
    if (Number(uploadRows.count) !== 0 || Number(receiptRows.count) !== 0)
      throw new Error(
        "destination contains noncanonical offline operational rows",
      );
  }
  if (workspaceAssistant) {
    const [assistantState] = await tx`
      SELECT EXISTS (SELECT 1 FROM workspace_assistant_turns) AS present
    `;
    if (assistantState.present)
      throw new Error("destination contains workspace assistant turns");
  }
  if (attachmentUploadWireIdentity) {
    const wireColumns = await tx`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema='public' AND table_name='attachment_upload_sessions'
        AND column_name IN ('original_checksum_sha256','original_byte_size','wire_encoding')
    `;
    if (wireColumns.length !== 3)
      throw new Error(
        "destination attachment upload wire schema is incomplete",
      );
  }
  if (recurrence) return;
  if (hasRecurrenceSchema) {
    const [recurrenceState] = await tx`
      SELECT EXISTS (
        SELECT 1 FROM recurrences
        UNION ALL SELECT 1 FROM recurrence_occurrences
        UNION ALL SELECT 1 FROM recurrence_receipts
        UNION ALL SELECT 1 FROM recurrence_events
      ) AS present
    `;
    if (recurrenceState.present)
      throw new Error(
        "destination contains recurrence state outside the portable bundle",
      );
  }
  if (hasImportedGallerySchema && galleryOccurrences === undefined) {
    const [row] =
      await tx`SELECT EXISTS (SELECT 1 FROM content_item_gallery_occurrences) AS present`;
    if (row.present)
      throw new Error(
        "destination contains gallery occurrence state outside the portable bundle",
      );
  }
  if (hasCollectionsSchema) {
    const [collectionState] = hasGeneratedCollectionPersistence
      ? await tx`
          SELECT EXISTS (
            SELECT 1 FROM review_collections
            UNION ALL SELECT 1 FROM review_collection_members
            UNION ALL SELECT 1 FROM review_collection_action_receipts
            UNION ALL SELECT 1 FROM review_collection_refresh_proofs
          ) AS present
        `
      : await tx`
          SELECT EXISTS (
            SELECT 1 FROM review_collections
            UNION ALL SELECT 1 FROM review_collection_members
            UNION ALL SELECT 1 FROM review_collection_action_receipts
          ) AS present
        `;
    if (collectionState?.present !== false)
      throw new Error(
        "destination contains durable review collection state outside the portable restore contract",
      );
  }
  if (hasLedgerSchema) {
    const [ledgerState] = await tx`
      SELECT EXISTS (
        SELECT 1 FROM import_batches
        UNION ALL SELECT 1 FROM import_ledger_entries
        UNION ALL SELECT 1 FROM import_blob_leases
        UNION ALL SELECT 1 FROM import_operation_receipts
      ) AS present
    `;
    if (ledgerState?.present !== false)
      throw new Error(
        "destination contains durable M26 synthetic import state outside the portable restore contract",
      );
  }
  if (hasReviewedImportSchema) {
    const [importState] = await tx`
      SELECT EXISTS (
        SELECT 1 FROM import_apply_receipt_proofs
        UNION ALL SELECT 1 FROM import_rollback_authorizations
        UNION ALL SELECT 1 FROM import_rollback_receipt_proofs
        UNION ALL SELECT 1 FROM import_scope_reviews
        UNION ALL SELECT 1 FROM import_scope_revocations
        UNION ALL SELECT 1 FROM import_scope_acceptances
      ) AS present
    `;
    if (importState?.present !== false)
      throw new Error(
        "destination contains reviewed vault state outside the portable restore contract",
      );
  }
  if (hasMovementReviewSchema) {
    const [reviewState] = await tx`
      SELECT EXISTS (
        SELECT 1 FROM movement_review_sources
        UNION ALL SELECT 1 FROM movement_review_items
        UNION ALL SELECT 1 FROM movement_review_action_receipts
        UNION ALL SELECT 1 FROM movement_review_conversions
        UNION ALL SELECT 1 FROM movement_review_assistant_turns
        UNION ALL SELECT 1 FROM movement_review_tombstones
      ) AS present
    `;
    if (reviewState?.present !== false)
      throw new Error(
        "destination contains Movement Review state outside the portable restore contract",
      );
  }
  if (hasPortfolioSchema) {
    const [portfolioState] = await tx`
      SELECT
        EXISTS (SELECT 1 FROM portfolio_batch_receipts) AS receipts,
        EXISTS (SELECT 1 FROM quest_events) AS events,
        EXISTS (
          SELECT 1 FROM projects
          WHERE priority <> 0
             OR target_start_date IS NOT NULL
             OR target_end_date IS NOT NULL
        ) AS project_values,
        EXISTS (
          SELECT 1 FROM quests
          WHERE priority <> 0
             OR target_start_date IS NOT NULL
             OR target_end_date IS NOT NULL
        ) AS quest_values
    `;
    if (
      portfolioState?.receipts ||
      portfolioState?.events ||
      portfolioState?.project_values ||
      portfolioState?.quest_values
    )
      throw new Error(
        "destination contains portfolio state outside the empty 0027 portability contract",
      );
  }
  if (hasMovementSchema) {
    const [assistantState] = hasCoordinatorSchema
      ? await tx`
          SELECT
            (SELECT count(*) FROM assistant_requests) AS assistant_requests,
            (SELECT count(*) FROM agent_runs
              WHERE run_kind IN ('assistant_guide', 'assistant_guide_live',
                'assistant_briefing', 'assistant_coordinator')) AS assistant_runs,
            (SELECT count(*) FROM coordinator_apply_receipts) AS apply_receipts,
            (SELECT count(*) FROM coordinator_apply_results) AS apply_results
        `
      : await tx`
          SELECT
            (SELECT count(*) FROM assistant_requests) AS assistant_requests,
            (SELECT count(*) FROM agent_runs
              WHERE run_kind IN ('assistant_guide', 'assistant_guide_live',
                'assistant_briefing', 'assistant_coordinator')) AS assistant_runs
        `;
    if (
      Number(assistantState.assistant_requests) !== 0 ||
      Number(assistantState.assistant_runs) !== 0 ||
      (hasCoordinatorSchema &&
        (Number(assistantState.apply_receipts) !== 0 ||
          Number(assistantState.apply_results) !== 0))
    )
      throw new Error(
        "destination contains durable Movement state outside the portable restore contract",
      );
  }
  if (hasInteractionsSchema) {
    const [interactionState] = await tx`
      SELECT EXISTS (
        SELECT 1 FROM person_interactions
        UNION ALL SELECT 1 FROM person_interaction_versions
        UNION ALL SELECT 1 FROM person_interaction_sources
        UNION ALL SELECT 1 FROM person_relationships
        UNION ALL SELECT 1 FROM person_relationship_removals
      ) AS present
    `;
    if (interactionState?.present !== false)
      throw new Error(
        "destination contains durable M25 interaction state outside the portable restore contract",
      );
  }
  if (hasPeopleSchema) {
    const [peopleState] = await tx`
      SELECT EXISTS (
        SELECT 1 FROM people
        UNION ALL SELECT 1 FROM person_aliases
        UNION ALL SELECT 1 FROM person_field_sources
        UNION ALL SELECT 1 FROM person_identity_decisions
        UNION ALL SELECT 1 FROM person_merge_candidates
        UNION ALL SELECT 1 FROM person_versions
      ) AS present
    `;
    if (peopleState?.present !== false)
      throw new Error(
        "destination contains durable People state outside the portable restore contract",
      );
  }
  if (hasRelevanceSchema) {
    const [relevanceState] = await tx`
      SELECT EXISTS (SELECT 1 FROM discover_relevance_decisions) AS present
    `;
    if (relevanceState?.present !== false)
      throw new Error(
        "destination contains Discover decisions outside the portable restore contract",
      );
  }
  if (hasTemplateSchema) {
    const [templateState] = await tx`
      SELECT
        EXISTS (
          SELECT 1 FROM project_templates
          UNION ALL SELECT 1 FROM quest_templates
          UNION ALL SELECT 1 FROM template_apply_receipts
        ) AS present,
        EXISTS (
          SELECT 1 FROM projects
          WHERE source_template_id IS NOT NULL
             OR source_template_kind IS NOT NULL
             OR source_template_version IS NOT NULL
        ) AS project_provenance,
        EXISTS (
          SELECT 1 FROM quests
          WHERE source_template_id IS NOT NULL
             OR source_template_kind IS NOT NULL
             OR source_template_version IS NOT NULL
        ) AS quest_provenance
    `;
    if (templateState?.present !== false)
      throw new Error(
        "destination contains workspace template state outside the portable restore contract",
      );
    if (
      templateState?.project_provenance !== false ||
      templateState?.quest_provenance !== false
    )
      throw new Error(
        "destination contains workspace template provenance outside the portable restore contract",
      );
  }
  const agents = await tx`
    SELECT id,owner_key,template_id,name,role,purpose,instructions,specialties,version
    FROM agents ORDER BY template_id
  `;
  const actualAgents = agents.map((row) => ({
    ownerKey: String(row.owner_key),
    id: String(row.id),
    templateId: String(row.template_id),
    name: String(row.name),
    role: String(row.role),
    purpose: String(row.purpose),
    instructions: String(row.instructions),
    specialties: row.specialties ?? [],
    version: Number(row.version),
  }));
  const expectedAgents = [
    ...SEEDED_AGENTS.map((agent) => ({ ownerKey: "local", ...agent })),
    ...(hasMovementSchema ? [MOVEMENT_AGENT] : []),
    ...(generalistRunIdentity ? [GENERALIST_AGENT] : []),
  ].sort((a, b) => a.templateId.localeCompare(b.templateId));
  if (canonicalJson(actualAgents) !== canonicalJson(expectedAgents))
    throw new Error(
      "destination seeded companion identity set is not canonical",
    );
  const grants = await tx`
    SELECT agent_id,capability_id,enabled
    FROM agent_grants ORDER BY agent_id,capability_id
  `;
  const expectedGrants = [
    ...(hasMovementSchema ? [MOVEMENT_AGENT] : []),
    ...(generalistRunIdentity ? [GENERALIST_AGENT] : []),
  ].flatMap(({ id }) =>
    ["read_library", "write_draft"].map((capabilityId) => ({
      agentId: id,
      capabilityId,
      enabled: true,
    })),
  );
  if (
    canonicalJson(
      grants.map((row) => ({
        agentId: String(row.agent_id),
        capabilityId: String(row.capability_id),
        enabled: Boolean(row.enabled),
      })),
    ) !== canonicalJson(expectedGrants)
  )
    throw new Error("destination contains noncanonical grants");
  const [operational] = await tx`
    SELECT
      (SELECT count(*) FROM content_asset_blobs) AS content_asset_blobs,
      (SELECT count(*) FROM content_item_attachments) AS content_item_attachments,
      (SELECT count(*) FROM run_approvals) AS run_approvals,
      (SELECT count(*) FROM worker_heartbeat) AS worker_heartbeat,
      (SELECT count(*) FROM library_suggestions) AS library_suggestions,
      (SELECT count(*) FROM library_item_previews) AS library_item_previews,
      (SELECT count(*) FROM library_discover_decisions) AS library_discover_decisions,
      (SELECT count(*) FROM workstation_runners) AS workstation_runners,
      (SELECT count(*) FROM workstation_requests) AS workstation_requests,
      (SELECT count(*) FROM workstation_events) AS workstation_events,
      (SELECT count(*) FROM weekly_weeks) AS weekly_weeks,
      (SELECT count(*) FROM weekly_quest_memberships) AS weekly_quest_memberships
  `;
  if (
    EMPTY_OPERATIONAL_TABLES.some((table) => Number(operational[table]) !== 0)
  )
    throw new Error("destination contains noncanonical operational rows");
  if (hasTaskPlanningSchema) {
    const [groups] = await tx`SELECT count(*) AS count FROM quest_groups`;
    if (Number(groups.count) !== 0)
      throw new Error("destination contains quest collections");
  }
  return {
    hasMovementSchema,
    hasGroupingSchema,
    hasNoteRelationsSchema,
    hasPortfolioSchema,
    hasFollowUpSchema,
    hasHabitSchema,
    hasRecurringTaskSchema,
    hasTaskPlanningSchema,
  };
}

async function destinationCounts(
  tx,
  { includeNoteRelations = false, includeHabits = false, includeRecurringTasks = false } = {},
) {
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
      (SELECT count(*) FROM run_artifacts) AS run_artifacts,
      (SELECT count(*) FROM content_asset_blobs) AS content_asset_blobs,
      (SELECT count(*) FROM content_item_attachments) AS content_item_attachments
  `;
  if (includeNoteRelations) {
    const [relations] = await tx`
      SELECT count(*) AS note_relations FROM note_relations
    `;
    row.note_relations = relations.note_relations;
  }
  if (includeHabits) {
    const [habits] = await tx`
      SELECT
        (SELECT count(*) FROM habits) +
        (SELECT count(*) FROM habit_check_ins) AS habits
    `;
    row.habits = habits.habits;
  }
  if (includeRecurringTasks) {
    const [recurring] = await tx`
      SELECT (SELECT count(*) FROM recurring_tasks) +
        (SELECT count(*) FROM recurring_task_occurrences) AS recurring_tasks`;
    row.recurring_tasks = recurring.recurring_tasks;
  }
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

async function existingRows(
  tx,
  {
    includeGrouping = false,
    includeNoteRelations = false,
    includeHabits = false,
    includeRecurringTasks = false,
  } = {},
) {
  const rows = [];
  if (includeRecurringTasks) {
    rows.push(
      ...mapDbRows(
        "quest_group",
        await tx`SELECT id,request_id,project_id,title,notes,legacy_root_task_id,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,version FROM quest_groups WHERE owner_key='local'`,
      ),
    );
    rows.push(
      ...mapDbRows(
        "recurring_task",
        await tx`SELECT id,request_id,title,project_id,quest_group_id,legacy_recurrence_id,legacy_template_id,legacy_template_version,timezone,start_date,end_date,frequency,schedule_interval,weekdays,month_day,due_offset_days,state,archived_from_state,to_char(archived_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS archived_at,last_satisfied_on,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,version FROM recurring_tasks WHERE owner_key='local'`,
      ),
    );
    rows.push(
      ...mapDbRows(
        "recurring_task_occurrence",
        await tx`SELECT id,recurring_task_id,occurrence_key,scheduled_on,due_on,state,to_char(completed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,version FROM recurring_task_occurrences WHERE owner_key='local'`,
      ),
    );
  }
  if (includeHabits) {
    rows.push(
      ...mapDbRows(
        "habit",
        await tx`SELECT id,request_id,title,weekdays,state,to_char(archived_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS archived_at,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,version FROM habits WHERE owner_key='local'`,
      ),
    );
    rows.push(
      ...mapDbRows(
        "habit_check_in",
        await tx`SELECT id,habit_id,check_in_date,completed,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,version FROM habit_check_ins WHERE owner_key='local'`,
      ),
    );
  }
  rows.push(
    ...mapDbRows(
      "content_item",
      await tx`SELECT id,request_id,kind,title,body,original_url,original_body,tags,status,to_char(captured_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS captured_at,to_char(archived_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS archived_at,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,version FROM content_items WHERE owner_key='local'`,
    ),
  );
  rows.push(
    ...mapDbRows(
      "project",
      await tx`SELECT id,request_id,name,description,state,archived_from_state,last_decision,next_action,to_jsonb(projects)->>'resume_quest_id' AS resume_quest_id,to_char(checkpoint_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS checkpoint_at,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,version FROM projects WHERE owner_key='local'`,
    ),
  );
  rows.push(
    ...mapDbRows(
      "milestone",
      await tx`SELECT id,request_id,project_id,title,position,to_char(completed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at,version FROM project_milestones WHERE owner_key='local'`,
    ),
  );
  rows.push(
    ...mapDbRows(
      "quest",
      includeGrouping
        ? await tx`SELECT id,request_id,project_id,title,notes,estimate_minutes,status,blocked_reason,source_item_id,parent_quest_id,milestone_id,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,version FROM quests WHERE owner_key='local'`
        : await tx`SELECT id,request_id,project_id,title,notes,estimate_minutes,status,blocked_reason,source_item_id,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,version FROM quests WHERE owner_key='local'`,
      { includeGrouping },
    ),
  );
  rows.push(
    ...mapDbRows(
      "quest_prerequisite",
      await tx`SELECT id,request_id,project_id,quest_id,prerequisite_quest_id,version,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,to_char(removed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS removed_at,remove_request_id FROM quest_prerequisites WHERE owner_key='local'`,
    ),
  );
  rows.push(
    ...mapDbRows(
      "source_link",
      (
        await tx`SELECT project_id,item_id,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,'project' AS target_type FROM project_library_items`
      ).concat(
        await tx`SELECT quest_id,item_id,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,'quest' AS target_type FROM quest_library_items`,
      ),
    ),
  );
  rows.push(
    ...mapDbRows(
      "project_event",
      await tx`SELECT id,project_id,event_type,payload,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at FROM project_events WHERE owner_key='local'`,
    ),
  );
  const attemptRows = mapDbRows(
    "attempt",
    await tx`SELECT id,request_id,previous_run_id,run_kind,quest_id,content_item_id,agent_id,scenario,status,review_state,adapter_id,model,harness_version,scope,version,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,to_char(started_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS started_at,to_char(finished_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS finished_at FROM agent_runs WHERE owner_key='local'`,
  );
  const runEventRows = mapDbRows(
    "run_event",
    await tx`SELECT id,run_id,sequence,type,payload,request_id,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at FROM run_events`,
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
  const artifacts = mapDbRows(
    "artifact",
    await tx`SELECT id,run_id,body,checksum,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at FROM run_artifacts`,
  );
  const attemptsById = new Map(attemptRows.map((row) => [row.id, row]));
  for (const artifact of artifacts) {
    const attempt = attemptsById.get(artifact.record.runId);
    if (!attempt)
      throw new Error(
        `artifact attempt reference is broken: ${artifact.record.runId}`,
      );
    artifact.record.provenance = provenance(
      artifact.record.body,
      attempt.record.scope,
    );
  }
  rows.push(...artifacts);
  if (includeNoteRelations)
    rows.push(
      ...mapDbRows(
        "note_relation",
        await tx`SELECT id,request_id,caller_id,import_id,source_item_id,source_version,source_checksum,occurrence_locator,raw_target,raw_fragment,raw_label,relation_type,target_item_id,target_status,anchor_status,target_candidate_ids,relation_status,to_char(retired_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS retired_at,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at,version FROM note_relations WHERE owner_key='local' ORDER BY source_item_id,occurrence_locator,id`,
      ),
    );
  return rows;
}

function comparableRecord(row) {
  return normalizeDatabaseValue(row.record);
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
  if (typeof value === "string" && key === "sourceChecksum")
    return value.toLowerCase();
  if (
    typeof value === "string" &&
    /^(?:checkpointAt|createdAt|updatedAt|capturedAt|archivedAt|completedAt|startedAt|finishedAt|retiredAt|at)$/i.test(
      key,
    ) &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value)
  ) {
    const [whole, fraction = ""] = value.slice(0, -1).split(".");
    return `${whole}.${fraction.padEnd(6, "0").slice(0, 6)}Z`;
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

function legacyRowsFromGroupingProjection(rows) {
  return rows.map((row) => {
    if (row.type !== "quest") return row;
    const record = Object.fromEntries(
      Object.entries(row.record).filter(
        ([key]) => key !== "parentQuestId" && key !== "milestoneId",
      ),
    );
    return { ...row, record };
  });
}

function firstRowMismatch(expected, actual) {
  const actualByKey = new Map(actual.map((row) => [rowKey(row), row]));
  for (const row of expected) {
    const counterpart = actualByKey.get(rowKey(row));
    if (!counterpart) return `${rowKey(row)} missing`;
    const expectedRecord = comparableRecord(row);
    const actualRecord = comparableRecord(counterpart);
    const keys = new Set([
      ...Object.keys(expectedRecord ?? {}),
      ...Object.keys(actualRecord ?? {}),
    ]);
    const differing = [...keys].filter(
      (key) =>
        canonicalJson(expectedRecord?.[key]) !==
        canonicalJson(actualRecord?.[key]),
    );
    if (differing.length) return `${rowKey(row)} fields=${differing.join(",")}`;
  }
  return actual.length !== expected.length ? "row count mismatch" : "unknown";
}

async function insertRow(tx, row, { hasGroupingSchema = false } = {}) {
  const r = row.record;
  switch (row.type) {
    case "recurring_task":
      return tx`INSERT INTO recurring_tasks(id,owner_key,request_id,title,project_id,quest_group_id,legacy_recurrence_id,legacy_template_id,legacy_template_version,timezone,start_date,end_date,frequency,schedule_interval,weekdays,month_day,due_offset_days,state,archived_from_state,archived_at,last_satisfied_on,version,created_at,updated_at)
        VALUES(${r.id},'local',${r.requestId},${r.title},${r.projectId},${r.questGroupId},${r.legacyRecurrenceId},${r.legacyTemplateId},${r.legacyTemplateVersion},${r.timezone},${r.startDate}::date,${r.endDate}::date,${r.frequency},${r.scheduleInterval},${r.weekdays},${r.monthDay},${r.dueOffsetDays},${r.state},${r.archivedFromState},${r.archivedAt}::text::timestamptz,${r.lastSatisfiedOn}::date,${r.version},${r.createdAt}::text::timestamptz,${r.updatedAt}::text::timestamptz)`;
    case "recurring_task_occurrence":
      return tx`INSERT INTO recurring_task_occurrences(id,owner_key,recurring_task_id,occurrence_key,scheduled_on,due_on,state,completed_at,version,created_at,updated_at)
        VALUES(${r.id},'local',${r.recurringTaskId},${r.occurrenceKey},${r.scheduledOn}::date,${r.dueOn}::date,${r.state},${r.completedAt}::text::timestamptz,${r.version},${r.createdAt}::text::timestamptz,${r.updatedAt}::text::timestamptz)`;
    case "habit":
      return tx`INSERT INTO habits(id,owner_key,request_id,title,weekdays,state,archived_at,created_at,updated_at,version)
        VALUES(${r.id},'local',${r.requestId},${r.title},${r.weekdays},${r.state},${r.archivedAt}::text::timestamptz,${r.createdAt}::text::timestamptz,${r.updatedAt}::text::timestamptz,${r.version})`;
    case "habit_check_in":
      return tx`INSERT INTO habit_check_ins(id,owner_key,habit_id,check_in_date,completed,created_at,updated_at,version)
        VALUES(${r.id},'local',${r.habitId},${r.checkInDate}::date,${r.completed},${r.createdAt}::text::timestamptz,${r.updatedAt}::text::timestamptz,${r.version})`;
    case "content_item":
      return tx`INSERT INTO content_items(id,owner_key,request_id,kind,title,body,original_url,original_body,tags,status,captured_at,archived_at,created_at,updated_at,version)
        VALUES(${r.id},'local',${r.requestId},${r.kind},${r.title},${r.body},${r.originalUrl},${r.originalBody},${r.tags},${r.status},${r.capturedAt}::text::timestamptz,${r.archivedAt}::text::timestamptz,${r.createdAt}::text::timestamptz,${r.updatedAt}::text::timestamptz,${r.version})`;
    case "project":
      return tx`INSERT INTO projects(id,owner_key,request_id,name,description,state,archived_from_state,last_decision,next_action,checkpoint_at,created_at,updated_at,version)
        VALUES(${r.id},'local',${r.requestId},${r.name},${r.description},${r.state},${r.archivedFromState},${r.lastDecision},${r.nextAction},${r.checkpointAt}::text::timestamptz,${r.createdAt}::text::timestamptz,${r.updatedAt}::text::timestamptz,${r.version})`;
    case "quest_group":
      return tx`INSERT INTO quest_groups(id,owner_key,request_id,project_id,title,notes,legacy_root_task_id,created_at,updated_at,version)
        VALUES(${r.id},'local',${r.requestId},${r.projectId},${r.title},${r.notes},${r.legacyRootTaskId},${r.createdAt}::text::timestamptz,${r.updatedAt}::text::timestamptz,${r.version})`;
    case "milestone":
      return tx`INSERT INTO project_milestones(id,owner_key,request_id,project_id,title,position,completed_at,version)
        VALUES(${r.id},'local',${r.requestId},${r.projectId},${r.title},${r.position},${r.completedAt}::text::timestamptz,${r.version})`;
    case "quest":
      if (hasGroupingSchema)
        return tx`INSERT INTO quests(id,owner_key,request_id,project_id,title,notes,estimate_minutes,status,blocked_reason,created_at,updated_at,version,source_item_id,parent_quest_id,milestone_id)
          VALUES(${r.id},'local',${r.requestId},${r.projectId},${r.title},${r.notes},${r.estimateMinutes},${r.status},${r.blockedReason},${r.createdAt}::text::timestamptz,${r.updatedAt}::text::timestamptz,${r.version},${r.sourceItemId},${r.parentQuestId ?? null},${r.milestoneId ?? null})`;
      return tx`INSERT INTO quests(id,owner_key,request_id,project_id,title,notes,estimate_minutes,status,blocked_reason,created_at,updated_at,version,source_item_id)
        VALUES(${r.id},'local',${r.requestId},${r.projectId},${r.title},${r.notes},${r.estimateMinutes},${r.status},${r.blockedReason},${r.createdAt}::text::timestamptz,${r.updatedAt}::text::timestamptz,${r.version},${r.sourceItemId})`;
    case "quest_prerequisite":
      return tx`INSERT INTO quest_prerequisites(id,owner_key,request_id,project_id,quest_id,prerequisite_quest_id,version,created_at,removed_at,remove_request_id)
        VALUES(${r.id},'local',${r.requestId},${r.projectId},${r.questId},${r.prerequisiteQuestId},${r.version},${r.createdAt}::text::timestamptz,${r.removedAt}::text::timestamptz,${r.removeRequestId})`;
    case "source_link":
      if (r.targetType === "project")
        return tx`INSERT INTO project_library_items(project_id,item_id,created_at) VALUES(${r.targetId},${r.itemId},${r.createdAt}::text::timestamptz)`;
      return tx`INSERT INTO quest_library_items(quest_id,item_id,created_at) VALUES(${r.targetId},${r.itemId},${r.createdAt}::text::timestamptz)`;
    case "project_event":
      return tx`INSERT INTO project_events(id,owner_key,project_id,event_type,payload,created_at)
        VALUES(${r.id},'local',${r.projectId},${r.eventType},${JSON.stringify(r.payload)}::text::jsonb,${r.createdAt}::text::timestamptz)`;
    case "attempt":
      return tx`INSERT INTO agent_runs(id,owner_key,quest_id,run_kind,content_item_id,agent_id,request_id,previous_run_id,scenario,adapter_id,model,harness_version,started_at,finished_at,status,review_state,scope,version,created_at,updated_at)
        VALUES(${r.id},'local',${r.questId},${r.runKind},${r.contentItemId},${r.agentId},${r.requestId},${r.previousRunId},${r.scenario},${r.adapterId},${r.model},${r.harnessVersion},${r.startedAt}::text::timestamptz,${r.finishedAt}::text::timestamptz,${r.status},${r.reviewState},${JSON.stringify(r.scope)}::text::jsonb,${r.version},${r.createdAt}::text::timestamptz,${r.updatedAt}::text::timestamptz)`;
    case "run_event":
      return tx`INSERT INTO run_events(id,run_id,sequence,type,payload,request_id,created_at)
        VALUES(${r.id},${r.runId},${r.sequence},${r.type},${JSON.stringify(r.payload)}::text::jsonb,${r.requestId},${r.createdAt}::text::timestamptz)`;
    case "artifact":
      return tx`INSERT INTO run_artifacts(id,run_id,body,checksum,created_at)
        VALUES(${r.id},${r.runId},${r.body},${r.bodySha256},${r.createdAt}::text::timestamptz)`;
    case "note_relation":
      return tx`INSERT INTO note_relations(id,owner_key,request_id,caller_id,import_id,source_item_id,source_version,source_checksum,occurrence_locator,raw_target,raw_fragment,raw_label,relation_type,target_item_id,target_status,anchor_status,target_candidate_ids,relation_status,retired_at,created_at,updated_at,version)
        VALUES(${r.id},'local',${r.requestId},${r.callerId},${r.importId},${r.sourceItemId},${r.sourceVersion},${r.sourceChecksum.toLowerCase()},${r.occurrenceLocator},${r.rawTarget},${r.rawFragment},${r.rawLabel},${r.relationType},${r.targetItemId},${r.targetStatus},${r.anchorStatus},${r.targetCandidateIds},${r.relationStatus},${r.retiredAt}::text::timestamptz,${r.createdAt}::text::timestamptz,${r.updatedAt}::text::timestamptz,${r.version})`;
    case "attachment": {
      if (r.sourceKey === undefined)
        throw new Error("legacy attachments require the M24 media contract");
      const contentRef = r.sourceRefs.find(
        (ref) => ref.type === "content_item",
      );
      if (!contentRef)
        throw new Error("media attachment content source is missing");
      return tx`INSERT INTO content_item_attachments(id,owner_key,content_item_id,source_key,original_reference,source_media_type,detected_media_type,checksum_sha256,byte_size,position,caption,version)
        VALUES(${r.id},'local',${contentRef.id},${r.sourceKey},${r.originalReference},${r.sourceMediaType},${r.detectedMediaType},${r.checksumSha256},${r.byteSize},${r.position},${r.caption},${r.version ?? 1})`;
    }
    default:
      throw new Error(`unsupported restore record type: ${row.type}`);
  }
}

async function insertMediaBlob(tx, media) {
  return tx`INSERT INTO content_asset_blobs(owner_key,checksum_sha256,byte_size,state,staging_name,published_at)
    VALUES('local',${media.checksumSha256},${media.byteSize},'published',NULL,now())`;
}

async function existingMediaRows(tx) {
  const rows = await tx`
    SELECT id,content_item_id,source_key,original_reference,source_media_type,
      detected_media_type,checksum_sha256,byte_size,position,caption,version
    FROM content_item_attachments
    WHERE owner_key='local'
    ORDER BY content_item_id,position,source_key,id
  `;
  return mapDbRows("attachment", rows);
}

async function existingMediaBlobs(tx) {
  const rows = await tx`
    SELECT checksum_sha256,byte_size,state,staging_name
    FROM content_asset_blobs
    WHERE owner_key='local'
    ORDER BY checksum_sha256
  `;
  return rows.map((row) => ({
    checksumSha256: String(row.checksum_sha256),
    byteSize: number(row.byte_size),
    state: String(row.state),
    stagingName: row.staging_name == null ? null : String(row.staging_name),
  }));
}

function mediaRecordComparable(record) {
  const contentItemId =
    record.contentItemId ??
    record.sourceRefs?.find((ref) => ref.type === "content_item")?.id ??
    null;
  return {
    id: record.id,
    contentItemId,
    sourceKey: record.sourceKey,
    originalReference: record.originalReference,
    sourceMediaType: record.sourceMediaType,
    detectedMediaType: record.detectedMediaType,
    checksumSha256: record.checksumSha256,
    byteSize: record.byteSize,
    position: record.position,
    caption: record.caption,
    version: record.version ?? 1,
  };
}

function equalMediaRows(expected, actual) {
  if (expected.length !== actual.length) return false;
  return expected.every((row, index) => {
    const actualRow = actual[index];
    return (
      actualRow?.type === "attachment" &&
      canonicalJson(mediaRecordComparable(row.record)) ===
        canonicalJson(mediaRecordComparable(actualRow.record))
    );
  });
}

function equalMediaBlobs(expected, actual) {
  const checksums = new Map();
  for (const row of expected) {
    const checksumSha256 = row.record.checksumSha256;
    if (!checksums.has(checksumSha256))
      checksums.set(checksumSha256, {
        checksumSha256,
        byteSize: row.record.byteSize,
        state: "published",
        stagingName: null,
      });
  }
  const expectedBlobs = [...checksums.values()].sort((a, b) =>
    a.checksumSha256.localeCompare(b.checksumSha256),
  );
  return canonicalJson(expectedBlobs) === canonicalJson(actual);
}

export async function restoreToDisposable({
  sandbox,
  bundleDirectory,
  disposable = false,
  assetRoot,
  mediaProfile,
}) {
  if (!disposable) throw new Error("restore requires disposable:true");
  const { requireRestoreSandboxCapability } =
    await import("./m20-disposable-destination.mjs");
  const state = requireRestoreSandboxCapability(sandbox);
  const plan = await buildRestorePlan(bundleDirectory);
  let galleryOccurrences;
  if (mediaProfile !== undefined) {
    const { validateMediaPortableProjection } =
      await import("./m24-media-portable-profile.mjs");
    const validatedProfile = validateMediaPortableProjection(mediaProfile);
    galleryOccurrences = validatedProfile.manifest.galleryOccurrences;
    if (galleryOccurrences !== undefined) {
      const expectedNote = validatedProfile.rows.find(
        (row) => row.type === "content_item",
      );
      if (
        plan.orderedRows.length !== 1 ||
        canonicalJson(plan.orderedRows[0]) !== canonicalJson(expectedNote)
      )
        throw new Error(
          "imported gallery source note does not match restore bundle",
        );
    }
    const profileRows = validatedProfile.rows.filter(
      (row) => row.type === "attachment",
    );
    const profileById = new Map(profileRows.map((row) => [row.id, row]));
    if (
      profileRows.length !== plan.mediaAttachments.length ||
      plan.mediaAttachments.some((bundleRow) => {
        const profileRow = profileById.get(bundleRow.id);
        if (!profileRow) return true;
        const profileRecord = { ...profileRow.record };
        delete profileRecord.version;
        return (
          bundleRow.id !== profileRow.id ||
          canonicalJson(bundleRow.record) !== canonicalJson(profileRecord)
        );
      })
    )
      throw new Error("named media profile does not match restore bundle");
    plan.mediaAttachments = plan.mediaAttachments.map((row) => ({
      ...row,
      record: profileById.get(row.id).record,
      recordSha256: profileById.get(row.id).recordSha256,
    }));
  }
  if (plan.unsupportedMediaAttachments.length) {
    const first = plan.unsupportedMediaAttachments[0];
    throw new Error(
      `unsupported M24 media source references require an M24 persistence extension: ${first.id}`,
    );
  }
  const capabilities = await state.begin((tx) =>
    assertDisposableDestination(tx, state, galleryOccurrences),
  );
  if (plan.grouping && !capabilities.hasGroupingSchema)
    throw new Error(
      "grouped quest bundle requires the 0019_quest_grouping migration",
    );
  if (plan.questGroups && !capabilities.hasTaskPlanningSchema)
    throw new Error("quest group bundle requires the 0046_quest_groups migration");
  if (plan.noteRelations && !capabilities.hasNoteRelationsSchema)
    throw new Error(
      "note relation bundle requires the 0020_note_relations migration",
    );
  if (plan.habits && !capabilities.hasHabitSchema)
    throw new Error("habit bundle requires the 0079_habits migration");
  if (plan.recurringTasks && !capabilities.hasRecurringTaskSchema)
    throw new Error("recurring task bundle requires the 0080_recurring_tasks migration");
  return state.begin(async (tx) => {
    await tx`
      SELECT pg_advisory_xact_lock(
        hashtextextended(${`momentum:m20:restore:${state.name}`}, 0)
      )
    `;
    await tx`SET LOCAL momentum.offline_sync_restore = '1'`;
    const destination = await assertDisposableDestination(
      tx,
      state,
      galleryOccurrences,
    );
    if (plan.grouping && !destination.hasGroupingSchema)
      throw new Error(
        "grouped quest bundle requires the 0019_quest_grouping migration",
      );
    if (plan.questGroups && !destination.hasTaskPlanningSchema)
      throw new Error("quest group bundle requires the 0046_quest_groups migration");
    if (plan.noteRelations && !destination.hasNoteRelationsSchema)
      throw new Error(
        "note relation bundle requires the 0020_note_relations migration",
      );
    if (plan.habits && !destination.hasHabitSchema)
      throw new Error("habit bundle requires the 0079_habits migration");
    if (plan.recurringTasks && !destination.hasRecurringTaskSchema)
      throw new Error("recurring task bundle requires the 0080_recurring_tasks migration");
    const savedQuests = plan.rows.filter(
      ({ type, record }) => type === "project" && record.resumeQuestId,
    );
    if (savedQuests.length) {
      const [schema] = await tx`
        SELECT 1 FROM schema_migrations WHERE id='0044_project_resume_intent'
      `;
      if (!schema)
        throw new Error(
          "Saved quest restore requires migration 0044_project_resume_intent",
        );
    }
    await companionIdentity(tx, plan.rows);
    const counts = await destinationCounts(tx, {
      includeNoteRelations: destination.hasNoteRelationsSchema,
      includeHabits: destination.hasHabitSchema,
      includeRecurringTasks: destination.hasRecurringTaskSchema,
    });
    const projectedActual = await existingRows(tx, {
      includeGrouping: destination.hasGroupingSchema,
      includeNoteRelations: destination.hasNoteRelationsSchema,
      includeHabits: destination.hasHabitSchema,
      includeRecurringTasks: destination.hasRecurringTaskSchema,
    });
    const groupedEdges = projectedActual.filter(
      (row) =>
        row.type === "quest" &&
        ((row.record.parentQuestId !== undefined &&
          row.record.parentQuestId !== null) ||
          (row.record.milestoneId !== undefined &&
            row.record.milestoneId !== null)),
    );
    if (!plan.grouping && groupedEdges.length)
      throw new Error(
        "legacy bundle cannot replay against destination with grouped quest edges",
      );
    const actual = plan.grouping
      ? projectedActual
      : destination.hasGroupingSchema
        ? legacyRowsFromGroupingProjection(projectedActual)
        : projectedActual;
    const actualMedia = await existingMediaRows(tx);
    const actualBlobs = await existingMediaBlobs(tx);
    const actualOccurrences =
      galleryOccurrences === undefined
        ? []
        : await readGalleryOccurrenceRows(tx);
    if (hasRows(counts) || actualOccurrences.length) {
      const rowsEqual = equalRows(plan.orderedRows, actual);
      const mediaEqual = equalMediaRows(plan.mediaAttachments, actualMedia);
      const blobsEqual = equalMediaBlobs(plan.mediaAttachments, actualBlobs);
      const occurrencesEqual =
        canonicalJson(actualOccurrences) ===
        canonicalJson(galleryOccurrences ?? []);
      if (rowsEqual && mediaEqual && blobsEqual && occurrencesEqual) {
        // Replay verification/repair remains allowed, but only after the
        // locked destination has been proven equal. Divergent state fails
        // before any filesystem publication.
        const provisionedMedia = await provisionMedia(plan, assetRoot);
        await resetOfflineSyncState(tx);
        return {
          mode: "replay",
          counts: plan.counts,
          pendingAttachments: plan.pendingAttachments,
          restoredMedia: plan.mediaAttachments.length,
          ...(galleryOccurrences === undefined
            ? {}
            : { restoredGalleryOccurrences: galleryOccurrences.length }),
          restoredRelations: plan.noteRelations
            ? grouped(plan.rows, "note_relation").length
            : 0,
          mediaChecksums: provisionedMedia.map((entry) => entry.checksumSha256),
        };
      }
      throw new Error(
        `destination is nonempty or conflicts with the bundle (${rowsEqual ? (occurrencesEqual ? "media attachment or blob mismatch" : "gallery occurrence mismatch") : firstRowMismatch(plan.orderedRows, actual)})`,
      );
    }
    // Keep the advisory destination fence while publishing bytes. A second
    // restore may pass the initial empty preflight, but it cannot provision
    // until this transaction has revalidated the still-empty destination.
    const provisionedMedia = await provisionMedia(plan, assetRoot);
    for (const row of plan.orderedRows)
      await insertRow(tx, row, {
        hasGroupingSchema: destination.hasGroupingSchema,
      });
    for (const { id, record } of savedQuests)
      await tx`UPDATE projects SET resume_quest_id=${record.resumeQuestId} WHERE id=${id} AND owner_key='local'`;
    for (const media of provisionedMedia) await insertMediaBlob(tx, media);
    for (const row of plan.mediaAttachments)
      await insertRow(tx, row, {
        hasGroupingSchema: destination.hasGroupingSchema,
      });
    for (const row of galleryOccurrences ?? [])
      await insertGalleryOccurrenceRow(tx, row);
    await resetOfflineSyncState(tx);
    return {
      mode: "restored",
      counts: plan.counts,
      restoredRecords: plan.orderedRows.length,
      pendingAttachments: plan.pendingAttachments,
      restoredMedia: plan.mediaAttachments.length,
      ...(galleryOccurrences === undefined
        ? {}
        : { restoredGalleryOccurrences: galleryOccurrences.length }),
      restoredRelations: plan.noteRelations
        ? grouped(plan.rows, "note_relation").length
        : 0,
      mediaChecksums: provisionedMedia.map((entry) => entry.checksumSha256),
    };
  });
}

/**
 * Restore a recurrence bundle only into the factory-approved disposable
 * database connection. This keeps recurrence writes behind the same explicit
 * restore boundary as the generic M20 owner export.
 */
export async function restoreSelectedRecurrenceToDisposable({
  sandbox,
  bundleDirectory,
}) {
  return restoreRecurrenceBundle({ sandbox, bundleDirectory });
}

async function assertCliSelectedProfile(manifest) {
  const { ACCEPTED_IMPORT_PROFILE_ID } =
    await import("./m20-accepted-import-profile.mjs");
  if (manifest.profileId === ACCEPTED_IMPORT_PROFILE_ID)
    return "momentum_m20_vault_cli";
  if (
    manifest.profileVersion === 2 &&
    (manifest.selection.reviewItemIds || manifest.selection.reviewSourceIds)
  )
    return "momentum_m20_review_cli";
  const { assertCollectionSelection } =
    await import("./m23-collection-recovery.mjs");
  assertCollectionSelection(manifest.selection);
  return "momentum_m20_collection_cli";
}

export async function runSelectedRestoreCli(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (
      !["--restore-disposable", "--bundle", "--asset-root"].includes(key) ||
      values.has(key)
    )
      throw new Error(
        "Provide one disposable bundle and optional private asset root.",
      );
    const value = key === "--restore-disposable" ? true : argv[++index];
    if (!value || (typeof value === "string" && value.startsWith("--")))
      throw new Error("Missing disposable restore argument.");
    values.set(key, value);
  }
  const bundleDirectory = values.get("--bundle");
  if (!bundleDirectory || !process.env.TEST_DATABASE_URL)
    throw new Error(
      "Disposable restore requires a bundle and TEST_DATABASE_URL.",
    );
  const { validateSelectedBundle, restoreSelectedBundle } =
    await import("./m20-selection.mjs");
  const { createDisposableDestination } =
    await import("./m20-disposable-destination.mjs");
  const { manifest } = await validateSelectedBundle(bundleDirectory);
  const destination = await createDisposableDestination(
    await assertCliSelectedProfile(manifest),
  );
  try {
    const { mode, recordCounts, recordsSha256 } = await restoreSelectedBundle({
      sandbox: destination.restoreSandbox,
      bundleDirectory,
      assetRoot: values.get("--asset-root") ?? destination.assetRoot,
    });
    return { mode, recordCounts, recordsSha256 };
  } finally {
    await destination.close();
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2);
  const bundleIndex = args.indexOf("--bundle");
  const bundle = bundleIndex >= 0 ? args[bundleIndex + 1] : undefined;
  if (args.includes("--people")) {
    import("./m25-people-profile-restore.mjs")
      .then(({ runPeopleProfileRestoreCli }) =>
        runPeopleProfileRestoreCli(args),
      )
      .then((result) => console.log(JSON.stringify(result)))
      .catch((error) => {
        console.error(
          JSON.stringify({
            error:
              typeof error?.code === "string"
                ? error.code
                : "people_restore_failed",
          }),
        );
        process.exitCode = 1;
      });
  } else if (args.includes("--restore-disposable")) {
    runSelectedRestoreCli(args)
      .then((result) => console.log(JSON.stringify(result)))
      .catch(() => {
        console.error(JSON.stringify({ error: "collection_restore_failed" }));
        process.exitCode = 1;
      });
  } else if (args.includes("--recurrence")) {
    if (!bundle) {
      console.error(
        "Usage: node scripts/m20-restore.mjs --recurrence --bundle <recurrence-bundle>",
      );
      process.exitCode = 2;
    } else {
      validateRecurrenceBundle(bundle)
        .then(({ manifest }) =>
          console.log(
            JSON.stringify({
              mode: "dry-run",
              recurrenceId: manifest.recurrenceId,
              recordCount: manifest.recordCount,
              recordsSha256: manifest.recordsSha256,
            }),
          ),
        )
        .catch((error) => {
          console.error(error instanceof Error ? error.message : error);
          process.exitCode = 1;
        });
    }
  } else if (!args.includes("--dry-run") || !bundle) {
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
