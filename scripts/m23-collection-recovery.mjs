import { canonicalJson } from "./m20-canonical-json.mjs";
import {
  exactRecoveryKeys,
  validateRecoveryRecords,
} from "./m20-selection-contract.mjs";
import {
  assertGeneratedRefreshProof,
  generatedProofHash,
} from "./m23-refresh-proof.mjs";

export const COLLECTION_RECOVERY_FORMAT =
  "momentum-selected-collection-recovery";
export const COLLECTION_RECOVERY_SCHEMA_VERSION = 1;
export const COLLECTION_RECOVERY_PROFILE_ID = "momentum.review-collection";

const galleryOccurrence = {
  table: "content_item_gallery_occurrences",
  key: ["owner_key", "occurrence_key"],
  fields: {
    owner_key: "owner",
    occurrence_key: "text",
    content_item_id: "uuid",
    source_version: "int",
    source_checksum_sha256: "text",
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
    attachment_id: "uuid?",
    created_at: "timestamp",
    updated_at: "timestamp",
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
  validate: (row) =>
    ["resolved", "unresolved", "ambiguous"].includes(row.status) &&
    (row.status === "resolved") === (row.attachment_id !== null) &&
    /^[a-f0-9]{64}$/.test(row.source_checksum_sha256) &&
    row.source_version >= 1 &&
    row.source_position >= 0 &&
    (row.confirmed_width === null || row.confirmed_width > 0) &&
    row.occurrence_key.length >= 1 &&
    row.occurrence_key.length <= 256 &&
    row.occurrence_locator.length >= 1 &&
    row.occurrence_locator.length <= 2048 &&
    row.raw_reference.length >= 1 &&
    row.raw_reference.length <= 4096,
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const collectionTypes = new Set([
  "review_collections",
  "review_collection_members",
  "review_collection_action_receipts",
  "review_collection_refresh_proofs",
]);

/**
 * Keep collection exports bounded to one explicitly reviewed graph. The
 * generic M20 selector remains available for other owner-selected graphs.
 */
export function normalizeCollectionSelection(value) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    value.version !== 1 ||
    !Array.isArray(value.collectionIds) ||
    value.collectionIds.length !== 1 ||
    !UUID.test(value.collectionIds[0]) ||
    Object.keys(value).some(
      (key) => key !== "version" && key !== "collectionIds",
    )
  )
    throw new Error("collection recovery requires one explicit collectionId");
  return {
    version: 1,
    collectionIds: [...new Set(value.collectionIds)].sort(),
  };
}

export function collectionRecoverySelection(collectionId) {
  if (typeof collectionId !== "string" || !UUID.test(collectionId))
    throw new Error("collectionId must be a UUID");
  return { version: 1, collectionIds: [collectionId] };
}

/**
 * Collection exports use a deliberately narrower semantic graph than the
 * general M20 owner graph. A Library item can point to project/quest
 * membership, notes, media, or people, but those links must not reverse-walk
 * into unrelated collections, suggestions, interactions, or agent runs.
 */
export function collectionRecoveryRegistry(registry) {
  const narrowed = new Map(registry);
  narrowed.set(galleryOccurrence.table, galleryOccurrence);
  const proof = registry.get("review_collection_refresh_proofs");
  narrowed.set(proof.table, {
    ...proof,
    references: (row) => {
      const ids = [row.proof?.sourceEvidence?.sourceItemId];
      for (const candidate of row.proof?.preview?.candidates?.items ?? [])
        ids.push(candidate?.itemId);
      return [...new Set(ids.filter((id) => id != null))].map((id) => ({
        table: "content_items",
        columns: ["id"],
        values: [id],
      }));
    },
  });
  const item = registry.get("content_items");
  if (item) {
    narrowed.set("content_items", {
      ...item,
      children: [
        ...(item.children ?? []).filter(({ table }) =>
          ["content_item_attachments", "note_relations"].includes(table),
        ),
        {
          table: "content_item_gallery_occurrences",
          columns: ["content_item_id"],
          source: ["id"],
        },
        {
          table: "project_library_items",
          columns: ["item_id"],
          source: ["id"],
        },
        { table: "quest_library_items", columns: ["item_id"], source: ["id"] },
        {
          table: "person_relationships",
          columns: ["library_item_id"],
          source: ["id"],
        },
      ],
    });
  }
  for (const table of ["people", "projects", "quests", "project_milestones"]) {
    const profile = registry.get(table);
    narrowed.set(table, { ...profile, children: [] });
  }
  return narrowed;
}

function rowsOf(records, type) {
  return records.filter((row) => row.type === type).map((row) => row.data);
}

function byId(rows) {
  return new Map(rows.map((row) => [row.id, row]));
}

/**
 * Validate a selected bundle's collection closure after the generic graph
 * validator has checked every declared foreign key and semantic reference.
 */
export function assertCollectionRecoveryRecords(
  records,
  registry,
  selection,
  { validateProofs = true } = {},
) {
  const normalized = normalizeCollectionSelection(selection);
  validateRecoveryRecords(records, registry, normalized);

  const collectionRows = rowsOf(records, "review_collections");
  if (
    collectionRows.length !== 1 ||
    collectionRows[0].id !== normalized.collectionIds[0]
  )
    throw new Error(
      "collection recovery must contain exactly the selected collection",
    );
  const collection = collectionRows[0];

  const members = rowsOf(records, "review_collection_members");
  const receipts = rowsOf(records, "review_collection_action_receipts");
  const proofs = rowsOf(records, "review_collection_refresh_proofs");
  if (members.some((row) => row.collection_id !== collection.id))
    throw new Error("collection recovery contains an unrelated member");
  if (receipts.some((row) => row.collection_id !== collection.id))
    throw new Error("collection recovery contains an unrelated receipt");
  if (proofs.some((row) => row.collection_id !== collection.id))
    throw new Error("collection recovery contains an unrelated refresh proof");

  const content = byId(rowsOf(records, "content_items"));
  for (const member of members) {
    if (!content.has(member.item_id))
      throw new Error("collection recovery is missing a member content item");
    if (member.origin !== "manual" && member.origin !== "generated")
      throw new Error(
        "collection recovery contains an unsupported member origin",
      );
    if (
      member.member_status === "active" &&
      (!Number.isSafeInteger(member.position) || member.position < 1)
    )
      throw new Error(
        "collection recovery contains an invalid active position",
      );
  }
  const activePositions = members
    .filter((row) => row.member_status === "active")
    .map((row) => row.position);
  if (new Set(activePositions).size !== activePositions.length)
    throw new Error("collection recovery contains duplicate active positions");

  const generatedReceipts = receipts.filter(
    (row) => row.action === "generated_refresh",
  );
  const generatedMembers = members.filter((row) => row.origin === "generated");
  const generated = collection.generated_definition != null;
  if (
    !generated &&
    (generatedMembers.length > 0 || generatedReceipts.length > 0)
  )
    throw new Error("generated collection records require a saved rule");
  const proofByRequest = new Map(proofs.map((row) => [row.request_id, row]));
  const receiptByRequest = new Map(
    receipts.map((row) => [row.request_id, row]),
  );
  for (const receipt of generatedReceipts) {
    const proof = proofByRequest.get(receipt.request_id);
    if (!proof)
      throw new Error("generated refresh receipt is missing its proof");
    if (validateProofs) assertGeneratedRefreshProof(proof, receipt, collection);
  }
  if (
    proofs.some(
      (proof) =>
        receiptByRequest.get(proof.request_id)?.action !== "generated_refresh",
    )
  )
    throw new Error("refresh proof does not match a generated refresh receipt");

  if (generated && generatedReceipts.length === 0)
    throw new Error("generated collection is missing its refresh receipt");
  if (generated && generatedReceipts.length > 0) {
    const latest = generatedReceipts
      .slice()
      .sort(
        (a, b) =>
          Number(a.result?.collectionVersion ?? 0) -
          Number(b.result?.collectionVersion ?? 0),
      )
      .at(-1);
    const proof = proofByRequest.get(latest.request_id);
    if (
      !proof ||
      canonicalJson(proof.proof.definition) !==
        canonicalJson(collection.generated_definition) ||
      canonicalJson(proof.proof.sourceEvidence) !==
        canonicalJson(collection.generated_source_evidence) ||
      proof.proof.filterFingerprint !==
        collection.generated_filter_fingerprint ||
      generatedProofHash(proof.proof.sourceEvidence) !==
        collection.generated_source_evidence_checksum ||
      proof.proof.preview?.previewFingerprint !==
        collection.generated_preview_fingerprint
    )
      throw new Error(
        "generated collection metadata is not pinned to its final proof",
      );
  }
  return records;
}

export function isCollectionRecoveryRecord(type) {
  return collectionTypes.has(type);
}

export function collectionRecoveryRecordTypes() {
  return [...collectionTypes];
}

export function collectionBundleSummary(records) {
  const counts = {};
  for (const row of records) counts[row.type] = (counts[row.type] ?? 0) + 1;
  return {
    format: COLLECTION_RECOVERY_FORMAT,
    schemaVersion: COLLECTION_RECOVERY_SCHEMA_VERSION,
    collectionId: rowsOf(records, "review_collections")[0]?.id ?? null,
    counts,
  };
}

/**
 * Validate the selection object before handing it to a SQL transaction.
 * This is intentionally strict so a caller cannot widen a collection export
 * with another root family.
 */
export function assertCollectionSelection(value) {
  const normalized = normalizeCollectionSelection(value);
  exactRecoveryKeys(
    value,
    ["version", "collectionIds"],
    "collection selection",
  );
  return normalized;
}
