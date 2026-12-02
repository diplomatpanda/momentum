import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  rm,
  writeFile,
  readdir,
  lstat,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  canonicalJson,
  RECURRENCE_PROFILE_FORMAT,
  RECURRENCE_PROFILE_VERSION,
  readRecurrenceProfileFromDatabase,
  serializeRecurrenceProfile,
  validateRecurrenceProfile,
} from "./m13-recurrence-profile.mjs";

export const RECURRENCE_PORTABLE_FORMAT = "momentum-recurrence-portable";
export const RECURRENCE_PORTABLE_VERSION = 1;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function fail(code, message, details = {}) {
  const error = new Error(message);
  error.name = "RecurrencePortableError";
  error.code = code;
  error.details = details;
  throw error;
}

function uuid(value, label) {
  if (typeof value !== "string" || !UUID.test(value))
    fail("invalid_uuid", `${label} must be a UUID`);
  return value;
}

function timestamp(value, label) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value)
  )
    fail("invalid_timestamp", `${label} must be a UTC timestamp`);
  return value;
}

function canonicalRecords(profile) {
  return `${profile.records.map((row) => canonicalJson(row)).join("\n")}\n`;
}

function normalizeLegacyProfile(profile) {
  const normalized = {
    ...profile,
    records: profile.records.map((wrapper) => {
      if (wrapper.type !== "recurrence_occurrence") return wrapper;
      const workspace = wrapper.record.workspace;
      if (!workspace || !Array.isArray(workspace.contentItems)) return wrapper;
      const contentItems = workspace.contentItems.map((item) => {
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
        return Object.fromEntries(
          Object.entries(item).filter(([key]) => !retired.has(key)),
        );
      });
      return {
        ...wrapper,
        record: {
          ...wrapper.record,
          workspace: { ...workspace, contentItems },
        },
      };
    }),
  };
  normalized.recordsSha256 = sha256(canonicalJson(normalized.records));
  validateRecurrenceProfile(normalized);
  return normalized;
}

export function buildRecurrenceBundle(profile, { generatedAt } = {}) {
  validateRecurrenceProfile(profile);
  if (profile.ownerKey !== "local")
    fail("unsupported_owner", "only local owner can be exported");
  if (typeof generatedAt !== "string")
    fail("generated_at_required", "generatedAt is required");
  timestamp(generatedAt, "generatedAt");
  const recordsText = canonicalRecords(profile);
  const recurrence = profile.records.find((row) => row.type === "recurrence");
  if (!recurrence)
    fail("recurrence_missing", "profile has no recurrence record");
  const recurrenceId = uuid(recurrence.record.id, "recurrence id");
  const manifest = {
    format: RECURRENCE_PORTABLE_FORMAT,
    version: RECURRENCE_PORTABLE_VERSION,
    profileFormat: profile.format,
    profileVersion: profile.version,
    ownerKey: profile.ownerKey,
    recurrenceId,
    generatedAt,
    recordCount: profile.records.length,
    recordsSha256: sha256(recordsText),
    profileSha256: sha256(serializeRecurrenceProfile(profile)),
  };
  return { manifest, profile, recordsText };
}

export async function validateRecurrenceBundle(bundleDirectory) {
  const root = resolve(bundleDirectory);
  if (!(await lstat(root)).isDirectory())
    fail("invalid_bundle", "recurrence bundle must be a directory");
  const rootEntries = await readdir(root, { withFileTypes: true });
  const expectedEntries = [
    "manifest.json",
    "recurrence-profile.json",
    "records.jsonl",
  ];
  if (
    rootEntries.length !== expectedEntries.length ||
    rootEntries.some(
      (entry) => !entry.isFile() || !expectedEntries.includes(entry.name),
    )
  )
    fail("invalid_bundle", "recurrence bundle contains an unlisted entry");
  const manifestPath = join(root, "manifest.json");
  const profilePath = join(root, "recurrence-profile.json");
  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  } catch {
    fail("invalid_bundle", "recurrence bundle manifest is unreadable");
  }
  if (
    manifest?.format !== RECURRENCE_PORTABLE_FORMAT ||
    manifest.version !== RECURRENCE_PORTABLE_VERSION ||
    manifest.profileFormat !== RECURRENCE_PROFILE_FORMAT ||
    manifest.profileVersion !== RECURRENCE_PROFILE_VERSION ||
    manifest.ownerKey !== "local" ||
    !uuid(manifest.recurrenceId, "manifest recurrence id")
  )
    fail("unsupported_bundle", "recurrence bundle manifest is unsupported");
  timestamp(manifest.generatedAt, "manifest generatedAt");
  const text = await readFile(profilePath, "utf8");
  if (sha256(text) !== manifest.profileSha256)
    fail(
      "profile_checksum_mismatch",
      "recurrence profile checksum does not match manifest",
    );
  let rawProfile;
  try {
    rawProfile = JSON.parse(text);
  } catch {
    fail("invalid_bundle", "recurrence profile is not valid JSON");
  }
  if (canonicalJson(rawProfile) !== text)
    fail("invalid_bundle", "recurrence profile is not canonical JSON");
  const rawRecordsText = canonicalRecords(rawProfile);
  const storedRecordsText = await readFile(join(root, "records.jsonl"), "utf8");
  if (storedRecordsText !== rawRecordsText)
    fail(
      "records_mismatch",
      "records.jsonl does not match the canonical profile",
    );
  if (sha256(rawRecordsText) !== manifest.recordsSha256)
    fail(
      "records_checksum_mismatch",
      "recurrence records checksum does not match manifest",
    );
  const profile = normalizeLegacyProfile(rawProfile);
  if (profile.ownerKey !== manifest.ownerKey)
    fail("owner_mismatch", "recurrence profile owner does not match manifest");
  const recurrence = profile.records.find((row) => row.type === "recurrence");
  if (!recurrence || recurrence.record.id !== manifest.recurrenceId)
    fail("recurrence_mismatch", "bundle recurrence does not match manifest");
  if (manifest.recordCount !== profile.records.length)
    fail(
      "record_count_mismatch",
      "recurrence record count does not match manifest",
    );
  return { root, manifest, profile, recordsText: rawRecordsText };
}

async function assertCleanWorkspace(tx) {
  const [state] = await tx`
    SELECT EXISTS (
      SELECT 1 FROM projects
      UNION ALL SELECT 1 FROM quests
      UNION ALL SELECT 1 FROM content_items
      UNION ALL SELECT 1 FROM agent_runs
      UNION ALL SELECT 1 FROM assistant_requests
      UNION ALL SELECT 1 FROM review_collections
      UNION ALL SELECT 1 FROM import_batches
      UNION ALL SELECT 1 FROM portfolio_batch_receipts
      UNION ALL SELECT 1 FROM project_templates
      UNION ALL SELECT 1 FROM quest_templates
      UNION ALL SELECT 1 FROM template_apply_receipts
      UNION ALL SELECT 1 FROM recurrences
      UNION ALL SELECT 1 FROM recurrence_occurrences
      UNION ALL SELECT 1 FROM recurrence_receipts
      UNION ALL SELECT 1 FROM recurrence_events
    ) AS present
  `;
  if (state.present)
    fail(
      "destination_not_empty",
      "recurrence restore requires a clean workspace",
    );
}

function rememberRow(rows, row) {
  const previous = rows.get(row.id);
  if (previous) {
    if (canonicalJson(previous) !== canonicalJson(row))
      fail("conflicting_workspace_rows", "shared workspace records disagree");
    return false;
  }
  rows.set(row.id, row);
  return true;
}

function payload(record, key, fallback = "") {
  const value = record.payload?.[key];
  return value == null ? fallback : value;
}

async function insertTemplate(tx, root, children) {
  const rootRecord = root.record;
  if (rootRecord.kind === "project") {
    await tx`
      INSERT INTO project_templates
        (id,owner_key,request_id,name,description,version,created_at,updated_at)
      VALUES
        (${rootRecord.id},${rootRecord.ownerKey},${rootRecord.requestId},
         ${payload(rootRecord, "name", payload(rootRecord, "title"))},
         ${payload(rootRecord, "description")},${rootRecord.version},
         ${rootRecord.createdAt}::text::timestamptz,${rootRecord.updatedAt}::text::timestamptz)
    `;
    for (const child of children) {
      const row = child.record;
      await tx`
        INSERT INTO quest_templates
          (id,owner_key,request_id,project_template_id,title,notes,estimate_minutes,
           blocked_reason,position,version,created_at,updated_at)
        VALUES
          (${row.id},${row.ownerKey},${row.requestId},${rootRecord.id},
           ${payload(row, "title")},${payload(row, "notes")},
           ${payload(row, "estimateMinutes", null)},${payload(row, "blockedReason", null)},
           ${row.position},${row.version},${row.createdAt}::text::timestamptz,${row.updatedAt}::text::timestamptz)
      `;
    }
    return;
  }
  const row = rootRecord;
  await tx`
    INSERT INTO quest_templates
      (id,owner_key,request_id,project_template_id,title,notes,estimate_minutes,
       blocked_reason,position,version,created_at,updated_at)
    VALUES
      (${row.id},${row.ownerKey},${row.requestId},NULL,${payload(row, "title")},
       ${payload(row, "notes")},${payload(row, "estimateMinutes", null)},
       ${payload(row, "blockedReason", null)},${payload(row, "position", 0)},
       ${row.version},${row.createdAt}::text::timestamptz,${row.updatedAt}::text::timestamptz)
  `;
}

function templateRootsAndChildren(records) {
  return records
    .filter((row) => row.type === "template_root")
    .map((root) => ({
      root,
      children: records
        .filter(
          (row) =>
            row.type === "template_child" &&
            row.record.rootTemplateId === root.record.id &&
            row.record.rootTemplateVersion === root.record.version,
        )
        .sort((left, right) => left.record.position - right.record.position),
    }));
}

function templateForOccurrence(records, occurrence, recurrence) {
  const event = records
    .filter(
      (row) =>
        row.type === "recurrence_event" &&
        row.record.occurrenceId === occurrence.id,
    )
    .sort(
      (left, right) =>
        left.record.occurrenceVersion - right.record.occurrenceVersion,
    )[0];
  const templateId = event?.record.templateId ?? recurrence.templateId;
  const templateVersion =
    event?.record.templateVersion ?? recurrence.templateVersion;
  const entry = templateRootsAndChildren(records).find(
    ({ root }) =>
      root.record.id === templateId && root.record.version === templateVersion,
  );
  if (!entry)
    fail("template_provenance_missing", "occurrence template pin is missing");
  return entry;
}

async function insertWorkspace(
  tx,
  occurrence,
  recurrence,
  templateEntry,
  shared,
) {
  const workspace = occurrence.workspace ?? {
    generatedProject: null,
    generatedQuest: null,
    generatedChildren: [],
    projectEvents: [],
    questEvents: [],
    sourceLinks: [],
  };
  const project = workspace.generatedProject;
  const quest = workspace.generatedQuest;
  const children = workspace.generatedChildren ?? [];
  if (project) {
    await tx`
      INSERT INTO projects
        (id,owner_key,request_id,name,description,state,archived_from_state,
         last_decision,next_action,checkpoint_at,created_at,updated_at,version,
         priority,target_start_date,target_end_date,
         recurrence_id,recurrence_occurrence_key,recurrence_generated_request_id,
         source_template_id,source_template_kind,source_template_version)
      VALUES
        (${project.id},${recurrence.ownerKey},${project.requestId},${project.name},
         ${project.description},${project.state},${project.archivedFromState},
         ${project.lastDecision},${project.nextAction},${project.checkpointAt}::text::timestamptz,
         ${project.createdAt}::text::timestamptz,${project.updatedAt}::text::timestamptz,${project.version},
         ${project.priority ?? 0},${project.targetStartDate},${project.targetEndDate},
         ${recurrence.id},${occurrence.occurrenceKey},${occurrence.generatedProjectRequestId},
         ${templateEntry.root.record.id},'project',${templateEntry.root.record.version})
    `;
  }
  const generatedRows = [
    ...(project ? children : []),
    ...(quest ? [quest] : []),
  ];
  for (const [index, row] of generatedRows.entries()) {
    const childTemplate = templateEntry.children[index]?.record ?? null;
    const sourceTemplateId =
      recurrence.mode === "quest"
        ? templateEntry.root.record.id
        : (childTemplate?.id ?? null);
    const sourceTemplateVersion =
      recurrence.mode === "quest"
        ? templateEntry.root.record.version
        : (childTemplate?.version ?? null);
    if (sourceTemplateId === null || sourceTemplateVersion === null)
      fail(
        "template_provenance_missing",
        "generated quest is missing its pinned template",
      );
    await tx`
      INSERT INTO quests
        (id,owner_key,request_id,project_id,title,notes,estimate_minutes,status,
         blocked_reason,source_item_id,created_at,updated_at,version,
         parent_quest_id,milestone_id,priority,target_start_date,target_end_date,
         recurrence_id,recurrence_occurrence_key,recurrence_generated_request_id,
         source_template_id,source_template_kind,source_template_version)
      VALUES
        (${row.id},${recurrence.ownerKey},${row.requestId},${row.projectId},${row.title},
         ${row.notes},${row.estimateMinutes},${row.status},${row.blockedReason},
         ${row.sourceItemId},${row.createdAt}::text::timestamptz,${row.updatedAt}::text::timestamptz,${row.version},
         ${row.parentQuestId},${row.milestoneId},${row.priority ?? 0},
         ${row.targetStartDate},${row.targetEndDate},
         ${recurrence.id},${occurrence.occurrenceKey},
         ${row.requestId},
         ${sourceTemplateId},'quest',${sourceTemplateVersion})
    `;
  }
  for (const event of workspace.projectEvents ?? []) {
    if (!rememberRow(shared.projectEvents, event)) continue;
    await tx`
      INSERT INTO project_events
        (id,owner_key,project_id,event_type,payload,created_at)
      VALUES
        (${event.id},${recurrence.ownerKey},${event.projectId},${event.eventType},
         ${event.payload}::jsonb,${event.createdAt}::text::timestamptz)
    `;
  }
  for (const event of workspace.questEvents ?? []) {
    if (!rememberRow(shared.questEvents, event)) continue;
    await tx`
      INSERT INTO quest_events
        (id,owner_key,quest_id,sequence,event_type,payload,request_id,created_at)
      VALUES
        (${event.id},${recurrence.ownerKey},${event.questId},${event.sequence},
         ${event.eventType},${event.payload}::jsonb,
         ${event.requestId},${event.createdAt}::text::timestamptz)
    `;
  }
  for (const link of workspace.sourceLinks ?? []) {
    if (!rememberRow(shared.sourceLinks, link)) continue;
    if (link.targetType === "project") {
      await tx`
        INSERT INTO project_library_items (project_id,item_id,created_at)
        VALUES (${link.targetId},${link.itemId},${link.createdAt}::text::timestamptz)
      `;
    } else if (link.targetType === "quest") {
      await tx`
        INSERT INTO quest_library_items (quest_id,item_id,created_at)
        VALUES (${link.targetId},${link.itemId},${link.createdAt}::text::timestamptz)
      `;
    } else fail("unsupported_source_link", "source link target is unsupported");
  }
}

async function insertTemplateApplyReceipts(tx, records) {
  for (const wrapper of records.filter(
    (row) => row.type === "template_apply_receipt",
  )) {
    const row = wrapper.record;
    await tx`
      INSERT INTO template_apply_receipts
        (owner_key,request_id,mode,project_template_id,quest_template_id,
         template_version,payload_hash,normalized_payload,target_project_id,
         target_project_version,project_id,quest_ids,created_at)
      VALUES
        (${row.ownerKey},${row.requestId},${row.mode},${row.projectTemplateId},
         ${row.questTemplateId},${row.templateVersion},${row.payloadHash},
         ${row.normalizedPayload}::jsonb,${row.targetProjectId},
         ${row.targetProjectVersion},${row.projectId},${tx.array(row.questIds)},
         ${row.createdAt}::text::timestamptz)
    `;
  }
}

async function insertContentItems(tx, records) {
  const items = new Map();
  for (const wrapper of records.filter(
    (row) => row.type === "recurrence_occurrence",
  )) {
    for (const item of wrapper.record.workspace?.contentItems ?? []) {
      const prior = items.get(item.id);
      if (prior && canonicalJson(prior) !== canonicalJson(item))
        fail("content_item_history_conflict", "source content pins disagree");
      items.set(item.id, item);
    }
  }
  for (const item of items.values()) {
    await tx`
      INSERT INTO content_items
        (id,owner_key,request_id,kind,title,body,original_url,
         original_body,status,captured_at,archived_at,
         created_at,updated_at,version,tags)
      VALUES
        (${item.id},'local',${item.requestId},${item.kind},${item.title},${item.body},
         ${item.originalUrl},${item.originalBody},${item.status},${item.capturedAt}::text::timestamptz,
         ${item.archivedAt}::text::timestamptz,${item.createdAt}::text::timestamptz,${item.updatedAt}::text::timestamptz,${item.version},
         ${tx.array(item.tags)})
    `;
  }
}

async function restoreProfile(tx, profile) {
  const records = profile.records;
  const templateEntries = templateRootsAndChildren(records);
  if (!templateEntries.length)
    fail("template_missing", "recurrence profile has no template root");
  for (const entry of templateEntries)
    await insertTemplate(tx, entry.root, entry.children);
  const recurrence = records.find((row) => row.type === "recurrence")?.record;
  if (!recurrence)
    fail("recurrence_missing", "recurrence profile has no recurrence");
  await insertContentItems(tx, records);
  const targets = new Map();
  if (recurrence.targetProject)
    targets.set(recurrence.targetProject.id, recurrence.targetProject);
  for (const wrapper of records.filter(
    (row) => row.type === "recurrence_occurrence",
  )) {
    const target = wrapper.record.workspace?.targetProject;
    if (!target) continue;
    const prior = targets.get(target.id);
    if (prior && canonicalJson(prior) !== canonicalJson(target))
      fail("target_project_history_conflict", "target project pins disagree");
    targets.set(target.id, target);
  }
  for (const target of targets.values()) {
    await tx`
      INSERT INTO projects
        (id,owner_key,request_id,name,description,state,archived_from_state,
         last_decision,next_action,checkpoint_at,created_at,updated_at,version,
         priority,target_start_date,target_end_date)
      VALUES
        (${target.id},${recurrence.ownerKey},${target.requestId},${target.name},${target.description},
         ${target.state},${target.archivedFromState},${target.lastDecision},${target.nextAction},
        ${target.checkpointAt}::text::timestamptz,${target.createdAt}::text::timestamptz,${target.updatedAt}::text::timestamptz,${target.version},
        ${target.priority ?? 0},${target.targetStartDate},${target.targetEndDate})
    `;
  }
  await tx`
    INSERT INTO recurrences
      (id,owner_key,request_id,mode,template_id,template_kind,template_version,
       target_project_id,target_project_version,timezone,start_date,end_date,frequency,
       interval,weekdays,month_day,due_offset_days,state,version,created_at,updated_at)
    VALUES
      (${recurrence.id},${recurrence.ownerKey},${recurrence.requestId},${recurrence.mode},
       ${recurrence.templateId},${recurrence.mode},${recurrence.templateVersion},
       ${recurrence.targetProjectId},${recurrence.targetProjectVersion},${recurrence.timezone},
       ${recurrence.startDate},${recurrence.endDate},${recurrence.frequency},${recurrence.interval},
       ${tx.array(recurrence.weekdays)},${recurrence.monthDay == null ? null : String(recurrence.monthDay)},
       ${recurrence.dueOffsetDays},${recurrence.state},${recurrence.version},
       ${recurrence.createdAt}::text::timestamptz,${recurrence.updatedAt}::text::timestamptz)
  `;
  const shared = {
    projectEvents: new Map(),
    questEvents: new Map(),
    sourceLinks: new Map(),
  };
  for (const wrapper of records.filter(
    (row) => row.type === "recurrence_occurrence",
  )) {
    const row = wrapper.record;
    await insertWorkspace(
      tx,
      row,
      recurrence,
      templateForOccurrence(records, row, recurrence),
      shared,
    );
    await tx`
      INSERT INTO recurrence_occurrences
        (id,owner_key,recurrence_id,occurrence_key,original_scheduled_on,
         effective_scheduled_on,effective_due_on,state,version,instance_project_id,
         instance_quest_id,generated_project_request_id,generated_quest_request_id,
         created_at,updated_at)
      VALUES
        (${row.id},${row.ownerKey},${row.recurrenceId},${row.occurrenceKey},
         ${row.originalScheduledOn},${row.effectiveScheduledOn},${row.effectiveDueOn},
         ${row.state},${row.version},${row.instanceProjectId},${row.instanceQuestId},
         ${row.generatedProjectRequestId},${row.generatedQuestRequestId},
         ${row.createdAt}::text::timestamptz,${row.updatedAt}::text::timestamptz)
    `;
  }
  // Apply receipts reference the templates and, for materialized records,
  // generated workspace rows. Insert them only after that closure exists.
  await insertTemplateApplyReceipts(tx, records);
  for (const wrapper of records.filter(
    (row) => row.type === "recurrence_receipt",
  )) {
    const row = wrapper.record;
    await tx`
      INSERT INTO recurrence_receipts
        (owner_key,request_id,command,payload_hash,normalized_payload,result_json,created_at)
      VALUES
        (${row.ownerKey},${row.requestId},${row.command},${row.payloadHash},
         ${row.normalizedPayload}::jsonb,${row.result}::jsonb,
         ${row.createdAt}::text::timestamptz)
    `;
  }
  for (const wrapper of records.filter(
    (row) => row.type === "recurrence_event",
  )) {
    const row = wrapper.record;
    const eventType = row.eventType.startsWith("recurrence_")
      ? row.eventType
      : row.eventType === "created"
        ? "recurrence_created"
        : row.eventType === "materialized"
          ? "recurrence_occurrence_materialized"
          : row.eventType === "skipped"
            ? "recurrence_occurrence_skipped"
            : row.eventType === "rescheduled"
              ? "recurrence_occurrence_rescheduled"
              : row.eventType === "series_updated"
                ? "recurrence_series_updated"
                : null;
    if (!eventType)
      fail("unsupported_event", "recurrence event type is unsupported");
    await tx`
      INSERT INTO recurrence_events
        (id,owner_key,recurrence_id,occurrence_id,request_id,event_type,
         recurrence_version,occurrence_version,instance_version,original_scheduled_on,
         previous_effective_scheduled_on,effective_scheduled_on,previous_effective_due_on,
         effective_due_on,template_id,template_kind,template_version,payload_hash,details,created_at)
      VALUES
        (${row.id},${row.ownerKey},${row.recurrenceId},${row.occurrenceId},${row.requestId},${eventType},
         ${row.recurrenceVersion},${row.occurrenceVersion},${row.instanceVersion},${row.originalScheduledOn},
         ${row.previousEffectiveScheduledOn},${row.effectiveScheduledOn},${row.previousEffectiveDueOn},
         ${row.effectiveDueOn},${row.templateId},${
           templateRootsAndChildren(records).find(
             ({ root }) =>
               root.record.id === row.templateId &&
               root.record.version === row.templateVersion,
           )?.root.record.kind ?? recurrence.mode
         },${row.templateVersion},${row.payloadHash},
         ${row.details}::jsonb,${row.createdAt}::text::timestamptz)
    `;
  }
}

export async function restoreRecurrenceBundle({ sandbox, bundleDirectory }) {
  const { requireRestoreSandboxCapability } =
    await import("../tests/disposable-database.mjs");
  const state = requireRestoreSandboxCapability(sandbox);
  const bundle = await validateRecurrenceBundle(bundleDirectory);
  const { assertDisposableDestination } = await import("./m20-restore.mjs");
  return state.begin(async (tx) => {
    await tx`
      SELECT pg_advisory_xact_lock(
        hashtextextended(${`momentum:m20:restore:${state.name}`}, 0)
      )
    `;
    await assertDisposableDestination(tx, state, undefined, {
      recurrence: true,
    });
    const readDestination = () =>
      readRecurrenceProfileFromDatabase(
        { begin: async (...args) => args.at(-1)(tx) },
        {
          ownerKey: bundle.manifest.ownerKey,
          recurrenceId: bundle.manifest.recurrenceId,
        },
      );
    const existing = await tx`
      SELECT id FROM recurrences
      WHERE owner_key=${bundle.manifest.ownerKey} AND id=${bundle.manifest.recurrenceId}
    `;
    if (existing.length) {
      // The advisory lock serializes duplicate delivery. Read the committed
      // closure after taking it so the second delivery can return a replay
      // instead of observing a transient empty destination and failing.
      const current = await readDestination();
      if (
        serializeRecurrenceProfile(current) ===
        serializeRecurrenceProfile(bundle.profile)
      )
        return {
          restored: true,
          mode: "replay",
          recurrenceId: bundle.manifest.recurrenceId,
          recordCount: bundle.manifest.recordCount,
          recordsSha256: bundle.manifest.recordsSha256,
        };
      fail(
        "destination_conflict",
        "destination recurrence differs from bundle",
      );
    }
    await assertCleanWorkspace(tx);
    await restoreProfile(tx, bundle.profile);
    const restored = await readDestination();
    if (
      serializeRecurrenceProfile(restored) !==
      serializeRecurrenceProfile(bundle.profile)
    )
      fail(
        "restore_mismatch",
        "restored recurrence differs from the source bundle",
      );
    return {
      restored: true,
      recurrenceId: bundle.manifest.recurrenceId,
      recordCount: bundle.manifest.recordCount,
      recordsSha256: bundle.manifest.recordsSha256,
    };
  });
}

async function checkExportTarget(exportRoot, outputDirectory) {
  const { assertOwnerExportPrerequisites } =
    await import("./m20-project-export-publish.mjs");
  return assertOwnerExportPrerequisites({
    exportRoot,
    assetRoot: exportRoot,
    out: outputDirectory,
  });
}

async function exportRecurrenceBundle({
  sql,
  recurrenceId,
  target,
  generatedAt,
}) {
  const { publishNoReplace } = await import("./m20-project-export-publish.mjs");
  const profile = await readRecurrenceProfileFromDatabase(sql, {
    recurrenceId,
  });
  const bundle = buildRecurrenceBundle(profile, { generatedAt });
  const staging = join(dirname(target.out), `.m13-stage-${randomUUID()}`);
  await mkdir(staging, { recursive: true, mode: 0o700 });
  try {
    await writeFile(
      join(staging, "manifest.json"),
      `${JSON.stringify(bundle.manifest, null, 2)}\n`,
      { flag: "wx" },
    );
    await writeFile(
      join(staging, "recurrence-profile.json"),
      serializeRecurrenceProfile(profile),
      { flag: "wx" },
    );
    await writeFile(join(staging, "records.jsonl"), bundle.recordsText, {
      flag: "wx",
    });
    await validateRecurrenceBundle(staging);
    await publishNoReplace(staging, target.out);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
  return bundle.manifest;
}

export async function runRecurrenceExportCli(args) {
  const options = new Map();
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index];
    const value = args[index + 1];
    if (
      !["--recurrence", "--export-root", "--out", "--generated-at"].includes(
        name,
      ) ||
      options.has(name) ||
      !value ||
      value.startsWith("--")
    )
      fail("invalid_arguments", "use unique named recurrence export options");
    options.set(name, value);
  }
  const recurrenceId = uuid(options.get("--recurrence"), "recurrence id");
  const exportRoot = options.get("--export-root");
  const outputDirectory = options.get("--out");
  if (!exportRoot || !outputDirectory)
    fail("invalid_arguments", "--export-root and --out are required");
  const generatedAt = options.get("--generated-at") ?? new Date().toISOString();
  timestamp(generatedAt, "generatedAt");
  const target = await checkExportTarget(exportRoot, outputDirectory);
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) fail("database_url_required", "DATABASE_URL is required");
  const { default: postgres } = await import("postgres");
  const sql = postgres(databaseUrl, { max: 1, prepare: false });
  try {
    return await exportRecurrenceBundle({
      sql,
      recurrenceId,
      target,
      generatedAt,
    });
  } finally {
    await sql.end({ timeout: 5 });
  }
}
