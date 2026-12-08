import { createHash } from "node:crypto";
/**
 * The named, owner-selected M20 workspace graph.
 *
 * This is deliberately an allowlist.  The recovery engine may only project
 * columns declared here; operational rows (leases, workers, credentials and
 * unfinished jobs) are not part of the portable product record.
 */

export const WORKSPACE_PROFILE_ID = "momentum.workspace";
export const WORKSPACE_PROFILE_VERSION = 3;
export const HABIT_WORKSPACE_PROFILE_VERSION = 4;
export const RECURRING_TASK_WORKSPACE_PROFILE_VERSION = 5;

const uuid = "uuid";
const owner = "owner";
const text = "text";
const date = "date";
const timestamp = "timestamp";
const int = "int";
const bigint = "bigint";
const bool = "bool";
const json = "json";
const uuidArray = "uuidArray";
const textArray = "textArray";

const ref = (columns, table, target = ["id"], options = {}) => ({
  columns,
  table,
  target,
  ...options,
});
const child = (table, columns, source) => ({ table, columns, source });
const profile = (table, key, fields, refs = [], children = [], validate) => ({
  table,
  key,
  fields,
  refs,
  children,
  ...(validate ? { validate } : {}),
  ...(semanticReferences[table]
    ? { references: semanticReferences[table] }
    : {}),
});

const localOwner = (row) => row.owner_key === "local";
const terminalRun = (row) =>
  localOwner(row) &&
  ["completed", "failed", "cancelled"].includes(row.status) &&
  (row.status !== "completed" ||
    ["pending", "accepted", "changes_requested", "discarded"].includes(
      row.review_state,
    ));
const runScope = (row) => {
  if (
    !terminalRun(row) ||
    !row.scope ||
    typeof row.scope !== "object" ||
    Array.isArray(row.scope)
  )
    return false;
  if (row.scope.sourceRefs == null) return true;
  return (
    Array.isArray(row.scope.sourceRefs) &&
    row.scope.sourceRefs.every(
      (source) =>
        source &&
        typeof source === "object" &&
        typeof source.id === "string" &&
        Number.isInteger(source.version) &&
        source.version > 0 &&
        typeof source.checksum === "string" &&
        /^[a-f0-9]{64}$/i.test(source.checksum),
    )
  );
};
const artifact = (row) =>
  typeof row.body === "string" &&
  createHash("sha256").update(row.body).digest("hex") === row.checksum;

function canonicalReference(table, id) {
  return { table, columns: ["id"], values: [id] };
}
function sourceTemplate(row) {
  if (!row.source_template_id) return [];
  const table = { project: "project_templates", quest: "quest_templates" }[
    row.source_template_kind
  ];
  if (!table) throw new Error("unknown selected template provenance");
  return [canonicalReference(table, row.source_template_id)];
}
function artifactAttachments(row) {
  return [
    ...row.body.matchAll(
      /\/api\/library\/([0-9a-f-]{36})\/attachments\/([0-9a-f-]{36})\b/g,
    ),
  ].map((match) => ({
    table: "content_item_attachments",
    columns: ["content_item_id", "id"],
    values: [match[1], match[2]],
  }));
}
function selectedRunSources(row) {
  return (row.scope.items ?? []).map((item) =>
    canonicalReference("content_items", item.id),
  );
}
function portfolioReferences(row) {
  return [
    ...(row.result_json.applied ?? []),
    ...(row.result_json.conflicts ?? []).filter(({ current }) => current),
  ].map((entry) => {
    const table = { project: "projects", quest: "quests" }[entry.kind];
    if (!table) throw new Error("unknown selected Portfolio target");
    return canonicalReference(table, entry.id);
  });
}

const semanticReferences = {
  projects: sourceTemplate,
  quests: sourceTemplate,
  run_artifacts: artifactAttachments,
  agent_runs: selectedRunSources,
  portfolio_batch_receipts: portfolioReferences,
};
const habitWeekdays = new Set(["SU", "MO", "TU", "WE", "TH", "FR", "SA"]);
const validHabit = (row) =>
  localOwner(row) &&
  row.title.trim().length > 0 &&
  row.title.length <= 160 &&
  row.weekdays.length >= 1 &&
  row.weekdays.length <= 7 &&
  row.weekdays.every((day) => habitWeekdays.has(day)) &&
  new Set(row.weekdays).size === row.weekdays.length &&
  Number.isInteger(row.version) &&
  row.version > 0 &&
  ((row.state === "active" && row.archived_at === null) ||
    (row.state === "archived" && row.archived_at !== null));
const validHabitCheckIn = (row) =>
  localOwner(row) && Number.isInteger(row.version) && row.version > 0;
const validQuestGroup = (row) =>
  localOwner(row) && row.title?.trim().length > 0 &&
  (row.project_id === null || typeof row.project_id === "string") &&
  (row.legacy_root_task_id === null || typeof row.legacy_root_task_id === "string") &&
  Number.isInteger(row.version) && row.version > 0;
const validRecurringTask = (row) => {
  if (
    !localOwner(row) || !row.title?.trim() ||
    typeof row.timezone !== "string" || !row.timezone.trim() ||
    !/^\d{4}-\d{2}-\d{2}$/.test(row.start_date) ||
    (row.end_date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(row.end_date)) ||
    (row.end_date !== null && row.end_date < row.start_date) ||
    !["daily", "weekly", "monthly"].includes(row.frequency) ||
    !Number.isInteger(row.schedule_interval) || row.schedule_interval < 1 || row.schedule_interval > 365 ||
    !Number.isInteger(row.due_offset_days) || row.due_offset_days < 0 || row.due_offset_days > 365 ||
    !["waiting_to_schedule", "needs_doing", "archived"].includes(row.state) ||
    !Number.isInteger(row.version) || row.version < 1 ||
    !Array.isArray(row.weekdays)
  ) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: row.timezone }); }
  catch { return false; }
  const days = new Set(["MO", "TU", "WE", "TH", "FR", "SA", "SU"]);
  if (row.frequency === "weekly") {
    if (!row.weekdays.length || row.month_day !== null ||
        row.weekdays.some((day) => !days.has(day)) ||
        new Set(row.weekdays).size !== row.weekdays.length) return false;
  } else if (row.weekdays.length !== 0) return false;
  if (row.frequency === "daily" && row.month_day !== null) return false;
  if (row.frequency === "monthly" &&
      !(row.month_day === "last" || /^(?:[1-9]|[12][0-9]|3[01])$/.test(row.month_day)))
    return false;
  return row.state === "archived"
    ? row.archived_at !== null && ["waiting_to_schedule", "needs_doing"].includes(row.archived_from_state)
    : row.archived_at === null && row.archived_from_state === null;
};
const validRecurringTaskOccurrence = (row) =>
  localOwner(row) && Number.isInteger(row.version) && row.version > 0;

export const workspaceProfiles = [
  profile(
    "habits",
    ["id"],
    {
      id: uuid,
      owner_key: owner,
      request_id: uuid,
      title: text,
      weekdays: textArray,
      state: text,
      archived_at: `${timestamp}?`,
      version: int,
      created_at: timestamp,
      updated_at: timestamp,
    },
    [],
    [child("habit_check_ins", ["habit_id"], ["id"])],
    validHabit,
  ),
  profile(
    "habit_check_ins",
    ["id"],
    {
      id: uuid,
      owner_key: owner,
      habit_id: uuid,
      check_in_date: date,
      completed: bool,
      version: int,
      created_at: timestamp,
      updated_at: timestamp,
    },
    [ref(["owner_key", "habit_id"], "habits", ["owner_key", "id"])],
    [],
    validHabitCheckIn,
  ),
  profile(
    "quest_groups",
    ["id"],
    {
      id: uuid,
      owner_key: owner,
      request_id: uuid,
      project_id: `${uuid}?`,
      title: text,
      notes: text,
      legacy_root_task_id: `${uuid}?`,
      created_at: timestamp,
      updated_at: timestamp,
      version: int,
    },
    [ref(["owner_key", "project_id"], "projects", ["owner_key", "id"], { optional: true })],
    [],
    validQuestGroup,
  ),
  profile(
    "recurring_tasks",
    ["id"],
    {
      id: uuid, owner_key: owner, request_id: uuid, title: text,
      project_id: `${uuid}?`, quest_group_id: `${uuid}?`,
      legacy_recurrence_id: `${uuid}?`, legacy_template_id: `${uuid}?`,
      legacy_template_version: `${int}?`, timezone: text, start_date: date,
      end_date: `${date}?`, frequency: text, schedule_interval: int,
      weekdays: textArray, month_day: `${text}?`, due_offset_days: int,
      state: text, archived_from_state: `${text}?`, archived_at: `${timestamp}?`,
      last_satisfied_on: `${date}?`, version: int, created_at: timestamp,
      updated_at: timestamp,
    },
    [
      ref(["owner_key", "project_id"], "projects", ["owner_key", "id"], { optional: true }),
      ref(["owner_key", "quest_group_id"], "quest_groups", ["owner_key", "id"], { optional: true }),
    ],
    [child("recurring_task_occurrences", ["recurring_task_id"], ["id"])],
    validRecurringTask,
  ),
  profile(
    "recurring_task_occurrences",
    ["id"],
    {
      id: uuid, owner_key: owner, recurring_task_id: uuid,
      occurrence_key: text, scheduled_on: date, due_on: date, state: text,
      completed_at: `${timestamp}?`, version: int, created_at: timestamp,
      updated_at: timestamp,
    },
    [ref(["owner_key", "recurring_task_id"], "recurring_tasks", ["owner_key", "id"])],
    [],
    validRecurringTaskOccurrence,
  ),
  profile(
    "content_items",
    ["id"],
    {
      id: uuid,
      owner_key: owner,
      request_id: uuid,
      kind: text,
      title: text,
      body: text,
      original_url: `${text}?`,
      original_body: `${text}?`,
      tags: textArray,
      status: text,
      captured_at: timestamp,
      archived_at: `${timestamp}?`,
      created_at: timestamp,
      updated_at: timestamp,
      version: int,
    },
    [],
    [
      child("content_item_attachments", ["content_item_id"], ["id"]),
      child("note_relations", ["source_item_id"], ["id"]),
      child("library_discover_decisions", ["item_id"], ["id"]),
      child("discover_relevance_decisions", ["source_item_id"], ["id"]),
      child("library_suggestions", ["content_item_id"], ["id"]),
      child("person_aliases", ["source_item_id"], ["id"]),
      child("person_field_sources", ["source_item_id"], ["id"]),
      child("person_interactions", ["source_item_id"], ["id"]),
      child("person_interaction_versions", ["source_item_id"], ["id"]),
      child("person_interaction_sources", ["source_item_id"], ["id"]),
      child("person_relationships", ["library_item_id"], ["id"]),
      child("review_collection_members", ["item_id"], ["id"]),
    ],
    localOwner,
  ),
  profile(
    "projects",
    ["id"],
    {
      id: uuid,
      owner_key: owner,
      request_id: uuid,
      name: text,
      description: text,
      state: text,
      archived_from_state: `${text}?`,
      last_decision: text,
      next_action: text,
      checkpoint_at: `${timestamp}?`,
      priority: int,
      target_start_date: `${date}?`,
      target_end_date: `${date}?`,
      source_template_id: `${uuid}?`,
      source_template_kind: `${text}?`,
      source_template_version: `${int}?`,
      recurrence_id: `${uuid}?`,
      recurrence_occurrence_key: `${text}?`,
      recurrence_generated_request_id: `${uuid}?`,
      created_at: timestamp,
      updated_at: timestamp,
      version: int,
    },
    [
      ref(
        ["owner_key", "recurrence_id", "recurrence_occurrence_key"],
        "recurrence_occurrences",
        ["owner_key", "recurrence_id", "occurrence_key"],
        { deferInsert: true },
      ),
    ],
    [
      child("project_milestones", ["project_id"], ["id"]),
      child("quests", ["project_id"], ["id"]),
      child("project_events", ["project_id"], ["id"]),
      child("project_library_items", ["project_id"], ["id"]),
    ],
  ),
  profile(
    "project_milestones",
    ["id"],
    {
      id: uuid,
      owner_key: owner,
      request_id: uuid,
      project_id: uuid,
      title: text,
      position: int,
      completed_at: `${timestamp}?`,
      version: int,
    },
    [ref(["owner_key", "project_id"], "projects", ["owner_key", "id"])],
    [child("quests", ["milestone_id"], ["id"])],
  ),
  profile(
    "quests",
    ["id"],
    {
      id: uuid,
      owner_key: owner,
      request_id: uuid,
      project_id: `${uuid}?`,
      title: text,
      notes: text,
      estimate_minutes: `${int}?`,
      status: text,
      blocked_reason: `${text}?`,
      source_item_id: `${uuid}?`,
      parent_quest_id: `${uuid}?`,
      milestone_id: `${uuid}?`,
      priority: int,
      target_start_date: `${date}?`,
      target_end_date: `${date}?`,
      source_template_id: `${uuid}?`,
      source_template_kind: `${text}?`,
      source_template_version: `${int}?`,
      recurrence_id: `${uuid}?`,
      recurrence_occurrence_key: `${text}?`,
      recurrence_generated_request_id: `${uuid}?`,
      created_at: timestamp,
      updated_at: timestamp,
      version: int,
    },
    [
      ref(["project_id"], "projects"),
      ref(["source_item_id"], "content_items"),
      ref(["owner_key", "project_id", "parent_quest_id"], "quests", [
        "owner_key",
        "project_id",
        "id",
      ]),
      ref(["owner_key", "project_id", "milestone_id"], "project_milestones", [
        "owner_key",
        "project_id",
        "id",
      ]),
      ref(
        ["owner_key", "recurrence_id", "recurrence_occurrence_key"],
        "recurrence_occurrences",
        ["owner_key", "recurrence_id", "occurrence_key"],
        { deferInsert: true },
      ),
    ],
    [
      child("quest_prerequisites", ["quest_id"], ["id"]),
      child("quest_library_items", ["quest_id"], ["id"]),
      child("agent_runs", ["quest_id"], ["id"]),
      child("quest_events", ["quest_id"], ["id"]),
    ],
  ),
  profile(
    "project_library_items",
    ["project_id", "item_id"],
    { project_id: uuid, item_id: uuid, created_at: timestamp },
    [ref(["project_id"], "projects"), ref(["item_id"], "content_items")],
  ),
  profile(
    "quest_library_items",
    ["quest_id", "item_id"],
    { quest_id: uuid, item_id: uuid, created_at: timestamp },
    [ref(["quest_id"], "quests"), ref(["item_id"], "content_items")],
  ),
  profile(
    "project_events",
    ["id"],
    {
      id: uuid,
      owner_key: owner,
      project_id: uuid,
      event_type: text,
      payload: json,
      created_at: timestamp,
    },
    [ref(["project_id"], "projects")],
  ),
  profile(
    "quest_prerequisites",
    ["id"],
    {
      id: uuid,
      owner_key: owner,
      request_id: uuid,
      project_id: uuid,
      quest_id: uuid,
      prerequisite_quest_id: uuid,
      version: int,
      created_at: timestamp,
      removed_at: `${timestamp}?`,
      remove_request_id: `${uuid}?`,
    },
    [
      ref(["project_id"], "projects"),
      ref(["quest_id"], "quests"),
      ref(["prerequisite_quest_id"], "quests"),
    ],
  ),
  profile(
    "quest_events",
    ["id"],
    {
      id: uuid,
      owner_key: owner,
      quest_id: uuid,
      sequence: int,
      event_type: text,
      payload: json,
      request_id: `${uuid}?`,
      created_at: timestamp,
    },
    [ref(["quest_id"], "quests")],
  ),
  profile(
    "note_relations",
    ["id"],
    {
      id: uuid,
      owner_key: owner,
      request_id: uuid,
      caller_id: text,
      import_id: `${text}?`,
      source_item_id: uuid,
      source_version: int,
      source_checksum: text,
      occurrence_locator: text,
      raw_target: text,
      raw_fragment: `${text}?`,
      raw_label: `${text}?`,
      relation_type: text,
      target_item_id: `${uuid}?`,
      target_status: text,
      anchor_status: text,
      target_candidate_ids: uuidArray,
      relation_status: text,
      retired_at: `${timestamp}?`,
      created_at: timestamp,
      updated_at: timestamp,
      version: int,
    },
    [
      ref(["source_item_id"], "content_items"),
      ref(["target_item_id"], "content_items"),
    ],
  ),
  profile(
    "content_asset_blobs",
    ["owner_key", "checksum_sha256"],
    {
      owner_key: owner,
      checksum_sha256: text,
      byte_size: bigint,
      state: text,
      staging_name: `${text}?`,
      created_at: timestamp,
      published_at: `${timestamp}?`,
      updated_at: timestamp,
    },
    [],
    [],
    (row) =>
      localOwner(row) && row.state === "published" && row.staging_name == null,
  ),
  profile(
    "content_item_attachments",
    ["id"],
    {
      id: uuid,
      owner_key: owner,
      content_item_id: uuid,
      source_key: text,
      original_reference: text,
      source_media_type: `${text}?`,
      detected_media_type: text,
      checksum_sha256: text,
      byte_size: bigint,
      position: int,
      caption: `${text}?`,
      version: int,
      created_at: timestamp,
      updated_at: timestamp,
    },
    [
      ref(["content_item_id"], "content_items"),
      ref(["owner_key", "checksum_sha256"], "content_asset_blobs", [
        "owner_key",
        "checksum_sha256",
      ]),
    ],
  ),
  profile(
    "agents",
    ["id"],
    {
      id: uuid,
      owner_key: owner,
      template_id: text,
      name: text,
      role: text,
      purpose: text,
      instructions: text,
      specialties: textArray,
      default_harness_id: text,
      enabled: bool,
      version: int,
      created_at: timestamp,
      updated_at: timestamp,
    },
    [],
    [],
    localOwner,
  ),
  profile(
    "agent_runs",
    ["id"],
    {
      id: uuid,
      owner_key: owner,
      quest_id: `${uuid}?`,
      agent_id: uuid,
      request_id: uuid,
      previous_run_id: `${uuid}?`,
      scenario: text,
      status: text,
      review_state: `${text}?`,
      scope: json,
      version: int,
      adapter_id: text,
      model: `${text}?`,
      harness_version: `${text}?`,
      started_at: `${timestamp}?`,
      finished_at: `${timestamp}?`,
      run_kind: text,
      content_item_id: `${uuid}?`,
      assistant_request_id: `${uuid}?`,
      created_at: timestamp,
      updated_at: timestamp,
    },
    [
      ref(["quest_id"], "quests"),
      ref(["agent_id"], "agents"),
      ref(["previous_run_id"], "agent_runs"),
      ref(["content_item_id"], "content_items"),
      ref(["assistant_request_id"], "assistant_requests"),
    ],
    [
      child("run_events", ["run_id"], ["id"]),
      child("run_artifacts", ["run_id"], ["id"]),
      child("run_approvals", ["run_id"], ["id"]),
      child("coordinator_apply_receipts", ["run_id"], ["id"]),
      child("coordinator_apply_results", ["run_id"], ["id"]),
    ],
    runScope,
  ),
  profile(
    "run_events",
    ["id"],
    {
      id: uuid,
      run_id: uuid,
      sequence: int,
      type: text,
      payload: json,
      created_at: timestamp,
      request_id: `${uuid}?`,
    },
    [ref(["run_id"], "agent_runs")],
  ),
  profile(
    "run_artifacts",
    ["id"],
    {
      id: uuid,
      run_id: uuid,
      body: text,
      checksum: text,
      created_at: timestamp,
    },
    [ref(["run_id"], "agent_runs")],
    [],
    artifact,
  ),
  profile(
    "run_approvals",
    ["id"],
    {
      id: uuid,
      run_id: uuid,
      action: text,
      target: text,
      status: text,
      created_at: timestamp,
      decided_at: `${timestamp}?`,
    },
    [ref(["run_id"], "agent_runs")],
  ),
  profile(
    "weekly_weeks",
    ["owner_key", "week_start"],
    { owner_key: owner, week_start: date, version: int },
    [],
    [
      child(
        "weekly_quest_memberships",
        ["owner_key", "week_start"],
        ["owner_key", "week_start"],
      ),
    ],
  ),
  profile(
    "weekly_quest_memberships",
    ["owner_key", "week_start", "quest_id"],
    { owner_key: owner, week_start: date, quest_id: uuid, position: int },
    [
      ref(["owner_key", "week_start"], "weekly_weeks", [
        "owner_key",
        "week_start",
      ]),
      ref(["quest_id"], "quests"),
    ],
  ),
  profile(
    "project_templates",
    ["id"],
    {
      id: uuid,
      owner_key: owner,
      request_id: uuid,
      name: text,
      description: text,
      version: int,
      created_at: timestamp,
      updated_at: timestamp,
    },
    [],
    [child("quest_templates", ["project_template_id"], ["id"])],
  ),
  profile(
    "quest_templates",
    ["id"],
    {
      id: uuid,
      owner_key: owner,
      request_id: uuid,
      project_template_id: `${uuid}?`,
      title: text,
      notes: text,
      estimate_minutes: `${int}?`,
      blocked_reason: `${text}?`,
      position: int,
      version: int,
      created_at: timestamp,
      updated_at: timestamp,
    },
    [
      ref(["owner_key", "project_template_id"], "project_templates", [
        "owner_key",
        "id",
      ]),
    ],
  ),
  profile("portfolio_batch_receipts", ["owner_key", "request_id"], {
    owner_key: owner,
    request_id: uuid,
    fingerprint: text,
    http_status: int,
    result_json: json,
    created_at: timestamp,
  }),
];

export function getWorkspaceProfile(table) {
  return workspaceProfiles.find((entry) => entry.table === table) ?? null;
}

export function validateWorkspaceRow(table, row) {
  const entry = getWorkspaceProfile(table);
  if (!entry) throw new Error(`unsupported workspace table: ${table}`);
  if (!row || typeof row !== "object")
    throw new Error(`${table} row must be an object`);
  for (const field of Object.keys(row)) {
    if (!(field in entry.fields))
      throw new Error(`${table}.${field} is not portable`);
  }
  for (const field of entry.key)
    if (row[field] == null) throw new Error(`${table}.${field} is required`);
  if (entry.validate && !entry.validate(row))
    throw new Error(`${table} row failed portable validation`);
  return true;
}

export function validateWorkspaceProfiles() {
  const names = new Set();
  for (const entry of workspaceProfiles) {
    if (
      names.has(entry.table) ||
      !entry.key.length ||
      !Object.keys(entry.fields).length
    )
      throw new Error(`invalid duplicate or empty profile: ${entry.table}`);
    names.add(entry.table);
    for (const key of entry.key)
      if (!(key in entry.fields))
        throw new Error(`${entry.table} key is not allowlisted`);
  }
  return true;
}

validateWorkspaceProfiles();
