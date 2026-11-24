import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import postgres from "postgres";
import { canonicalJson } from "./m20-canonical-json.mjs";
import { copyFileVerified } from "./m20-export.mjs";
import { assertOwnerExportPrerequisites, copyPublishedAsset, publishNoReplace } from "./m20-project-export-publish.mjs";
import { requireRestoreSandboxCapability } from "./m20-disposable-destination.mjs";
import { readSelectedPeopleProfile } from "./m25-people-profile-read.mjs";

import {
  PEOPLE_PROFILE_ID,
  PEOPLE_PROFILE_RECORD_TYPES,
  peopleRecoveryRestorePlan,
  peopleRecoverySelection,
  validatePeopleProfile,
} from "./m25-people-profile.mjs";

export const PEOPLE_BUNDLE_FORMAT = "momentum-people-recovery";
export const PEOPLE_BUNDLE_VERSION = 1;

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

function recordsBytes(records) {
  return Buffer.from(`${records.map((row) => canonicalJson(row)).join("\n")}\n`, "utf8");
}

function bundleAttachments(records) {
  return records.filter((row) => row.type === "attachment").map(({ record }) => {
    const sha256 = String(record.checksumSha256 ?? record.sha256 ?? "").toLowerCase();
    const size = Number(record.byteSize ?? record.size);
    if (!/^[a-f0-9]{64}$/.test(sha256) || !Number.isSafeInteger(size) || size < 0)
      fail("invalid_attachment", "People attachment metadata is invalid");
    return { sha256, size, path: `attachments/${sha256.slice(0, 2)}/${sha256}` };
  }).sort((a, b) => a.sha256.localeCompare(b.sha256));
}

export class PeopleProfileRestoreError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "PeopleProfileRestoreError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new PeopleProfileRestoreError(code, message);
}

export async function publishPeopleProfileBundle({
  profile,
  assets = [],
  exportRoot,
  output,
  assetRoot,
  generatedAt = new Date().toISOString(),
  sourceMigrations = [],
}) {
  validatePeopleProfile(profile);
  const paths = await assertOwnerExportPrerequisites({ exportRoot, out: output, assetRoot });
  const bytes = recordsBytes(profile.records);
  const attachments = bundleAttachments(profile.records).map((attachment) => {
    const verified = assets.find((asset) => (asset.checksumSha256 ?? asset.sha256) === attachment.sha256);
    if (assets.length && !verified) fail("invalid_attachment", "People graph asset is missing from the verified asset set");
    return verified ? { ...attachment, detectedMediaType: verified.detectedMediaType } : attachment;
  });
  const manifest = {
    format: PEOPLE_BUNDLE_FORMAT,
    schemaVersion: PEOPLE_BUNDLE_VERSION,
    profileId: PEOPLE_PROFILE_ID,
    profileVersion: profile.profile.version,
    profile: profile.profile,
    generatedAt,
    sourceMigrations,
    recordCounts: Object.fromEntries(PEOPLE_PROFILE_RECORD_TYPES.map((type) => [type, profile.records.filter((row) => row.type === type).length])),
    recordsSha256: digest(bytes),
    attachments,
  };
  const stage = join(dirname(paths.out), `.m25-people-${randomUUID()}`);
  await mkdir(join(stage, "attachments"), { recursive: true, mode: 0o700 });
  try {
    await writeFile(join(stage, "records.jsonl"), bytes, { flag: "wx", mode: 0o600 });
    await writeFile(join(stage, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    const copied = new Set();
    for (const attachment of attachments) {
      if (copied.has(attachment.sha256)) continue;
      copied.add(attachment.sha256);
      const target = join(stage, attachment.path);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await copyPublishedAsset(paths.assetRoot, { ...attachment, path: attachment.path }, target);
    }
    await readPeopleProfileBundle(stage);
    await publishNoReplace(stage, paths.out);
    return { mode: "exported", profileId: PEOPLE_PROFILE_ID, recordsSha256: manifest.recordsSha256, recordCounts: manifest.recordCounts };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

/** Read only the named profile; no database or asset writes occur here. */
export async function readPeopleProfileBundle(bundlePath) {
  if (typeof bundlePath !== "string" || !isAbsolute(bundlePath))
    fail("invalid_bundle_path", "People bundle must be an absolute path");
  const root = resolve(bundlePath);
  const metadata = await stat(root).catch(() => null);
  if (!metadata) fail("missing_bundle", "People bundle does not exist");
  let payload;
  let manifest;
  if (metadata.isDirectory()) {
    const entries = new Set(await readdir(root));
    if (entries.has("bundle.json"))
      payload = JSON.parse(await readFile(join(root, "bundle.json"), "utf8"));
    else if (entries.has("manifest.json") && entries.has("records.jsonl")) {
      manifest = JSON.parse(await readFile(join(root, "manifest.json"), "utf8"));
      const lines = (await readFile(join(root, "records.jsonl"), "utf8"))
        .split("\n").filter(Boolean).map((line) => JSON.parse(line));
      payload = { profile: manifest.profile, records: lines, recordsSha256: manifest.recordsSha256 };
    } else fail("invalid_bundle", "People bundle requires bundle.json or manifest.json and records.jsonl");
  } else payload = JSON.parse(await readFile(root, "utf8"));
  try {
    const validated = validatePeopleProfile(payload);
    if (metadata.isDirectory() && manifest) {
      const expected = new Set((manifest.attachments ?? []).map(({ sha256 }) => sha256));
      const attachmentRoot = join(root, "attachments");
      const names = new Set();
      for (const shard of await readdir(attachmentRoot)) {
        for (const name of await readdir(join(attachmentRoot, shard))) names.add(name);
      }
      if (names.size !== expected.size || [...names].some((name) => !expected.has(name)))
        fail("invalid_attachment", "People bundle attachments do not match its manifest");
      for (const attachment of manifest.attachments ?? []) {
        const bytes = await readFile(join(attachmentRoot, attachment.sha256.slice(0, 2), attachment.sha256));
        if (bytes.length !== attachment.size || digest(bytes) !== attachment.sha256)
          fail("invalid_attachment", "People attachment bytes failed checksum validation");
      }
    }
    return validated;
  } catch (error) {
    if (error?.code) throw error;
    fail("invalid_bundle", "People bundle failed validation");
  }
}

/**
 * Validate first, then hand the caller a deterministic restore plan. The
 * caller owns the named disposable destination and transaction; this module
 * deliberately never guesses a destination or performs external writes.
 */
export async function preparePeopleProfileRestore(bundlePath) {
  const bundle = await readPeopleProfileBundle(bundlePath);
  return { ...peopleRecoveryRestorePlan(bundle), recordsSha256: bundle.recordsSha256 };
}

export async function exportPeopleProfileFromDatabase({
  selectionFile,
  exportRoot,
  output,
  assetRoot,
  databaseUrl = process.env.DATABASE_URL,
}) {
  if (!isAbsolute(selectionFile)) fail("invalid_selection_path", "People selection file must be absolute");
  const selection = peopleRecoverySelection(JSON.parse(await readFile(selectionFile, "utf8")));
  if (typeof databaseUrl !== "string" || !databaseUrl.trim()) fail("missing_database", "People export requires DATABASE_URL");
  const sql = postgres(databaseUrl, { prepare: false, max: 1, connect_timeout: 5 });
  try {
    const reader = await import("./m25-people-profile-read.mjs");
    const graph = reader.readSelectedPeopleGraph
      ? await reader.readSelectedPeopleGraph(sql, selection.personIds, { includePrivateContacts: selection.includePrivateContacts })
      : { bundle: await readSelectedPeopleProfile(sql, selection.personIds, { includePrivateContacts: selection.includePrivateContacts }), assets: [] };
    const sourceMigrations = await sql`SELECT id FROM schema_migrations ORDER BY id`.then((rows) => rows.map(({ id }) => id));
    return publishPeopleProfileBundle({ profile: graph.bundle ?? graph, assets: graph.assets ?? [], exportRoot, output, assetRoot, sourceMigrations });
  } finally {
    await sql.end({ timeout: 5 });
  }
}

export async function runPeopleProfileExportCli(argv = process.argv.slice(2)) {
  const values = new Map();
  const allowed = ["--people", "--selection", "--export-root", "--out", "--asset-root"];
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!allowed.includes(key) || values.has(key)) fail("invalid_arguments", "People export arguments are not recognized or duplicated");
    if (key === "--people") values.set(key, true);
    else {
      const value = argv[++index];
      if (!value || value.startsWith("--")) fail("invalid_arguments", `${key} requires a value`);
      values.set(key, value);
    }
  }
  for (const key of ["--selection", "--export-root", "--out", "--asset-root"])
    if (!values.has(key)) fail("invalid_arguments", `${key} is required for People export`);
  if (!values.has("--people")) fail("invalid_arguments", "People export requires --people");
  return exportPeopleProfileFromDatabase({ selectionFile: values.get("--selection"), exportRoot: values.get("--export-root"), output: values.get("--out"), assetRoot: values.get("--asset-root") });
}

function json(value) {
  return JSON.stringify(value ?? null);
}

async function insertPeopleRow(tx, row) {
  const r = row.record;
  switch (row.type) {
    case "person":
      return tx`INSERT INTO people (id,owner_key,request_id,display_name,normalized_display_name,organization,contact_channels,notes,version,created_at,updated_at)
        VALUES (${r.id},'local',${r.requestId},${r.displayName},${r.normalizedDisplayName},${r.organization},${tx.json(r.contactChannels)},${r.notes},${r.version},${r.createdAt}::text::timestamptz,${r.updatedAt}::text::timestamptz)`;
    case "person_alias":
      return tx`INSERT INTO person_aliases (id,owner_key,person_id,alias,normalized_alias,source_item_id,source_item_version,created_at)
        VALUES (${r.id},'local',${r.personId},${r.alias},${r.normalizedAlias},${r.sourceItemId},${r.sourceItemVersion},${r.createdAt}::text::timestamptz)`;
    case "person_field_source":
      return tx`INSERT INTO person_field_sources (id,owner_key,person_id,field_name,field_key,source_item_id,source_item_version,source_locator,created_at)
        VALUES (${r.id},'local',${r.personId},${r.fieldName},${r.fieldKey},${r.sourceItemId},${r.sourceItemVersion},${r.sourceLocator},${r.createdAt}::text::timestamptz)`;
    case "person_version":
      return tx`INSERT INTO person_versions (id,owner_key,person_id,version,display_name,normalized_display_name,organization,contact_channels,notes,aliases,recorded_at)
        VALUES (${r.id},'local',${r.personId},${r.version},${r.displayName},${r.normalizedDisplayName},${r.organization},${tx.json(r.contactChannels)},${r.notes},${tx.json(r.aliases)},${r.recordedAt}::text::timestamptz)`;
    case "person_merge_candidate":
      return tx`INSERT INTO person_merge_candidates (id,owner_key,left_person_id,right_person_id,evidence,status,version,decided_at,created_at,updated_at)
        VALUES (${r.id},'local',${r.leftPersonId},${r.rightPersonId},${tx.json(r.evidence)},${r.status},${r.version},${r.decidedAt}::text::timestamptz,${r.createdAt}::text::timestamptz,${r.updatedAt}::text::timestamptz)`;
    case "person_identity_decision":
      return tx`INSERT INTO person_identity_decisions (id,owner_key,candidate_id,request_id,from_status,to_status,candidate_version,decided_at)
        VALUES (${r.id},'local',${r.candidateId},${r.requestId},${r.fromStatus},${r.toStatus},${r.candidateVersion},${r.decidedAt}::text::timestamptz)`;
    case "person_interaction":
      return tx`INSERT INTO person_interactions (id,owner_key,request_id,request_payload_hash,person_id,occurred_at,summary,channel,follow_up_on,follow_up_status,follow_up_snoozed_until,follow_up_completed_at,source_item_id,source_item_version,version,created_at,updated_at)
        VALUES (${r.id},'local',${r.requestId},${r.requestPayloadHash},${r.personId},${r.occurredAt}::text::timestamptz,${r.summary},${r.channel},${r.followUpOn},${r.followUpStatus},${r.followUpSnoozedUntil},${r.followUpCompletedAt}::text::timestamptz,${r.sourceItemId},${r.sourceItemVersion},${r.version},${r.createdAt}::text::timestamptz,${r.updatedAt}::text::timestamptz)`;
    case "person_interaction_version":
      return tx`INSERT INTO person_interaction_versions (id,owner_key,interaction_id,version,occurred_at,summary,channel,follow_up_on,follow_up_status,follow_up_snoozed_until,follow_up_completed_at,source_item_id,source_item_version,recorded_at)
        VALUES (${r.id},'local',${r.interactionId},${r.version},${r.occurredAt}::text::timestamptz,${r.summary},${r.channel},${r.followUpOn},${r.followUpStatus},${r.followUpSnoozedUntil},${r.followUpCompletedAt}::text::timestamptz,${r.sourceItemId},${r.sourceItemVersion},${r.recordedAt}::text::timestamptz)`;
    case "person_interaction_source":
      return tx`INSERT INTO person_interaction_sources (id,owner_key,interaction_id,field_name,field_key,source_item_id,source_item_version,source_locator,import_batch_key,recorded_at)
        VALUES (${r.id},'local',${r.interactionId},${r.fieldName},${r.fieldKey},${r.sourceItemId},${r.sourceItemVersion},${r.sourceLocator},${r.importBatchKey},${r.recordedAt}::text::timestamptz)`;
    case "person_relationship":
      return tx`INSERT INTO person_relationships (id,owner_key,request_id,person_id,library_item_id,project_id,quest_id,version,removed_at,removed_request_id,created_at,updated_at)
        VALUES (${r.id},'local',${r.requestId},${r.personId},${r.libraryItemId},${r.projectId},${r.questId},${r.version},${r.removedAt}::text::timestamptz,${r.removedRequestId},${r.createdAt}::text::timestamptz,${r.updatedAt}::text::timestamptz)`;
    case "person_relationship_removal":
      return tx`INSERT INTO person_relationship_removals (id,owner_key,relationship_id,relationship_version,request_id,removed_at)
        VALUES (${r.id},'local',${r.relationshipId},${r.relationshipVersion},${r.requestId},${r.removedAt}::text::timestamptz)`;
    case "person_follow_up_action":
      return tx`INSERT INTO person_follow_up_actions (id,owner_key,person_id,interaction_id,request_id,action,expected_version,expected_follow_up_on,expected_snoozed_until,requested_follow_up_on,requested_snoozed_until,resulting_version,from_status,to_status,from_follow_up_on,to_follow_up_on,snoozed_until,payload_hash,result_checksum,result_created_at,result_updated_at,calendar_on,recorded_at)
        VALUES (${r.id},'local',${r.personId},${r.interactionId},${r.requestId},${r.action},${r.expectedVersion},${r.expectedFollowUpOn},${r.expectedSnoozedUntil},${r.requestedFollowUpOn},${r.requestedSnoozedUntil},${r.resultingVersion},${r.fromStatus},${r.toStatus},${r.fromFollowUpOn},${r.toFollowUpOn},${r.snoozedUntil},${r.payloadHash},${r.resultChecksum},${r.resultCreatedAt}::text::timestamptz,${r.resultUpdatedAt}::text::timestamptz,${r.calendarOn},${r.recordedAt}::text::timestamptz)`;
    case "content_item":
      return tx`INSERT INTO content_items(id,owner_key,request_id,kind,title,body,original_url,user_comment,original_body,original_user_comment,tags,status,captured_at,archived_at,created_at,updated_at,version)
        VALUES(${r.id},'local',${r.requestId},${r.kind},${r.title},${r.body},${r.originalUrl},${r.userComment},${r.originalBody},${r.originalUserComment},${r.tags},${r.status},${r.capturedAt}::text::timestamptz,${r.archivedAt}::text::timestamptz,${r.createdAt}::text::timestamptz,${r.updatedAt}::text::timestamptz,${r.version})`;
    case "project":
      return tx`INSERT INTO projects(id,owner_key,request_id,name,description,state,archived_from_state,last_decision,next_action,checkpoint_at,source_template_id,source_template_kind,source_template_version,priority,target_start_date,target_end_date,created_at,updated_at,version)
        VALUES(${r.id},'local',${r.requestId},${r.name},${r.description},${r.state},${r.archivedFromState},${r.lastDecision},${r.nextAction},${r.checkpointAt}::text::timestamptz,${r.sourceTemplateId},${r.sourceTemplateKind},${r.sourceTemplateVersion},${r.priority ?? 0},${r.targetStartDate},${r.targetEndDate},${r.createdAt}::text::timestamptz,${r.updatedAt}::text::timestamptz,${r.version})`;
    case "milestone":
      return tx`INSERT INTO project_milestones(id,owner_key,request_id,project_id,title,position,completed_at,version)
        VALUES(${r.id},'local',${r.requestId},${r.projectId},${r.title},${r.position},${r.completedAt}::text::timestamptz,${r.version})`;
    case "quest":
      return tx`INSERT INTO quests(id,owner_key,request_id,project_id,title,notes,estimate_minutes,status,blocked_reason,created_at,updated_at,version,source_item_id,parent_quest_id,milestone_id,source_template_id,source_template_kind,source_template_version,priority,target_start_date,target_end_date)
        VALUES(${r.id},'local',${r.requestId},${r.projectId},${r.title},${r.notes},${r.estimateMinutes},${r.status},${r.blockedReason},${r.createdAt}::text::timestamptz,${r.updatedAt}::text::timestamptz,${r.version},${r.sourceItemId},${r.parentQuestId},${r.milestoneId},${r.sourceTemplateId},${r.sourceTemplateKind},${r.sourceTemplateVersion},${r.priority ?? 0},${r.targetStartDate},${r.targetEndDate})`;
    case "note_relation":
      return tx`INSERT INTO note_relations(id,owner_key,request_id,caller_id,import_id,source_item_id,source_version,source_checksum,occurrence_locator,raw_target,raw_fragment,raw_label,relation_type,target_item_id,target_status,anchor_status,target_candidate_ids,relation_status,retired_at,created_at,updated_at,version)
        VALUES(${r.id},'local',${r.requestId},${r.callerId},${r.importId},${r.sourceItemId},${r.sourceVersion},${r.sourceChecksum},${r.occurrenceLocator},${r.rawTarget},${r.rawFragment},${r.rawLabel},${r.relationType},${r.targetItemId},${r.targetStatus},${r.anchorStatus},${r.targetCandidateIds},${r.relationStatus},${r.retiredAt}::text::timestamptz,${r.createdAt}::text::timestamptz,${r.updatedAt}::text::timestamptz,${r.version})`;
    case "attachment": {
      const source = r.sourceRefs?.find((ref) => ref.type === "content_item");
      if (!source) throw new Error("People attachment source is missing");
      return tx`INSERT INTO content_item_attachments(id,owner_key,content_item_id,source_key,original_reference,source_media_type,detected_media_type,checksum_sha256,byte_size,position,caption,version)
        VALUES(${r.id},'local',${source.id},${r.sourceKey},${r.originalReference},${r.sourceMediaType},${r.detectedMediaType},${r.checksumSha256},${r.byteSize},${r.position},${r.caption},${r.version ?? 1})`;
    }
    default:
      throw new Error(`unsupported People restore record type: ${row.type}`);
  }
}

async function provisionPeopleAssets(bundleDirectory, assetRoot, attachments) {
  if (!assetRoot || !attachments.length) return [];
  await mkdir(assetRoot, { recursive: true, mode: 0o700 });
  const created = [];
  for (const attachment of attachments) {
    const shard = join(assetRoot, attachment.sha256.slice(0, 2));
    await mkdir(shard, { recursive: true, mode: 0o700 });
    const destination = join(shard, attachment.sha256);
    const existing = await stat(destination).catch(() => null);
    if (existing) {
      const bytes = await readFile(destination);
      if (digest(bytes) !== attachment.sha256 || bytes.length !== attachment.size)
        fail("asset_conflict", "existing private asset bytes conflict with the People bundle");
      continue;
    }
    const staging = join(shard, `.m25-${attachment.sha256}-${randomUUID()}`);
    await copyFileVerified(join(bundleDirectory, attachment.path), staging, { expectedSha256: attachment.sha256, expectedSize: attachment.size, label: "People asset" });
    await rename(staging, destination);
    created.push(destination);
  }
  return created;
}

export async function restorePeopleProfileToDisposable({ sandbox, bundleDirectory, assetRoot }) {
  requireRestoreSandboxCapability(sandbox);
  const bundle = await readPeopleProfileBundle(bundleDirectory);
  const plan = peopleRecoveryRestorePlan(bundle);
  const state = requireRestoreSandboxCapability(sandbox);
  const createdAssets = await provisionPeopleAssets(bundleDirectory, assetRoot, bundleAttachments(bundle.records));
  try {
    return await state.begin(async (tx) => {
    await tx`SELECT set_config('momentum.follow_up_writer','m25_restore',true)`;
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('momentum:m25:people:restore',0))`;
    const [existing] = await tx`SELECT count(*)::int AS count FROM people WHERE owner_key='local'`;
    if (Number(existing.count) > 0) {
      const selected = plan.rows.filter((row) => row.type === "person").map((row) => row.record.id);
      const rows = await tx`SELECT to_jsonb(p) AS row FROM people p WHERE owner_key='local' ORDER BY id`;
      const camel = (row) => Object.fromEntries(Object.entries(row.row).map(([key, value]) => [key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase()), value]));
      const actual = rows.map(camel);
      const expected = plan.rows.filter((row) => row.type === "person").map((row) => row.record).sort((a, b) => a.id.localeCompare(b.id));
      if (actual.length === expected.length && actual.every((row, index) => canonicalJson(row) === canonicalJson(expected[index])))
        return { mode: "replay", profileId: PEOPLE_PROFILE_ID, recordsSha256: bundle.recordsSha256 };
      throw new Error("People restore destination contains conflicting records");
    }
    for (const row of plan.rows) await insertPeopleRow(tx, row);
    return { mode: "restored", profileId: PEOPLE_PROFILE_ID, recordsSha256: bundle.recordsSha256, restoredRecords: plan.rows.length };
    });
  } catch (error) {
    await Promise.all(createdAssets.map((path) => rm(path, { force: true })));
    throw error;
  }
}

export async function runPeopleProfileRestoreCli(argv = process.argv.slice(2)) {
  const allowed = new Set(["--people", "--restore-disposable", "--dry-run", "--bundle", "--asset-root"]);
  let bundle;
  let restore = false;
  let dryRun = false;
  let assetRoot;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!allowed.has(arg)) fail("invalid_arguments", "unrecognized People restore argument");
    if (arg === "--people") {
      // Marker only; the parent restore CLI routes by this flag.
      continue;
    }
    if (arg === "--dry-run") {
      if (dryRun) fail("invalid_arguments", "duplicate --dry-run");
      dryRun = true;
      continue;
    }
    if (arg === "--restore-disposable") {
      if (restore) fail("invalid_arguments", "duplicate --restore-disposable");
      restore = true;
    } else {
      if (arg === "--asset-root") {
        if (assetRoot) fail("invalid_arguments", "duplicate --asset-root");
        assetRoot = argv[++index];
        if (!assetRoot || assetRoot.startsWith("--")) fail("invalid_arguments", "--asset-root requires a value");
        continue;
      }
      if (bundle) fail("invalid_arguments", "duplicate --bundle");
      bundle = argv[++index];
      if (!bundle || bundle.startsWith("--")) fail("invalid_arguments", "--bundle requires a value");
    }
  }
  if ((!restore && !dryRun) || !bundle || (restore && dryRun)) fail("invalid_arguments", "use exactly one of --dry-run or --restore-disposable with --bundle <absolute-path>");
  if (dryRun) {
    const plan = await preparePeopleProfileRestore(bundle);
    return { mode: "dry-run", profile: plan.profile, recordOrder: plan.recordOrder, recordsSha256: plan.recordsSha256 };
  }
  if (!process.env.TEST_DATABASE_URL) fail("missing_database", "People disposable restore requires TEST_DATABASE_URL");
  const { createDisposableDestination } = await import("./m20-disposable-destination.mjs");
  const destination = await createDisposableDestination("momentum_m20_people_cli", { assetRoot });
  try {
    return await restorePeopleProfileToDisposable({ sandbox: destination.restoreSandbox, bundleDirectory: bundle, assetRoot: values.get("--asset-root") ?? destination.assetRoot });
  } finally {
    await destination.close();
  }
}

if (process.argv[1]?.endsWith("m25-people-profile-restore.mjs")) {
  runPeopleProfileRestoreCli()
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      console.error(JSON.stringify({ error: error?.code ?? "people_restore_failed" }));
      process.exitCode = 1;
    });
}
