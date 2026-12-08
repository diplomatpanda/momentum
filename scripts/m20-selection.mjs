import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import {
  assertConfinedDirectory,
  assertConfinedFile,
  assertSafeAncestors,
  assertSafeEntry,
  assertFreeBytes,
  copyFileVerified,
  streamFileDigest,
} from "./m20-export.mjs";
import {
  assertOwnerExportPrerequisites,
  copyPublishedAsset,
  publishNoReplace,
} from "./m20-project-export-publish.mjs";
import { canonicalJson } from "./m20-canonical-json.mjs";
import { readRelatedRecoveryGraph } from "./m20-profile-related.mjs";
import {
  COLLECTION_RECOVERY_PROFILE_ID,
  COLLECTION_RECOVERY_SCHEMA_VERSION,
  assertCollectionRecoveryRecords,
  assertCollectionSelection,
  collectionRecoveryRegistry,
} from "./m23-collection-recovery.mjs";
import {
  digestRecovery,
  exactRecoveryKeys,
  isRecoveryHash,
  makeRecoveryRegistry,
  normalizeRecoverySelection,
  readRecoveryGraph,
  recoveryCounts,
  validateRecoveryRecords,
} from "./m20-selection-contract.mjs";
import {
  ACCEPTED_IMPORT_PROFILE_ID,
  ACCEPTED_IMPORT_PROFILE_VERSION,
  acceptedImportProfileHashDescriptor,
  acceptedImportRegistry,
  acceptedImportSelection,
  validateAcceptedImportRecords,
} from "./m20-accepted-import-profile.mjs";
import { importProofs } from "./vault/import-runtime.mjs";

export const SELECTED_RECOVERY_FORMAT = "momentum-selected-recovery";
export const SELECTED_RECOVERY_PROFILE_ID = "momentum.selected-recovery";
export const SELECTED_RECOVERY_PROFILE_VERSION = 1;
export const MOVEMENT_REVIEW_RECOVERY_PROFILE_VERSION = 2;
const MAX_ASSET_BYTES = 512 * 1024 * 1024;
export const PEOPLE_FOLLOW_UP_MIGRATION = "0039_people_followups_privacy";
const PRE_PEOPLE_RECOVERY_MIGRATION = "0038_generated_collection_persistence";
const REVIEWED_IMPORT_MIGRATIONS = [
  "0040_import_operation_proofs",
  "0041_reviewed_vault_import",
];
export const MOVEMENT_REVIEW_MIGRATIONS = [
  "0042_movement_review",
  "0043_movement_review_assistant",
];
// Exact pre-0076 profile fingerprints. Each pair covers the normal profile
// and its older companion-harness variant, respectively.
const LEGACY_LIBRARY_PROFILE_HASHES = {
  workspace: [
    "da99691b2ec62ea0209ec4ebb4709d01f4cad7bd7d900fad8452e77b5d9af99e",
    "90fc986a2a3fc6f03e4424e41b2b351b12e7d122e6fe8353969df62b3fed3cac",
  ],
  collection: [
    "b2f576e71fe9b59fd64798cc92e97176325b6a4d04b98d639e637b5380570e75",
    "c9e6d9820634b197961b590f76db5b1b7cfe58e6c521b102e56cfdbfc8c3996a",
  ],
  movement: [
    "8b9fb78df77bd827320336c94988f83772fe14dcefe16019c72ccdb7396c92d1",
    "156d83642856d21f32ab24d83e7149e148c058c6c600e56e0a7852194dcada9d",
  ],
  movementCollection: [
    "ae791abebef3da3d0f2fbf7ae30d0dac79aeca50e445dce4225ce3bb471e4e19",
    "43e569eac2cfde15dc39c428ce77809cb09089fe5e463ff7f38cd72fbf766e79",
  ],
  acceptedImport: [
    "d910ccc1745db459842d279da9f831b76d7ce75a6b0ce333f64c2c9487e9df0e",
    "8f1870e7ccd37369c5b9ff9db674aa8b59b31f1b39eaa695aa030f2766a2c9dc",
  ],
};
const MAX_BUNDLE_BYTES = 64 * 1024 * 1024;
const migrationDirectory = fileURLToPath(
  new URL("../migrations", import.meta.url),
);

function profileDescriptor(profile) {
  return {
    table: profile.table,
    key: profile.key,
    fields: profile.fields,
    refs: profile.refs ?? [],
    children: profile.children ?? [],
    references: profile.references?.toString().replaceAll("\r\n", "\n") ?? null,
    validate: profile.validate?.toString().replaceAll("\r\n", "\n") ?? null,
  };
}

async function recoveryProfileGroups({
  movementReview = false,
  legacyCompanionHarness = false,
  includeHabits = false,
  includeRecurringTasks = false,
} = {}) {
  const [workspace, family, history, review] = await Promise.all([
    import("./m20-profile-workspace.mjs"),
    import("./m20-profile-families.mjs"),
    import("./m20-profile-history.mjs"),
    import("./m20-profile-review.mjs"),
  ]);
  const selectedWorkspaceProfiles = workspace.workspaceProfiles.filter((entry) => {
    if (["habits", "habit_check_ins"].includes(entry.table))
      return includeHabits;
    if (["quest_groups", "recurring_tasks", "recurring_task_occurrences"].includes(entry.table))
      return includeRecurringTasks;
    return true;
  });
  const workspaceProfiles = movementReview
    ? selectedWorkspaceProfiles.map((entry) =>
        entry.table === "content_items"
          ? {
              ...entry,
              children: [
                ...(entry.children ?? []),
                {
                  table: "movement_review_items",
                  columns: ["content_item_id"],
                  source: ["id"],
                },
              ],
            }
          : entry,
      )
    : selectedWorkspaceProfiles;
  const portableWorkspaceProfiles = legacyCompanionHarness
    ? workspaceProfiles.map((entry) =>
        entry.table === "agents"
          ? {
              ...entry,
              fields: Object.fromEntries(
                Object.entries(entry.fields).filter(
                  ([name]) => name !== "default_harness_id",
                ),
              ),
            }
          : entry,
      )
    : workspaceProfiles;
  const groups = [
    {
      id: workspace.WORKSPACE_PROFILE_ID,
      version: legacyCompanionHarness
        ? workspace.WORKSPACE_PROFILE_VERSION - 1
        : includeRecurringTasks
          ? workspace.RECURRING_TASK_WORKSPACE_PROFILE_VERSION
          : includeHabits
          ? workspace.HABIT_WORKSPACE_PROFILE_VERSION
          : workspace.WORKSPACE_PROFILE_VERSION,
      profiles: portableWorkspaceProfiles,
    },
    {
      id: family.FAMILY_PROFILE_ID,
      version: family.FAMILY_PROFILE_VERSION,
      profiles: family.familyProfiles,
    },
    {
      id: history.HISTORY_PROFILE_ID,
      version: history.HISTORY_PROFILE_VERSION,
      profiles: history.historyProfiles,
    },
  ];
  if (movementReview)
    groups.push({
      id: review.REVIEW_PROFILE_ID,
      version: review.REVIEW_PROFILE_VERSION,
      profiles: review.reviewProfiles,
    });
  return groups;
}

export async function recoveryProfileContract({
  collection = false,
  acceptedImport = false,
  movementReview = false,
  legacyCompanionHarness = false,
  includeHabits = false,
  includeRecurringTasks = false,
} = {}) {
  if (collection && acceptedImport)
    throw new Error(
      "collection and accepted import profiles cannot be combined",
    );
  if (acceptedImport && movementReview)
    throw new Error("accepted import cannot include Movement Review records");
  const groups = await recoveryProfileGroups({
    movementReview,
    legacyCompanionHarness,
    includeHabits,
    includeRecurringTasks,
  });
  const profiles = groups.flatMap(({ profiles }) => profiles);
  const legacyRegistry = makeRecoveryRegistry(profiles);
  if (acceptedImport) {
    const registry = acceptedImportRegistry(legacyRegistry);
    return {
      id: ACCEPTED_IMPORT_PROFILE_ID,
      version: ACCEPTED_IMPORT_PROFILE_VERSION,
      hash: digestRecovery(
        canonicalJson(acceptedImportProfileHashDescriptor(registry)),
      ),
      registry,
    };
  }
  const registry = legacyRegistry;
  if (collection) {
    const narrowed = collectionRecoveryRegistry(registry);
    return {
      id: COLLECTION_RECOVERY_PROFILE_ID,
      version: COLLECTION_RECOVERY_SCHEMA_VERSION,
      hash: digestRecovery(
        canonicalJson([...narrowed.values()].map(profileDescriptor)),
      ),
      registry: narrowed,
    };
  }
  const hash = digestRecovery(
    canonicalJson({
      id: SELECTED_RECOVERY_PROFILE_ID,
      version: movementReview
        ? MOVEMENT_REVIEW_RECOVERY_PROFILE_VERSION
        : SELECTED_RECOVERY_PROFILE_VERSION,
      groups: groups.map(({ id, version, profiles: entries }) => ({
        id,
        version,
        profiles: entries.map(profileDescriptor),
      })),
    }),
  );
  return {
    id: SELECTED_RECOVERY_PROFILE_ID,
    version: movementReview
      ? MOVEMENT_REVIEW_RECOVERY_PROFILE_VERSION
      : SELECTED_RECOVERY_PROFILE_VERSION,
    hash,
    registry,
  };
}

export async function recoveryRegistry(options) {
  return (await recoveryProfileContract(options)).registry;
}

function assertVaultProfile(records, selection, acceptedImport) {
  if (acceptedImport) {
    validateAcceptedImportRecords(records, selection);
  } else if (
    records.some(
      ({ type, data }) =>
        type === "import_batches" && data.source_kind === "vault-snapshot",
    )
  ) {
    throw new Error(
      "reviewed vault batches require the accepted vault recovery profile",
    );
  }
}

export function assertMovementReviewSelection(records, selection) {
  const optedIn = Boolean(selection.reviewItemIds || selection.reviewSourceIds);
  if (optedIn) return;
  const reachesReview = records.some(
    ({ type, data }) =>
      (type === "content_items" && data.kind === "Review") ||
      (type === "review_collections" && data.name === "Movement Review"),
  );
  if (reachesReview)
    throw new Error(
      "Movement Review records require reviewItemIds or reviewSourceIds in the selection file",
    );
}

export async function expectedMigrations() {
  return (await readdir(migrationDirectory))
    .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/.test(name))
    .sort()
    .map((name) => name.slice(0, -4));
}

export async function assertRecoveryMigrations(tx) {
  const rows = await tx`SELECT id FROM schema_migrations ORDER BY id`;
  const actual = rows.map(({ id }) => id);
  if (canonicalJson(actual) !== canonicalJson(await expectedMigrations()))
    throw new Error(
      "database migration ledger does not match this recovery package",
    );
  return actual;
}

export async function supportsBundleMigrations(source) {
  const expected = await expectedMigrations();
  if (canonicalJson(source) === canonicalJson(expected)) return true;
  // Each of these additive releases can restore a bundle at the preceding boundary.
  for (const migration of [
    "0059_workflow_prompt_catalog",
    "0060_native_source_provenance",
    "0061_scratch_conversion_undo",
    "0062_product_workflows",
    "0063_workflow_prompt_extensions",
    "0064_m17_live_scope_compatibility",
    "0065_offline_sync",
    "0066_image_storage_representations",
    "0067_attachment_upload_sessions",
    "0068_offline_operation_receipts",
    "0069_attachment_upload_wire_identity",
    "0070_m17_scope_restore_qualification",
    "0071_offline_restore_generation",
    "0072_scratch_task_receipt_provenance",
    "0073_crew_profiles_assets",
    "0074_generalist_run_identity",
    "0075_generalist_prompt",
    "0076_retire_library_metadata",
    "0077_workspace_assistant",
    "0078_sunday_week_boundary",
    "0079_habits",
    "0080_recurring_tasks",
  ]) {
    const index = expected.indexOf(migration);
    if (
      index >= 0 &&
      canonicalJson(source) === canonicalJson(expected.slice(0, index))
    )
      return true;
  }
  // The companion harness preference is additive. Bundles exported before
  // 0056 remain restorable; the destination migration supplies the Go default
  // for companions that have no recorded preference.
  if (isPreCompanionHarnessMigrationSet(source, expected)) return true;
  // Editable assignment prompts are configuration-only. A bundle recorded
  // before 0057 remains valid and keeps the destination's saved configuration.
  if (isPreAgentPromptsMigrationSet(source, expected)) return true;
  if (isPreNoteRelationResolutionsMigrationSet(source, expected)) return true;
  // The task/quest migration suffix is additive to the portable recovery
  // contract. A bundle written before it remains valid against a newer
  // database after the destination has applied the suffix.
  const taskMigration = expected.indexOf("0045_task_prerequisites");
  const compatible =
    taskMigration !== -1
      ? expected.slice(0, taskMigration)
      : expected.at(-1) === "0044_project_resume_intent"
        ? expected.slice(0, -1)
        : expected;
  if (canonicalJson(source) === canonicalJson(compatible)) return true;
  const resumeIndex = compatible.indexOf("0044_project_resume_intent");
  const reviewedCompatible =
    resumeIndex === -1 ? compatible : compatible.slice(0, resumeIndex);
  if (canonicalJson(source) === canonicalJson(reviewedCompatible)) return true;
  const movementStart = reviewedCompatible.indexOf(
    MOVEMENT_REVIEW_MIGRATIONS[0],
  );
  const preMovement =
    movementStart !== -1 &&
    reviewedCompatible
      .slice(movementStart)
      .every((id, index) => id === MOVEMENT_REVIEW_MIGRATIONS[index])
      ? reviewedCompatible.slice(0, movementStart)
      : expected;
  if (canonicalJson(source) === canonicalJson(preMovement)) return true;
  // Explicitly recognize the pre-import ledgers. Both releases used the same
  // legacy contracts. The selected restore still verifies its target ledger.
  const importStart = expected.indexOf(REVIEWED_IMPORT_MIGRATIONS[0]);
  const prior = importStart !== -1 ? expected.slice(0, importStart) : expected;
  return (
    prior.at(-1) === PEOPLE_FOLLOW_UP_MIGRATION &&
    prior.at(-2) === PRE_PEOPLE_RECOVERY_MIGRATION &&
    (canonicalJson(source) === canonicalJson(prior) ||
      canonicalJson(source) === canonicalJson(prior.slice(0, -1)))
  );
}

export async function isPreMovementMigrationSet(source) {
  const expected = await expectedMigrations();
  const movementStart = expected.indexOf(MOVEMENT_REVIEW_MIGRATIONS[0]);
  return (
    movementStart !== -1 &&
    canonicalJson(source) === canonicalJson(expected.slice(0, movementStart))
  );
}

function isPreCompanionHarnessMigrationSet(source, expected) {
  const companionHarnessIndex = expected.indexOf(
    "0056_companion_default_harness",
  );
  return (
    companionHarnessIndex !== -1 &&
    canonicalJson(source) ===
      canonicalJson(expected.slice(0, companionHarnessIndex))
  );
}

function isPreAgentPromptsMigrationSet(source, expected) {
  const promptIndex = expected.indexOf("0057_agent_prompts");
  return (
    promptIndex !== -1 &&
    canonicalJson(source) === canonicalJson(expected.slice(0, promptIndex))
  );
}

function isPreNoteRelationResolutionsMigrationSet(source, expected) {
  const index = expected.indexOf("0058_note_relation_resolutions");
  return (
    index !== -1 &&
    canonicalJson(source) === canonicalJson(expected.slice(0, index))
  );
}

async function assertLegacyPeopleRecoveryScope(tx, records, migrations) {
  if (!migrations.includes(PEOPLE_FOLLOW_UP_MIGRATION)) return;
  const interactionIds = records
    .filter(({ type }) => type === "person_interactions")
    .map(({ data }) => data.id);
  if (!interactionIds.length) return;
  const [unsupported] = await tx`
    SELECT 1 FROM person_follow_up_actions
    WHERE interaction_id = ANY(${interactionIds}::uuid[])
    UNION ALL
    SELECT 1 FROM person_interactions
    WHERE id = ANY(${interactionIds}::uuid[])
      AND follow_up_status <> CASE WHEN follow_up_on IS NULL THEN 'none' ELSE 'pending' END
    UNION ALL
    SELECT 1 FROM person_interaction_versions
    WHERE interaction_id = ANY(${interactionIds}::uuid[])
      AND follow_up_status <> CASE WHEN follow_up_on IS NULL THEN 'none' ELSE 'pending' END
    LIMIT 1
  `;
  if (unsupported)
    throw new Error(
      "selected interaction has follow-up history; export using the People recovery profile",
    );
}

function bytesForRecords(records) {
  return Buffer.from(records.map(canonicalJson).join("\n") + "\n", "utf8");
}

function attachmentsFor(records) {
  return records
    .filter(({ type }) => type === "content_asset_blobs")
    .map(({ data }) => {
      const size = Number(data.byte_size);
      const sha256 = data.checksum_sha256;
      if (
        data.state !== "published" ||
        !isRecoveryHash(sha256) ||
        !Number.isSafeInteger(size) ||
        size < 0 ||
        size > MAX_ASSET_BYTES
      )
        throw new Error("selection contains an unsupported published asset");
      return { path: "attachments/" + sha256, sha256, size };
    })
    .sort((a, b) => a.sha256.localeCompare(b.sha256));
}

async function readBounded(path, limit) {
  const stat = await assertSafeEntry(path);
  if (stat.size > limit)
    throw new Error("recovery file exceeds its byte limit");
  const buffer = await readFile(path);
  if (buffer.length > limit)
    throw new Error("recovery file exceeds its byte limit");
  return buffer;
}

function jsonFrom(buffer) {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer));
}

export async function readRecoveryManifestFormat(bundleDirectory) {
  const root = resolve(bundleDirectory);
  await assertSafeAncestors(root);
  await assertSafeEntry(root, { directory: true });
  return jsonFrom(await readBounded(join(root, "manifest.json"), 1_048_576))
    ?.format;
}

function exactNames(actual, expected, label) {
  if (canonicalJson([...actual].sort()) !== canonicalJson([...expected].sort()))
    throw new Error(label + " contains missing or unlisted paths");
}

export async function verifyBundledAsset(root, attachment) {
  const path = join(root, attachment.path);
  await assertConfinedFile(root, path);
  await streamFileDigest(path, {
    expectedSha256: attachment.sha256,
    expectedSize: attachment.size,
    maxBytes: attachment.size,
    label: "recovery attachment",
  });
}

export async function copyBundledAsset(root, attachment, destination) {
  const path = join(root, attachment.path);
  await assertConfinedFile(root, path);
  return copyFileVerified(path, destination, {
    expectedSha256: attachment.sha256,
    expectedSize: attachment.size,
    label: "recovery attachment",
  });
}

function summary(mode, manifest) {
  return {
    mode,
    recordCounts: manifest.recordCounts,
    recordsSha256: manifest.recordsSha256,
  };
}

function stripRetiredLibraryMetadata(value) {
  if (Array.isArray(value)) return value.map(stripRetiredLibraryMetadata);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([key]) =>
          ![
            "context",
            "userComment",
            "originalUserComment",
            "reviewStage",
            "reviewPriority",
            "user_comment",
            "original_user_comment",
            "review_stage",
            "review_priority",
            "generated_definition",
            "generated_filter_fingerprint",
            "generated_source_evidence",
            "generated_source_evidence_checksum",
            "generated_preview_fingerprint",
            "generated_refreshed_at",
          ].includes(key),
      )
      .map(([key, child]) => [key, stripRetiredLibraryMetadata(child)]),
  );
}

function normalizeLegacyRecoveryRecords(records, legacyCompanionHarness) {
  return records.map((row) => {
    let data = row.data;
    if (row.type === "content_items") data = stripRetiredLibraryMetadata(data);
    if (row.type === "agent_runs" && data.run_kind === "library_enrichment") {
      const scope = data.scope;
      if (scope && Object.hasOwn(scope, "questNotes"))
        data = { ...data, scope: { ...scope, questNotes: null } };
    }
    if (
      row.type === "agents" &&
      !legacyCompanionHarness &&
      !Object.hasOwn(data, "default_harness_id")
    )
      data = { ...data, default_harness_id: "opencode-go" };
    if (
      row.type === "hq_migration_entries" &&
      ["note", "link", "review"].includes(data.entry_kind)
    ) {
      data = {
        ...data,
        mapping: stripRetiredLibraryMetadata(data.mapping),
        before_snapshot: stripRetiredLibraryMetadata(data.before_snapshot),
        after_snapshot: stripRetiredLibraryMetadata(data.after_snapshot),
      };
    }
    if (row.type === "review_collections")
      data = stripRetiredLibraryMetadata(data);
    const body = { type: row.type, id: row.id, data };
    return { ...row, data, sha256: digestRecovery(canonicalJson(body)) };
  });
}

function isRetiredGeneratedCollection(records, collectionId) {
  const collection = records.find(
    ({ type, data }) =>
      type === "review_collections" && data.id === collectionId,
  );
  if (!collection) return false;
  if (
    Object.entries(collection.data).some(
      ([key, value]) => key.startsWith("generated_") && value != null,
    )
  )
    return true;
  return records.some(
    ({ type, data }) =>
      (type === "review_collection_members" &&
        data.collection_id === collectionId &&
        data.origin === "generated") ||
      (type === "review_collection_action_receipts" &&
        data.collection_id === collectionId &&
        data.action === "generated_refresh") ||
      (type === "review_collection_refresh_proofs" &&
        data.collection_id === collectionId),
  );
}

export async function validateSelectedBundle(bundleDirectory) {
  const root = resolve(bundleDirectory);
  await assertSafeAncestors(root);
  await assertSafeEntry(root, { directory: true });
  exactNames(
    await readdir(root),
    ["manifest.json", "records.jsonl", "attachments"],
    "recovery bundle",
  );
  const manifest = jsonFrom(
    await readBounded(join(root, "manifest.json"), 1_048_576),
  );
  exactRecoveryKeys(
    manifest,
    [
      "format",
      "schemaVersion",
      "profileId",
      "profileVersion",
      "profileHash",
      "generatedAt",
      "sourceMigrations",
      "selection",
      "recordCounts",
      "recordsSha256",
      "attachments",
    ],
    "recovery manifest",
  );
  if (
    manifest.format !== SELECTED_RECOVERY_FORMAT ||
    manifest.schemaVersion !== 1 ||
    !isRecoveryHash(manifest.profileHash) ||
    typeof manifest.generatedAt !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(
      manifest.generatedAt,
    ) ||
    Number.isNaN(Date.parse(manifest.generatedAt)) ||
    !(await supportsBundleMigrations(manifest.sourceMigrations))
  )
    throw new Error("unsupported recovery manifest or migration version");
  const bytes = await readBounded(
    join(root, "records.jsonl"),
    MAX_BUNDLE_BYTES,
  );
  if (digestRecovery(bytes) !== manifest.recordsSha256)
    throw new Error("recovery records checksum mismatch");
  const lines = new TextDecoder("utf-8", { fatal: true })
    .decode(bytes)
    .split("\n");
  if (lines.pop() !== "" || lines.length > 20_000)
    throw new Error("invalid recovery records framing");
  const rawRecords = lines.map((line) => JSON.parse(line));
  const records = rawRecords;
  const selection = normalizeRecoverySelection(manifest.selection);
  const collection = Boolean(selection.collectionIds);
  const legacyLibraryMetadata = !manifest.sourceMigrations.includes(
    "0076_retire_library_metadata",
  );
  const acceptedImport = manifest.profileId === ACCEPTED_IMPORT_PROFILE_ID;
  const movementReview = Boolean(
    selection.reviewItemIds || selection.reviewSourceIds,
  );
  const includeHabits = Boolean(selection.habitIds);
  const includeRecurringTasks = Boolean(selection.recurringTaskIds);
  if (includeHabits && !manifest.sourceMigrations.includes("0079_habits"))
    throw new Error("habit recovery requires the 0079_habits migration");
  if (includeRecurringTasks && !manifest.sourceMigrations.includes("0080_recurring_tasks"))
    throw new Error("recurring task recovery requires the 0080_recurring_tasks migration");
  if (acceptedImport) {
    acceptedImportSelection(selection);
    const expected = await expectedMigrations();
    const sourceMigrations = canonicalJson(manifest.sourceMigrations);
    const currentMigrations = canonicalJson(expected);
    // Habit rows use their own additive profile version and require the habit
    // migration, while older accepted bundles remain valid before that suffix.
    const withoutHabitTracking = canonicalJson(
      expected.slice(0, expected.indexOf("0079_habits")),
    );
    const withoutRecurringTasks = canonicalJson(
      expected.slice(0, expected.indexOf("0080_recurring_tasks")),
    );
    // Weekly operational state is intentionally omitted from portable bundles.
    // A bundle written at the 0077 boundary remains valid after the week-key
    // rebase because the selected recovery profile does not restore those rows.
    const withoutSundayWeekBoundary = canonicalJson(
      expected.slice(0, expected.indexOf("0078_sunday_week_boundary")),
    );
    // Workspace Assistant is also omitted from portable bundles.
    const withoutWorkspaceAssistant = canonicalJson(
      expected.slice(0, expected.indexOf("0077_workspace_assistant")),
    );
    // Preserve the pre-0076 compatibility boundary separately: those bundles
    // also omit the Library metadata retirement migration.
    const withoutLibraryRetirement = canonicalJson(
      expected.slice(0, expected.indexOf("0076_retire_library_metadata")),
    );
    if (
      sourceMigrations !== currentMigrations &&
      sourceMigrations !== withoutRecurringTasks &&
      sourceMigrations !== withoutHabitTracking &&
      sourceMigrations !== withoutSundayWeekBoundary &&
      sourceMigrations !== withoutWorkspaceAssistant &&
      !(
        legacyLibraryMetadata && sourceMigrations === withoutLibraryRetirement
      ) &&
      !isPreCompanionHarnessMigrationSet(manifest.sourceMigrations, expected) &&
      !isPreAgentPromptsMigrationSet(manifest.sourceMigrations, expected) &&
      !isPreNoteRelationResolutionsMigrationSet(
        manifest.sourceMigrations,
        expected,
      ) &&
      !(await isPreMovementMigrationSet(manifest.sourceMigrations))
    )
      throw new Error(
        "accepted vault recovery requires the reviewed import schema",
      );
  }
  const profile = await recoveryProfileContract({
    collection,
    acceptedImport,
    movementReview,
    includeHabits,
    includeRecurringTasks,
  });
  let validatedProfile = profile;
  let legacyCompanionHarness = false;
  if (
    manifest.profileId !== profile.id ||
    manifest.profileVersion !== profile.version ||
    manifest.profileHash !== profile.hash
  ) {
    const legacyProfile = await recoveryProfileContract({
      collection,
      acceptedImport,
      movementReview,
      legacyCompanionHarness: true,
      includeHabits,
      includeRecurringTasks,
    });
    const legacyFamily = acceptedImport
      ? "acceptedImport"
      : movementReview
        ? collection
          ? "movementCollection"
          : "movement"
        : collection
          ? "collection"
          : "workspace";
    const legacyIndex = legacyLibraryMetadata
      ? LEGACY_LIBRARY_PROFILE_HASHES[legacyFamily].indexOf(
          manifest.profileHash,
        )
      : -1;
    if (
      manifest.profileId !== profile.id ||
      manifest.profileVersion !== profile.version ||
      (manifest.profileHash !== legacyProfile.hash && legacyIndex === -1)
    )
      throw new Error("recovery profile registry mismatch");
    if (manifest.profileHash === legacyProfile.hash || legacyIndex === 1) {
      validatedProfile = legacyProfile;
      legacyCompanionHarness = true;
    }
  }
  if (legacyLibraryMetadata) {
    for (const row of records) {
      exactRecoveryKeys(
        row,
        ["type", "id", "data", "sha256"],
        "legacy recovery record",
      );
      if (
        row.sha256 !==
        digestRecovery(
          canonicalJson({
            type: row.type,
            id: row.id,
            data: row.data,
          }),
        )
      )
        throw new Error("legacy recovery record checksum mismatch");
    }
  }
  const retiredCollection =
    collection &&
    legacyLibraryMetadata &&
    isRetiredGeneratedCollection(records, selection.collectionIds[0]);
  const recordsForValidation = legacyLibraryMetadata
    ? normalizeLegacyRecoveryRecords(records, legacyCompanionHarness)
    : records;
  if (!retiredCollection) {
    if (collection)
      assertCollectionRecoveryRecords(
        recordsForValidation,
        validatedProfile.registry,
        manifest.selection,
      );
    else
      validateRecoveryRecords(
        recordsForValidation,
        validatedProfile.registry,
        selection,
      );
    assertMovementReviewSelection(recordsForValidation, selection);
    assertVaultProfile(recordsForValidation, selection, acceptedImport);
  }
  if (
    !bytes.equals(bytesForRecords(rawRecords)) ||
    canonicalJson(recoveryCounts(records)) !==
      canonicalJson(manifest.recordCounts) ||
    canonicalJson(attachmentsFor(rawRecords)) !==
      canonicalJson(manifest.attachments)
  )
    throw new Error("recovery manifest disagrees with the checked records");
  const attachments = join(root, "attachments");
  await assertConfinedDirectory(root, attachments);
  exactNames(
    await readdir(attachments),
    manifest.attachments.map(({ sha256 }) => sha256),
    "recovery attachments",
  );
  for (const attachment of manifest.attachments)
    await verifyBundledAsset(root, attachment);
  return {
    ...summary("validated", manifest),
    manifest,
    records: retiredCollection ? [] : recordsForValidation,
    root,
    ...(retiredCollection && { retired: "generated_collection" }),
    ...(legacyCompanionHarness && {
      compatibility: { defaultCompanionHarness: "opencode-go" },
    }),
  };
}

export async function exportSelectedBundle({
  selectionFile,
  exportRoot,
  output,
  assetRoot,
  databaseUrl,
  collectionOnly = false,
  acceptedImport = false,
}) {
  if (!isAbsolute(selectionFile))
    throw new Error("selection file must be absolute");
  await assertSafeAncestors(selectionFile);
  let selection = normalizeRecoverySelection(
    jsonFrom(await readBounded(selectionFile, 65_536)),
  );
  if (acceptedImport) acceptedImportSelection(selection);
  if (collectionOnly || selection.collectionIds)
    selection = assertCollectionSelection(selection);
  const paths = await assertOwnerExportPrerequisites({
    exportRoot,
    out: output,
    assetRoot,
  });
  if (typeof databaseUrl !== "string" || !databaseUrl.trim())
    throw new Error("explicit source database configuration is required");
  const profile = await recoveryProfileContract({
    collection: Boolean(selection.collectionIds),
    acceptedImport,
    movementReview: Boolean(
      selection.reviewItemIds || selection.reviewSourceIds,
    ),
    includeHabits: Boolean(selection.habitIds),
    includeRecurringTasks: Boolean(selection.recurringTaskIds),
  });
  const { registry } = profile;
  const sql = postgres(databaseUrl, {
    prepare: false,
    max: 1,
    connect_timeout: 5,
  });
  let records;
  let sourceMigrations;
  try {
    await sql.begin("isolation level repeatable read read only", async (tx) => {
      await tx`SET LOCAL TIME ZONE 'UTC'`;
      sourceMigrations = await assertRecoveryMigrations(tx);
      if (selection.collectionIds) {
        ({ selection, records } = {
          selection,
          records: await readRecoveryGraph(tx, registry, selection),
        });
      } else if (acceptedImport) {
        // An accepted vault export is a proof-bound batch snapshot. Do not
        // widen it through the related-workspace discovery pass, which can
        // discover unrelated or not-yet-accepted batches.
        ({ selection, records } = {
          selection,
          records: await readRecoveryGraph(tx, registry, selection),
        });
      } else {
        ({ selection, records } = await readRelatedRecoveryGraph(
          tx,
          registry,
          selection,
        ));
      }
      const selectedProjects = records
        .filter(({ type }) => type === "projects")
        .map(({ data }) => data.id);
      if (selectedProjects.length) {
        const [hasIntent] = await tx`
          SELECT id FROM projects p
          WHERE id=ANY(${selectedProjects}::uuid[]) AND to_jsonb(p)->>'resume_quest_id' IS NOT NULL LIMIT 1
        `;
        if (hasIntent)
          throw new Error(
            "This recovery profile cannot preserve the intended quest. Use the owner-selected project export.",
          );
      }
      assertMovementReviewSelection(records, selection);
      await assertLegacyPeopleRecoveryScope(tx, records, sourceMigrations);
      if (selection.collectionIds)
        assertCollectionRecoveryRecords(records, registry, selection);
      assertVaultProfile(records, selection, acceptedImport);
      if (acceptedImport) {
        const proofs = importProofs();
        for (const { data } of records.filter(
          ({ type }) => type === "import_batches",
        )) {
          await proofs.assertSyntheticAppliedBatchProofInTransaction(tx, {
            batchId: data.id,
            expectedApplyReceiptChecksum: data.apply_receipt_checksum,
            readOnly: true,
          });
        }
      }
    });
  } finally {
    await sql.end({ timeout: 5 });
  }
  const bytes = bytesForRecords(records);
  if (bytes.length > MAX_BUNDLE_BYTES)
    throw new Error("selection exceeds the recovery byte limit");
  const manifest = {
    format: SELECTED_RECOVERY_FORMAT,
    schemaVersion: 1,
    profileId: profile.id,
    profileVersion: profile.version,
    profileHash: profile.hash,
    generatedAt: new Date().toISOString(),
    sourceMigrations,
    selection,
    recordCounts: recoveryCounts(records),
    recordsSha256: digestRecovery(bytes),
    attachments: attachmentsFor(records),
  };
  const stage = join(dirname(paths.out), ".m20-selected-" + randomUUID());
  await mkdir(stage, { mode: 0o700 });
  try {
    await mkdir(join(stage, "attachments"), { mode: 0o700 });
    await writeFile(join(stage, "records.jsonl"), bytes, {
      mode: 0o600,
      flag: "wx",
    });
    await writeFile(
      join(stage, "manifest.json"),
      JSON.stringify(manifest, null, 2) + "\n",
      { mode: 0o600, flag: "wx" },
    );
    const uniqueBytes = new Map(
      manifest.attachments.map((attachment) => [
        attachment.sha256,
        attachment.size,
      ]),
    );
    await assertFreeBytes(
      dirname(paths.out),
      [...uniqueBytes.values()].reduce((sum, size) => sum + size, 0),
      "recovery staging",
    );
    const copied = new Set();
    for (const attachment of manifest.attachments)
      if (!copied.has(attachment.sha256)) {
        copied.add(attachment.sha256);
        await copyPublishedAsset(
          paths.assetRoot,
          attachment,
          join(stage, attachment.path),
        );
      }
    await validateSelectedBundle(stage);
    await publishNoReplace(stage, paths.out);
  } finally {
    await rm(stage, { force: true, recursive: true });
  }
  return summary("exported", manifest);
}

export async function restoreSelectedBundle(options) {
  const { restoreRecoveryBundle } = await import("./m20-selection-restore.mjs");
  return restoreRecoveryBundle(options);
}

function selectedExportArgs(argv) {
  const values = new Map();
  const allowed = [
    "--selection",
    "--export-root",
    "--out",
    "--asset-root",
    "--accepted-vault",
  ];
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!allowed.includes(key) || values.has(key))
      throw new Error(
        "selected export arguments are not recognized or duplicated",
      );
    if (key === "--accepted-vault") {
      values.set(key, true);
      continue;
    }
    const value = argv[++index];
    if (!value || value.startsWith("--"))
      throw new Error(`${key} requires a value`);
    values.set(key, value);
  }
  for (const key of allowed.slice(0, 4))
    if (!values.has(key))
      throw new Error(`${key} is required for selected export`);
  return Object.fromEntries(values);
}

export async function runSelectedExportCli(argv = process.argv.slice(2)) {
  const args = selectedExportArgs(argv);
  return exportSelectedBundle({
    selectionFile: args["--selection"],
    exportRoot: args["--export-root"],
    output: args["--out"],
    assetRoot: args["--asset-root"],
    databaseUrl: process.env.DATABASE_URL,
    collectionOnly: false,
    acceptedImport: Boolean(args["--accepted-vault"]),
  });
}
