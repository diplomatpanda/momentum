import {
  reviewedImportDigest,
  vaultAcceptanceChecksum,
  vaultApprovalChecksum,
  vaultReconciliationChecksum,
  vaultPermissionSnapshot,
} from "./vault/reviewed-authority.mjs";
import { canonicalJson } from "./m20-canonical-json.mjs";
import { workspaceProfiles } from "./m20-profile-workspace.mjs";
import { isRecoveryHash } from "./m20-selection-contract.mjs";

export const ACCEPTED_IMPORT_PROFILE_ID = "momentum.accepted-vault-import";
export const ACCEPTED_IMPORT_PROFILE_VERSION = 1;

const OWNER = "owner";
const UUID = "uuid";
const HASH = "text";
const TIMESTAMP = "timestamp";
const ACCEPTED_IMPORT_TABLES = Object.freeze([
  "import_scope_reviews",
  "import_scope_revocations",
  "import_scope_acceptances",
]);
const GALLERY_TABLE = "content_item_gallery_occurrences";
const noteRecoveryChildren = workspaceProfiles.find(
  (profile) => profile.table === "content_items",
).children;

const galleryOccurrenceProfile = {
  table: GALLERY_TABLE,
  key: ["owner_key", "occurrence_key"],
  fields: {
    owner_key: OWNER,
    occurrence_key: "text",
    content_item_id: UUID,
    source_version: "int",
    source_checksum_sha256: HASH,
    occurrence_locator: "text",
    source_position: "int",
    raw_reference: "text",
    raw_target: "text?",
    raw_fragment: "text?",
    raw_pipe: "text?",
    caption: "text?",
    alt_text: "text?",
    confirmed_width: "int?",
    status: "text",
    attachment_id: UUID,
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
  },
  refs: [
    {
      table: "content_items",
      columns: ["owner_key", "content_item_id"],
      target: ["owner_key", "id"],
    },
    {
      table: "content_item_attachments",
      columns: ["owner_key", "content_item_id", "attachment_id"],
      target: ["owner_key", "content_item_id", "id"],
    },
  ],
};

const scopeReviewProfile = {
  table: "import_scope_reviews",
  key: ["id"],
  fields: {
    id: UUID,
    batch_id: UUID,
    owner_key: OWNER,
    snapshot_fingerprint: HASH,
    manifest_checksum: HASH,
    selection_fingerprint: HASH,
    plan_checksum: HASH,
    acquisition_fingerprint: "text?",
    permission_snapshot_checksum: HASH,
    approval_checksum: HASH,
    created_at: TIMESTAMP,
  },
  children: [
    {
      table: "import_scope_revocations",
      columns: ["scope_review_id"],
      source: ["id"],
    },
  ],
};

const scopeRevocationProfile = {
  table: "import_scope_revocations",
  key: ["scope_review_id"],
  fields: {
    scope_review_id: UUID,
    created_at: TIMESTAMP,
  },
  refs: [
    {
      table: "import_scope_reviews",
      columns: ["scope_review_id"],
      target: ["id"],
    },
  ],
};

const scopeAcceptanceProfile = {
  table: "import_scope_acceptances",
  key: ["batch_id"],
  fields: {
    batch_id: UUID,
    scope_review_id: UUID,
    owner_key: OWNER,
    reconciliation_checksum: HASH,
    acceptance_checksum: HASH,
    created_at: TIMESTAMP,
  },
  refs: [
    {
      table: "import_batches",
      columns: ["batch_id"],
      target: ["id"],
    },
    {
      table: "import_scope_reviews",
      columns: ["scope_review_id"],
      target: ["id"],
    },
  ],
};

function cloneProfile(profile, patch = {}) {
  return {
    ...profile,
    fields: { ...profile.fields },
    refs: profile.refs ? [...profile.refs] : undefined,
    children: profile.children ? [...profile.children] : undefined,
    ...patch,
  };
}

function oneFor(records, type, key, value, label) {
  const rows = records
    .filter((row) => row.type === type)
    .map((row) => row.data)
    .filter((row) => row[key] === value);
  if (rows.length !== 1)
    throw new Error(`${label} must contain exactly one row`);
  return rows[0];
}

function rowSet(records, type) {
  return records.filter((row) => row.type === type).map((row) => row.data);
}

function acceptedBatchIds(selection) {
  if (
    !selection ||
    !Array.isArray(selection.acceptedBatchIds) ||
    !selection.acceptedBatchIds.length ||
    Object.keys(selection).some(
      (key) => key !== "version" && key !== "acceptedBatchIds",
    )
  )
    throw new Error("accepted vault recovery requires only acceptedBatchIds");
  return selection.acceptedBatchIds;
}

/**
 * Return the selected-recovery registry with only the reviewed-vault evidence
 * added. The legacy registry is copied, so v1 and collection contracts do not
 * acquire new tables or change their hashes.
 */
export function acceptedImportRegistry(baseRegistry) {
  const registry = new Map(baseRegistry);
  const batch = registry.get("import_batches");
  const attachment = registry.get("content_item_attachments");
  if (!batch || !attachment)
    throw new Error("accepted import requires workspace and batch profiles");
  registry.set(
    "import_batches",
    cloneProfile(batch, {
      refs: [
        ...(batch.refs ?? []),
        {
          table: "import_scope_reviews",
          columns: ["id"],
          target: ["batch_id"],
        },
      ],
      children: [
        ...(batch.children ?? []),
        {
          table: "import_scope_reviews",
          columns: ["batch_id"],
          source: ["id"],
        },
        {
          table: "import_scope_acceptances",
          columns: ["batch_id"],
          source: ["id"],
        },
      ],
      validate(row) {
        if (row.source_kind !== "vault-snapshot")
          throw new Error("accepted import source kind is unsupported");
        if (row.state !== "applied" || !row.reconciled_at)
          throw new Error("accepted import must be applied and reconciled");
        if (row.lease_owner != null || row.lease_expires_at != null)
          throw new Error("accepted import lease state is not portable");
        if (row.rollback_receipt_checksum !== null)
          throw new Error("rolled back import is not accepted recovery");
        batch.validate?.(row);
      },
    }),
  );
  registry.set("import_scope_reviews", scopeReviewProfile);
  registry.set("import_scope_revocations", scopeRevocationProfile);
  registry.set("import_scope_acceptances", scopeAcceptanceProfile);
  registry.set(GALLERY_TABLE, galleryOccurrenceProfile);
  registry.set(
    "content_item_attachments",
    cloneProfile(attachment, {
      children: [
        ...(attachment.children ?? []),
        { table: GALLERY_TABLE, columns: ["attachment_id"], source: ["id"] },
      ],
    }),
  );
  return registry;
}

export const acceptedImportTables = ACCEPTED_IMPORT_TABLES;
export const acceptedImportProfiles = Object.freeze([
  scopeReviewProfile,
  scopeRevocationProfile,
  scopeAcceptanceProfile,
]);

export function acceptedImportProfileContract(baseRegistry) {
  const registry = acceptedImportRegistry(baseRegistry);
  return {
    id: ACCEPTED_IMPORT_PROFILE_ID,
    version: ACCEPTED_IMPORT_PROFILE_VERSION,
    registry,
    descriptor: acceptedImportProfileHashDescriptor(registry),
  };
}

export function acceptedImportProfileHashDescriptor(registry) {
  return {
    id: ACCEPTED_IMPORT_PROFILE_ID,
    version: ACCEPTED_IMPORT_PROFILE_VERSION,
    tables: [...registry.values()].map((profile) => ({
      table: profile.table,
      key: profile.key,
      fields: profile.fields,
      refs: profile.refs ?? [],
      children: profile.children ?? [],
      references:
        profile.references?.toString().replaceAll("\r\n", "\n") ?? null,
      validate: profile.validate?.toString().replaceAll("\r\n", "\n") ?? null,
    })),
  };
}

function assertAcceptedMedia(records) {
  const galleryRows = rowSet(records, GALLERY_TABLE);
  const entries = rowSet(records, "import_ledger_entries").filter(
    (entry) =>
      entry.destination_kind === "content-item-attachment" &&
      entry.status === "committed",
  );
  if (galleryRows.length !== entries.length)
    throw new Error("accepted import gallery coverage is incomplete");
  for (const entry of entries) {
    const attachment = oneFor(
      records,
      "content_item_attachments",
      "id",
      entry.destination_id,
      "accepted attachment",
    );
    const gallery = oneFor(
      records,
      GALLERY_TABLE,
      "attachment_id",
      entry.destination_id,
      "accepted attachment placement",
    );
    if (
      gallery.status !== "resolved" ||
      gallery.source_checksum_sha256 !== entry.source_checksum ||
      gallery.occurrence_locator !== entry.occurrence_locator ||
      attachment.checksum_sha256 !== entry.blob_checksum_sha256 ||
      reviewedImportDigest({ ...attachment, gallery }) !==
        entry.after_snapshot?.mutableFingerprint
    )
      throw new Error(
        "accepted import gallery differs from the applied attachment",
      );
  }
}

function assertAcceptedReusedNotes(records) {
  const entries = rowSet(records, "import_ledger_entries").filter(
    (entry) => entry.provenance?.borrowed === true,
  );
  for (const entry of entries) {
    const note = oneFor(
      records,
      "content_items",
      "id",
      entry.destination_id,
      "reviewed existing note",
    );
    const snapshot = entry.after_snapshot;
    if (
      entry.destination_kind !== "note" ||
      entry.status !== "unchanged" ||
      snapshot?.present !== true ||
      snapshot.identity !== note.id ||
      snapshot.version !== note.version ||
      snapshot.creationProof !== note.request_id ||
      snapshot.mutableFingerprint !== reviewedImportDigest(note) ||
      canonicalJson(entry.before_snapshot) !== canonicalJson(snapshot)
    )
      throw new Error(
        "accepted import existing note differs from its reviewed version",
      );
    if (
      noteRecoveryChildren.some(({ table, columns, source }) =>
        rowSet(records, table).some((child) =>
          columns.every((key, index) => child[key] === note[source[index]]),
        ),
      )
    )
      throw new Error(
        "accepted import existing note has an unreviewed dependency",
      );
  }
}

/**
 * Validate the complete reviewed-vault proof independently of SQL triggers.
 * This is called both before export publication and before restore writes.
 */
export function validateAcceptedImportRecords(records, selection) {
  const selected = new Set(acceptedBatchIds(selection));
  const batches = rowSet(records, "import_batches");
  const reviews = rowSet(records, "import_scope_reviews");
  const acceptances = rowSet(records, "import_scope_acceptances");
  if (
    batches.length !== selected.size ||
    reviews.length !== selected.size ||
    acceptances.length !== selected.size
  )
    throw new Error(
      `accepted import selection and records disagree (batches=${batches.length}, reviews=${reviews.length}, acceptances=${acceptances.length}, selected=${selected.size})`,
    );
  for (const batch of batches) {
    if (!selected.has(batch.id))
      throw new Error("bundle contains an unselected import batch");
    const review = oneFor(
      records,
      "import_scope_reviews",
      "batch_id",
      batch.id,
      "scope review",
    );
    if (review.batch_id !== batch.id)
      throw new Error("scope review does not match its import batch");
    if (
      batch.owner_key !== "local" ||
      batch.source_kind !== "vault-snapshot" ||
      batch.fixture_revision !==
        (review.acquisition_fingerprint
          ? "reviewed-vault-pilot-v1"
          : "reviewed-vault-fixture-v1") ||
      batch.state !== "applied" ||
      !batch.reconciled_at ||
      batch.lease_owner != null ||
      batch.rollback_receipt_checksum != null ||
      batch.source_fingerprint !== review.snapshot_fingerprint ||
      batch.manifest_checksum !== review.manifest_checksum ||
      batch.mapping_fingerprint !== review.selection_fingerprint ||
      batch.permission_snapshot_checksum !==
        review.permission_snapshot_checksum ||
      canonicalJson(batch.permission_snapshot) !==
        canonicalJson(vaultPermissionSnapshot(review)) ||
      !isRecoveryHash(batch.apply_receipt_checksum) ||
      vaultApprovalChecksum(review) !== review.approval_checksum
    )
      throw new Error(
        "accepted import batch is not reconciled against its review",
      );
    const revocations = rowSet(records, "import_scope_revocations").filter(
      (row) => row.scope_review_id === review.id,
    );
    if (revocations.length)
      throw new Error("accepted import approval has been revoked");
    const entries = rowSet(records, "import_ledger_entries").filter(
      (row) => row.batch_id === batch.id,
    );
    const reconciliation = vaultReconciliationChecksum(review, batch, entries);
    const acceptance = oneFor(
      records,
      "import_scope_acceptances",
      "batch_id",
      batch.id,
      "scope acceptance",
    );
    if (
      acceptance.batch_id !== batch.id ||
      acceptance.scope_review_id !== review.id ||
      acceptance.owner_key !== "local" ||
      acceptance.reconciliation_checksum !== reconciliation ||
      acceptance.acceptance_checksum !==
        vaultAcceptanceChecksum(acceptance, review.approval_checksum)
    )
      throw new Error(
        "accepted import lacks current reconciliation acceptance",
      );
  }
  if (
    reviews.some((row) => !selected.has(row.batch_id)) ||
    acceptances.some((row) => !selected.has(row.batch_id)) ||
    rowSet(records, "import_scope_revocations").some(
      (row) => !reviews.some((review) => review.id === row.scope_review_id),
    )
  )
    throw new Error("accepted import contains evidence outside its selection");
  assertAcceptedMedia(records);
  assertAcceptedReusedNotes(records);
  return records;
}

export function acceptedImportSelection(selection) {
  return {
    version: 1,
    acceptedBatchIds: [...acceptedBatchIds(selection)].sort(),
  };
}

export function acceptedImportProfileSummary(registry) {
  return {
    id: ACCEPTED_IMPORT_PROFILE_ID,
    version: ACCEPTED_IMPORT_PROFILE_VERSION,
    tables: [...registry.keys()].sort(),
    evidenceTables: [...ACCEPTED_IMPORT_TABLES],
    descriptorChecksum: canonicalJson(
      acceptedImportProfileHashDescriptor(registry),
    ),
  };
}
