import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  canonicalJson,
  deserializeRecurrenceProfile,
  RECURRENCE_PROFILE_FORMAT,
  RECURRENCE_PROFILE_VERSION,
  readRecurrenceProfileFromDatabase,
  serializeRecurrenceProfile,
  validateRecurrenceProfile,
} from "./m13-recurrence-profile.mjs";

export const RECURRENCE_PORTABLE_FORMAT = "momentum-recurrence-portable";
export const RECURRENCE_PORTABLE_VERSION = 1;
const RECURRENCE_MIGRATION = "0028_recurrence";
const GALLERY_MIGRATION = "0036_gallery_occurrences";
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
  const rootEntries = await readdir(root);
  const expectedEntries = [
    "manifest.json",
    "recurrence-profile.json",
    "records.jsonl",
  ];
  if (
    rootEntries.length !== expectedEntries.length ||
    rootEntries.some((entry) => !expectedEntries.includes(entry))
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
  const profile = deserializeRecurrenceProfile(text);
  if (profile.ownerKey !== manifest.ownerKey)
    fail("owner_mismatch", "recurrence profile owner does not match manifest");
  const recurrence = profile.records.find((row) => row.type === "recurrence");
  if (!recurrence || recurrence.record.id !== manifest.recurrenceId)
    fail("recurrence_mismatch", "bundle recurrence does not match manifest");
  const recordsText = canonicalRecords(profile);
  const storedRecordsText = await readFile(join(root, "records.jsonl"), "utf8");
  if (storedRecordsText !== recordsText)
    fail(
      "records_mismatch",
      "records.jsonl does not match the canonical profile",
    );
  if (sha256(recordsText) !== manifest.recordsSha256)
    fail(
      "records_checksum_mismatch",
      "recurrence records checksum does not match manifest",
    );
  if (manifest.recordCount !== profile.records.length)
    fail(
      "record_count_mismatch",
      "recurrence record count does not match manifest",
    );
  return { root, manifest, profile, recordsText };
}

async function ensureEmpty(sql, table, owner = "local") {
  // The table set is closed so an untrusted bundle value never becomes an
  // SQL identifier.
  let rows;
  if (table === "project_templates")
    rows =
      await sql`SELECT count(*)::int AS count FROM project_templates WHERE owner_key=${owner}`;
  else if (table === "quest_templates")
    rows =
      await sql`SELECT count(*)::int AS count FROM quest_templates WHERE owner_key=${owner}`;
  else if (table === "template_apply_receipts")
    rows =
      await sql`SELECT count(*)::int AS count FROM template_apply_receipts WHERE owner_key=${owner}`;
  else if (table === "recurrences")
    rows =
      await sql`SELECT count(*)::int AS count FROM recurrences WHERE owner_key=${owner}`;
  else if (table === "recurrence_occurrences")
    rows =
      await sql`SELECT count(*)::int AS count FROM recurrence_occurrences WHERE owner_key=${owner}`;
  else if (table === "recurrence_receipts")
    rows =
      await sql`SELECT count(*)::int AS count FROM recurrence_receipts WHERE owner_key=${owner}`;
  else if (table === "recurrence_events")
    rows =
      await sql`SELECT count(*)::int AS count FROM recurrence_events WHERE owner_key=${owner}`;
  else fail("unsupported_table", `unsupported restore table ${table}`);
  if (Number(rows[0]?.count) !== 0)
    fail("destination_not_empty", `destination contains ${table} rows`);
}

async function verifySchema(tx) {
  const migrations = await tx`SELECT id FROM schema_migrations ORDER BY id`;
  const ids = new Set(migrations.map((row) => String(row.id)));
  for (const migration of [
    "0023_workspace_templates",
    "0027_portfolio",
    RECURRENCE_MIGRATION,
  ]) {
    if (!ids.has(migration))
      fail("recurrence_schema_required", `destination is missing ${migration}`);
  }
  const required = [
    "content_items",
    "project_events",
    "quest_events",
    "project_library_items",
    "quest_library_items",
    "recurrences",
    "recurrence_occurrences",
    "recurrence_receipts",
    "recurrence_events",
  ];
  for (const table of required) {
    const rows = await tx`SELECT to_regclass(${`public.${table}`}) AS name`;
    if (!rows[0]?.name)
      fail("recurrence_schema_required", `destination is missing ${table}`);
  }
  if (ids.has(GALLERY_MIGRATION)) {
    const rows =
      await tx`SELECT to_regclass('public.content_item_gallery_occurrences') AS name`;
    if (!rows[0]?.name)
      fail(
        "gallery_schema_incomplete",
        "destination gallery schema is incomplete",
      );
  }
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
         ${rootRecord.createdAt},${rootRecord.updatedAt})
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
           ${row.position},${row.version},${row.createdAt},${row.updatedAt})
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
       ${row.version},${row.createdAt},${row.updatedAt})
  `;
}

function templateRootsAndChildren(records) {
  return records
    .filter((row) => row.type === "template_root")
    .map((root) => ({
      root,
      children: records.filter(
        (row) =>
          row.type === "template_child" &&
          row.record.rootTemplateId === root.record.id &&
          row.record.rootTemplateVersion === root.record.version,
      ),
    }));
}

function templateForOccurrence(records, occurrence, recurrence) {
  const event = records
    .filter(
      (row) =>
        row.type === "recurrence_event" &&
        row.record.occurrenceId === occurrence.id,
    )
    .sort((left, right) =>
      left.record.createdAt.localeCompare(right.record.createdAt),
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

async function insertWorkspace(tx, occurrence, recurrence, templateEntry) {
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
         ${project.lastDecision},${project.nextAction},${project.checkpointAt},
         ${project.createdAt},${project.updatedAt},${project.version},
         ${project.priority ?? 0},${project.targetStartDate},${project.targetEndDate},
         ${recurrence.id},${occurrence.occurrenceKey},${occurrence.generatedProjectRequestId},
         ${recurrence.templateId},'project',${recurrence.templateVersion})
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
         ${row.sourceItemId},${row.createdAt},${row.updatedAt},${row.version},
         ${row.parentQuestId},${row.milestoneId},${row.priority ?? 0},
         ${row.targetStartDate},${row.targetEndDate},
         ${recurrence.id},${occurrence.occurrenceKey},
         ${row.requestId},
         ${sourceTemplateId},'quest',${sourceTemplateVersion})
    `;
  }
  for (const event of workspace.projectEvents ?? []) {
    await tx`
      INSERT INTO project_events
        (id,owner_key,project_id,event_type,payload,created_at)
      VALUES
        (${event.id},${recurrence.ownerKey},${event.projectId},${event.eventType},
         ${event.payload}::jsonb,${event.createdAt})
    `;
  }
  for (const event of workspace.questEvents ?? []) {
    await tx`
      INSERT INTO quest_events
        (id,owner_key,quest_id,sequence,event_type,payload,request_id,created_at)
      VALUES
        (${event.id},${recurrence.ownerKey},${event.questId},${event.sequence},
         ${event.eventType},${event.payload}::jsonb,
         ${event.requestId},${event.createdAt})
    `;
  }
  for (const link of workspace.sourceLinks ?? []) {
    if (link.targetType === "project") {
      await tx`
        INSERT INTO project_library_items (project_id,item_id,created_at)
        VALUES (${link.targetId},${link.itemId},${link.createdAt})
      `;
    } else if (link.targetType === "quest") {
      await tx`
        INSERT INTO quest_library_items (quest_id,item_id,created_at)
        VALUES (${link.targetId},${link.itemId},${link.createdAt})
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
         ${row.createdAt})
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
        (id,owner_key,request_id,kind,title,body,original_url,user_comment,
         original_body,original_user_comment,status,captured_at,archived_at,
         created_at,updated_at,version,tags)
      VALUES
        (${item.id},'local',${item.requestId},${item.kind},${item.title},${item.body},
         ${item.originalUrl},${item.userComment},${item.originalBody},
         ${item.originalUserComment},${item.status},${item.capturedAt},
         ${item.archivedAt},${item.createdAt},${item.updatedAt},${item.version},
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
        (${target.id},${target.ownerKey},${target.requestId},${target.name},${target.description},
         ${target.state},${target.archivedFromState},${target.lastDecision},${target.nextAction},
        ${target.checkpointAt},${target.createdAt},${target.updatedAt},${target.version},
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
       ${recurrence.createdAt},${recurrence.updatedAt})
  `;
  for (const wrapper of records.filter(
    (row) => row.type === "recurrence_occurrence",
  )) {
    const row = wrapper.record;
    await insertWorkspace(
      tx,
      row,
      recurrence,
      templateForOccurrence(records, row, recurrence),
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
         ${row.createdAt},${row.updatedAt})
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
         ${row.createdAt})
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
         ${row.details}::jsonb,${row.createdAt})
    `;
  }
}

export async function restoreRecurrenceBundle({ sandbox, bundleDirectory }) {
  const { requireRestoreSandboxCapability } =
    await import("../tests/disposable-database.mjs");
  const state = requireRestoreSandboxCapability(sandbox);
  const bundle = await validateRecurrenceBundle(bundleDirectory);
  return state.begin(async (tx) => {
    const database = await tx`SELECT current_database() AS name`;
    if (String(database[0]?.name) !== state.name)
      fail(
        "disposable_attestation_failed",
        "restore database identity mismatch",
      );
    const attestation = await tx`
      SELECT nonce FROM momentum_restore_attestation
      WHERE nonce=${state.nonce}
    `;
    if (attestation.length !== 1)
      fail(
        "disposable_attestation_failed",
        "restore connection attestation is missing",
      );
    await tx`
      SELECT pg_advisory_xact_lock(
        hashtextextended(${`momentum:m13:recurrence-restore:${bundle.manifest.recurrenceId}`}, 0)
      )
    `;
    await verifySchema(tx);
    const existing = await tx`
      SELECT id FROM recurrences
      WHERE owner_key=${bundle.manifest.ownerKey} AND id=${bundle.manifest.recurrenceId}
    `;
    if (existing.length) {
      // The advisory lock serializes duplicate delivery. Read the committed
      // closure after taking it so the second delivery can return a replay
      // instead of observing a transient empty destination and failing.
      const current = await readRecurrenceProfileFromDatabase(
        { begin: async (...args) => args.at(-1)(tx) },
        {
          ownerKey: bundle.manifest.ownerKey,
          recurrenceId: bundle.manifest.recurrenceId,
        },
      );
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
    for (const table of [
      "project_templates",
      "quest_templates",
      "template_apply_receipts",
      "recurrences",
      "recurrence_occurrences",
      "recurrence_receipts",
      "recurrence_events",
    ])
      await ensureEmpty(tx, table);
    await restoreProfile(tx, bundle.profile);
    return {
      restored: true,
      recurrenceId: bundle.manifest.recurrenceId,
      recordCount: bundle.manifest.recordCount,
      recordsSha256: bundle.manifest.recordsSha256,
    };
  });
}

export async function exportRecurrenceBundle({
  sql,
  recurrenceId,
  outputDirectory,
  generatedAt,
}) {
  uuid(recurrenceId, "recurrence id");
  const profile = await readRecurrenceProfileFromDatabase(sql, {
    recurrenceId,
  });
  const bundle = buildRecurrenceBundle(profile, { generatedAt });
  const root = resolve(outputDirectory);
  const exportRoot = resolve(root, "..");
  await mkdir(exportRoot, { recursive: true, mode: 0o700 });
  const { assertOwnerExportPrerequisites, publishNoReplace } =
    await import("./m20-project-export-publish.mjs");
  const target = await assertOwnerExportPrerequisites({
    exportRoot,
    assetRoot: exportRoot,
    out: root,
  });
  const staging = join(exportRoot, `.m13-stage-${randomUUID()}`);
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

function cliValue(args, flag) {
  const index = args.indexOf(flag);
  return index === -1 ? null : (args[index + 1] ?? null);
}

async function runCli(args) {
  const command = args[0];
  const recurrenceId = cliValue(args, "--recurrence");
  const directory = cliValue(args, "--input") ?? cliValue(args, "--output");
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) fail("database_url_required", "DATABASE_URL is required");
  if (!directory) fail("directory_required", "--input or --output is required");
  if (command === "restore")
    fail(
      "sandbox_required",
      "restore must be invoked through the factory-attested disposable restore API",
    );
  if (command === "export" && !recurrenceId)
    fail("recurrence_required", "export requires --recurrence <uuid>");
  const { default: postgres } = await import("postgres");
  const sql = postgres(databaseUrl, { max: 1 });
  try {
    const result =
      command === "export"
        ? await exportRecurrenceBundle({
            sql,
            recurrenceId,
            outputDirectory: directory,
            generatedAt:
              cliValue(args, "--generated-at") ?? new Date().toISOString(),
          })
        : fail("unsupported_command", "command must be export");
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  runCli(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
