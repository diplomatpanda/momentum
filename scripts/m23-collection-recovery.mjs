import {
  exactRecoveryKeys,
  validateRecoveryRecords,
} from "./m20-selection-contract.mjs";
import { assertGeneratedRefreshProof } from "./m23-refresh-proof.mjs";

export const COLLECTION_RECOVERY_FORMAT = "momentum-selected-collection-recovery";
export const COLLECTION_RECOVERY_SCHEMA_VERSION = 1;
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
    Object.keys(value).some((key) => key !== "version" && key !== "collectionIds")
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
  if (collectionRows.length !== 1 || collectionRows[0].id !== normalized.collectionIds[0])
    throw new Error("collection recovery must contain exactly the selected collection");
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
      throw new Error("collection recovery contains an unsupported member origin");
  }

  const generatedReceipts = receipts.filter(
    (row) => row.action === "generated_refresh",
  );
  const proofByRequest = new Map(proofs.map((row) => [row.request_id, row]));
  const receiptByRequest = new Map(receipts.map((row) => [row.request_id, row]));
  for (const receipt of generatedReceipts) {
    const proof = proofByRequest.get(receipt.request_id);
    if (!proof) throw new Error("generated refresh receipt is missing its proof");
    if (validateProofs)
      assertGeneratedRefreshProof(proof, receipt, collection);
  }
  if (proofs.some((proof) => receiptByRequest.get(proof.request_id)?.action !== "generated_refresh"))
    throw new Error("refresh proof does not match a generated refresh receipt");

  const generated = collection.generated_definition != null;
  if (generated && generatedReceipts.length === 0)
    throw new Error("generated collection is missing its refresh receipt");
  if (
    generated &&
    collection.generated_preview_fingerprint != null &&
    generatedReceipts.length > 0
  ) {
    const latest = generatedReceipts
      .slice()
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
      .at(-1);
    const proof = proofByRequest.get(latest.request_id);
    if (
      proof?.proof?.preview?.previewFingerprint !==
      collection.generated_preview_fingerprint
    )
      throw new Error("generated collection metadata is not pinned to its final proof");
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
  exactRecoveryKeys(value, ["version", "collectionIds"], "collection selection");
  return normalized;
}

