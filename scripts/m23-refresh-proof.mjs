import { createHash } from "node:crypto";
import { canonicalJson } from "./m20-canonical-json.mjs";

const digest = (value) => createHash("sha256").update(value).digest("hex");
const domainHash = (domain, value) =>
  digest("momentum:m23-generated-" + domain + ":v1\0" + canonicalJson(value));

export const generatedReceiptHash = (request) => domainHash("receipt", request);
export const generatedProofHash = (proof) => digest(canonicalJson(proof));

export const GENERATED_QUERY_MAX_BYTES = 64 * 1024;
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hash = /^[0-9a-f]{64}$/;
const integerVersion = (value) =>
  Number.isInteger(value) && value > 0 && value <= 2_147_483_647;

function hasFields(value, fields) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === fields.length &&
    fields.every((key) => Object.hasOwn(value, key))
  );
}

export function assertGeneratedSourceEvidence(evidence) {
  const invalid = () => {
    throw new Error("The collection source evidence is invalid.");
  };
  if (
    !hasFields(evidence, [
      "version",
      "status",
      "queryText",
      "queryChecksum",
      "sourceItemId",
      "sourceItemVersion",
      "sourceItemChecksum",
      "unmappedProperties",
    ]) ||
    evidence.version !== 1 ||
    !["resolved", "unresolved"].includes(evidence.status) ||
    typeof evidence.queryText !== "string" ||
    Buffer.byteLength(evidence.queryText) > GENERATED_QUERY_MAX_BYTES ||
    digest(evidence.queryText) !== evidence.queryChecksum ||
    !Array.isArray(evidence.unmappedProperties) ||
    evidence.unmappedProperties.length > 16 ||
    !evidence.unmappedProperties.every(
      (entry) =>
        hasFields(entry, ["name", "operator", "value"]) &&
        Object.values(entry).every(
          (value) =>
            typeof value === "string" &&
            value.length <= 200 &&
            !/\p{Cc}/u.test(value),
        ),
    )
  )
    invalid();

  const { sourceItemId, sourceItemVersion, sourceItemChecksum } = evidence;
  const absent = [sourceItemId, sourceItemVersion, sourceItemChecksum].every(
    (value) => value === null,
  );
  if (evidence.status === "unresolved") {
    if (!absent) invalid();
    return;
  }
  if (evidence.unmappedProperties.length) invalid();
  if (absent) {
    if (evidence.queryText !== "") invalid();
    return;
  }
  if (
    typeof sourceItemId !== "string" ||
    !uuid.test(sourceItemId) ||
    !integerVersion(sourceItemVersion) ||
    typeof sourceItemChecksum !== "string" ||
    !hash.test(sourceItemChecksum) ||
    evidence.queryChecksum !== sourceItemChecksum
  )
    invalid();
}

function isNormalizedRule(rule) {
  if (
    !hasFields(rule, ["version", "kind", "clauses", "sort", "limit"]) ||
    rule.version !== 1 ||
    rule.kind !== "property-filter" ||
    !Number.isInteger(rule.limit) ||
    rule.limit < 1 ||
    rule.limit > 100 ||
    !Array.isArray(rule.clauses) ||
    rule.clauses.length !== 1 ||
    !Array.isArray(rule.sort) ||
    rule.sort.length !== 2
  )
    return false;
  const [stage] = rule.clauses;
  const [priority, tie] = rule.sort;
  return (
    hasFields(stage, ["property", "operator", "value"]) &&
    stage.property === "stage" &&
    stage.operator === "equals" &&
    typeof stage.value === "string" &&
    stage.value.length > 0 &&
    stage.value.length <= 80 &&
    stage.value === stage.value.trim().toLowerCase() &&
    !/\p{Cc}/u.test(stage.value) &&
    hasFields(priority, ["property", "direction"]) &&
    priority.property === "priority" &&
    ["asc", "desc"].includes(priority.direction) &&
    hasFields(tie, ["property", "direction"]) &&
    tie.property === "id" &&
    tie.direction === "asc"
  );
}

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
    !hasFields(proof, [
      "version",
      "request",
      "definition",
      "sourceEvidence",
      "filterFingerprint",
      "preview",
    ]) ||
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
  assertGeneratedSourceEvidence(sourceEvidence);
  if (
    !isNormalizedRule(definition) ||
    sourceEvidence.status !== "resolved" ||
    domainHash("filter", definition) !== filterFingerprint ||
    preview.collectionId !== row.collection_id ||
    descriptor.definitionChecksum !== definitionHash ||
    descriptor.sourceEvidenceChecksum !== evidenceHash ||
    candidates.definitionChecksum !== definitionHash ||
    candidates.sourceEvidenceChecksum !== evidenceHash ||
    !Array.isArray(candidates.items) ||
    candidates.items.length > definition.limit ||
    candidates.items.some(
      (item, index) =>
        !item ||
        typeof item.itemId !== "string" ||
        !uuid.test(item.itemId) ||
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
