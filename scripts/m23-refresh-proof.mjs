import { createHash } from "node:crypto";
import { canonicalJson } from "./m20-canonical-json.mjs";

const digest = (value) => createHash("sha256").update(value).digest("hex");
const domainHash = (domain, value) =>
  digest("momentum:m23-generated-" + domain + ":v1\0" + canonicalJson(value));

export const generatedReceiptHash = (request) => domainHash("receipt", request);
export const generatedProofHash = (proof) => digest(canonicalJson(proof));

function same(a, b) {
  return canonicalJson(a) === canonicalJson(b);
}

/** Recheck recorded evidence without querying the current matching Library rows. */
export function assertGeneratedRefreshProof(row, receipt, collection) {
  const { proof } = row;
  const invalid = () => {
    throw new Error(
      "Generated refresh proof disagrees with its receipt or preview.",
    );
  };
  if (
    !proof ||
    proof.version !== 1 ||
    generatedProofHash(proof) !== row.proof_sha256 ||
    !receipt ||
    receipt.action !== "generated_refresh" ||
    row.owner_key !== receipt.owner_key ||
    row.request_id !== receipt.request_id ||
    row.collection_id !== receipt.collection_id ||
    (collection && collection.id !== row.collection_id)
  )
    invalid();
  const { request, definition, sourceEvidence, filterFingerprint, preview } =
    proof;
  if (
    !request ||
    !preview ||
    !preview.candidates ||
    !sourceEvidence ||
    !definition ||
    request.version !== 1 ||
    request.action !== "generated_refresh" ||
    !["reviewed", "saved"].includes(request.mode) ||
    request.collectionId !== row.collection_id ||
    request.collectionVersion !== preview.collectionVersion ||
    !Number.isSafeInteger(request.collectionVersion) ||
    request.collectionVersion < 1 ||
    generatedReceiptHash(request) !== receipt.payload_hash ||
    receipt.result?.collectionId !== row.collection_id ||
    receipt.result?.collectionVersion !== request.collectionVersion + 1 ||
    (collection && receipt.result.collectionVersion > collection.version)
  )
    invalid();
  const { previewFingerprint, candidateFingerprint, ...descriptor } = preview;
  const { candidates } = preview;
  const evidenceHash = generatedProofHash(sourceEvidence);
  const definitionHash = domainHash("definition", {
    definition,
    sourceEvidence,
  });
  if (
    typeof sourceEvidence.queryText !== "string" ||
    sourceEvidence.status !== "resolved" ||
    digest(sourceEvidence.queryText) !== sourceEvidence.queryChecksum ||
    domainHash("filter", definition) !== filterFingerprint ||
    preview.collectionId !== row.collection_id ||
    descriptor.definitionChecksum !== definitionHash ||
    descriptor.sourceEvidenceChecksum !== evidenceHash ||
    candidates.definitionChecksum !== definitionHash ||
    candidates.sourceEvidenceChecksum !== evidenceHash ||
    !Array.isArray(candidates.items) ||
    candidates.items.length > 100 ||
    candidates.items.some(
      (item, index) =>
        !item ||
        typeof item.itemId !== "string" ||
        item.ordinal !== index ||
        !Number.isSafeInteger(item.itemVersion) ||
        item.itemVersion < 1 ||
        item.itemStatus !== "active",
    ) ||
    new Set(candidates.items.map(({ itemId }) => itemId)).size !==
      candidates.items.length ||
    domainHash("candidates", candidates) !== candidateFingerprint ||
    domainHash("preview", descriptor) !== previewFingerprint
  )
    invalid();
  if (
    request.mode === "reviewed" &&
    (request.definitionChecksum !== definitionHash ||
      request.sourceEvidenceChecksum !== evidenceHash ||
      request.previewFingerprint !== previewFingerprint ||
      !same(request.items, candidates.items))
  )
    invalid();
}
