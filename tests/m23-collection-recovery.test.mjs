import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { canonicalJson } from "../scripts/m20-canonical-json.mjs";
import {
  assertCollectionRecoveryRecords,
  collectionRecoverySelection,
} from "../scripts/m23-collection-recovery.mjs";
import { assertCollectionSelection } from "../scripts/m23-collection-recovery.mjs";
import {
  digestRecovery,
  makeRecoveryRegistry,
} from "../scripts/m20-selection-contract.mjs";
import {
  assertGeneratedRefreshProof,
  generatedProofHash,
  generatedReceiptHash,
} from "../scripts/m23-refresh-proof.mjs";

const id = () => randomUUID();
const hash = (value) => createHash("sha256").update(value).digest("hex");
const uuid = "uuid";
const text = "text";
const owner = "owner";
const timestamp = "timestamp";
const json = "json";

const collectionId = id();
const itemId = id();
const collectionRequestId = id();
const refreshRequestId = id();
const createdAt = "2026-11-24T12:00:00.000Z";

const profiles = [
  {
    table: "content_items",
    key: ["id"],
    fields: {
      id: uuid,
      owner_key: owner,
      request_id: uuid,
      title: text,
      body: text,
      review_stage: `${text}?`,
      review_priority: "int?",
      created_at: timestamp,
      updated_at: timestamp,
    },
  },
  {
    table: "review_collections",
    key: ["id"],
    fields: {
      id: uuid,
      owner_key: owner,
      request_id: uuid,
      name: text,
      status: text,
      generated_definition: `${json}?`,
      generated_filter_fingerprint: `${text}?`,
      generated_source_evidence: `${json}?`,
      generated_source_evidence_checksum: `${text}?`,
      generated_preview_fingerprint: `${text}?`,
      generated_refreshed_at: `${timestamp}?`,
      version: "int",
      created_at: timestamp,
      updated_at: timestamp,
    },
    children: [
      {
        table: "review_collection_members",
        columns: ["collection_id"],
        source: ["id"],
      },
      {
        table: "review_collection_action_receipts",
        columns: ["collection_id"],
        source: ["id"],
      },
    ],
  },
  {
    table: "review_collection_members",
    key: ["id"],
    fields: {
      id: uuid,
      owner_key: owner,
      collection_id: uuid,
      item_id: uuid,
      position: "int",
      item_version: "int",
      item_status: text,
      member_status: text,
      decision: text,
      decision_at: `${timestamp}?`,
      origin: text,
      version: "int",
      created_at: timestamp,
      updated_at: timestamp,
    },
    refs: [
      {
        columns: ["collection_id"],
        table: "review_collections",
        target: ["id"],
      },
      { columns: ["item_id"], table: "content_items", target: ["id"] },
    ],
  },
  {
    table: "review_collection_action_receipts",
    key: ["owner_key", "request_id"],
    fields: {
      owner_key: owner,
      request_id: uuid,
      collection_id: uuid,
      action: text,
      payload_hash: text,
      result: json,
      created_at: timestamp,
    },
    refs: [
      {
        columns: ["collection_id"],
        table: "review_collections",
        target: ["id"],
      },
    ],
    children: [
      {
        table: "review_collection_refresh_proofs",
        columns: ["owner_key", "request_id"],
        source: ["owner_key", "request_id"],
      },
    ],
  },
  {
    table: "review_collection_refresh_proofs",
    key: ["owner_key", "request_id"],
    fields: {
      owner_key: owner,
      request_id: uuid,
      collection_id: uuid,
      proof: json,
      proof_sha256: text,
      created_at: timestamp,
    },
    refs: [
      {
        columns: ["owner_key", "request_id", "collection_id"],
        table: "review_collection_action_receipts",
        target: ["owner_key", "request_id", "collection_id"],
      },
    ],
  },
];

const registry = makeRecoveryRegistry(profiles);

function makeGeneratedFixture() {
  const definition = {
    version: 1,
    kind: "property-filter",
    clauses: [{ property: "stage", operator: "equals", value: "triage" }],
    sort: [
      { property: "priority", direction: "asc" },
      { property: "id", direction: "asc" },
    ],
    limit: 100,
  };
  const sourceEvidence = {
    version: 1,
    queryText: "status:active",
    status: "resolved",
    queryChecksum: hash("status:active"),
    sourceItemId: itemId,
    sourceItemVersion: 1,
    sourceItemChecksum: hash("status:active"),
    unmappedProperties: [],
  };
  const evidenceChecksum = generatedProofHash(sourceEvidence);
  const definitionChecksum = createHash("sha256")
    .update(
      "momentum:m23-generated-definition:v1\0" +
        canonicalJson({ definition, sourceEvidence }),
    )
    .digest("hex");
  const domain = (name, value) =>
    createHash("sha256")
      .update("momentum:m23-generated-" + name + ":v1\0" + canonicalJson(value))
      .digest("hex");
  const filterFingerprint = domain("filter", definition);
  const candidates = {
    collectionId,
    collectionVersion: 1,
    definitionChecksum,
    sourceEvidenceChecksum: evidenceChecksum,
    items: [{ itemId, ordinal: 0, itemVersion: 1, itemStatus: "active" }],
  };
  const preview = {
    collectionId,
    collectionVersion: 1,
    definitionChecksum,
    sourceEvidenceChecksum: evidenceChecksum,
    candidates,
  };
  const previewFingerprint = domain("preview", preview);
  preview.candidateFingerprint = domain("candidates", candidates);
  preview.previewFingerprint = previewFingerprint;
  const request = {
    version: 1,
    action: "generated_refresh",
    mode: "reviewed",
    collectionId,
    collectionVersion: 1,
    definitionChecksum,
    sourceEvidenceChecksum: evidenceChecksum,
    previewFingerprint: preview.previewFingerprint,
    items: candidates.items,
  };
  const receipt = {
    owner_key: "local",
    request_id: refreshRequestId,
    collection_id: collectionId,
    action: "generated_refresh",
    payload_hash: generatedReceiptHash(request),
    result: { collectionId, collectionVersion: 2 },
    created_at: createdAt,
  };
  const proof = {
    version: 1,
    request,
    definition,
    sourceEvidence,
    filterFingerprint,
    preview,
  };
  const collection = {
    id: collectionId,
    owner_key: "local",
    request_id: collectionRequestId,
    name: "Generated memories",
    status: "active",
    generated_definition: definition,
    generated_filter_fingerprint: filterFingerprint,
    generated_source_evidence: sourceEvidence,
    generated_source_evidence_checksum: evidenceChecksum,
    generated_preview_fingerprint: preview.previewFingerprint,
    generated_refreshed_at: createdAt,
    version: 2,
    created_at: createdAt,
    updated_at: createdAt,
  };
  const data = [
    ["review_collections", collection],
    [
      "content_items",
      {
        id: itemId,
        owner_key: "local",
        request_id: id(),
        title: "Memory",
        body: "Body",
        review_stage: "triage",
        review_priority: 1,
        created_at: createdAt,
        updated_at: createdAt,
      },
    ],
    [
      "review_collection_members",
      {
        id: id(),
        owner_key: "local",
        collection_id: collectionId,
        item_id: itemId,
        position: 1,
        item_version: 1,
        item_status: "active",
        member_status: "active",
        decision: "pending",
        decision_at: null,
        origin: "generated",
        version: 1,
        created_at: createdAt,
        updated_at: createdAt,
      },
    ],
    ["review_collection_action_receipts", receipt],
    [
      "review_collection_refresh_proofs",
      {
        owner_key: "local",
        request_id: refreshRequestId,
        collection_id: collectionId,
        proof,
        proof_sha256: generatedProofHash(proof),
        created_at: createdAt,
      },
    ],
  ];
  return data
    .map(([type, row]) => {
      const body = {
        type,
        id: canonicalJson(
          profiles
            .find((entry) => entry.table === type)
            .key.map((key) => row[key]),
        ),
        data: row,
      };
      return { ...body, sha256: digestRecovery(canonicalJson(body)) };
    })
    .sort((a, b) => a.type.localeCompare(b.type) || a.id.localeCompare(b.id));
}

test("collection recovery rejects retired generated collections", () => {
  const records = makeGeneratedFixture();
  assert.throws(
    () =>
      assertCollectionRecoveryRecords(
        records,
        registry,
        collectionRecoverySelection(collectionId),
      ),
    /generated collection records were retired/,
  );
});

test("collection recovery rejects a tampered proof", () => {
  const records = makeGeneratedFixture();
  const proofRow = records.find(
    (row) => row.type === "review_collection_refresh_proofs",
  );
  const receiptRow = records.find(
    (row) => row.type === "review_collection_action_receipts",
  );
  const collectionRow = records.find(
    (row) => row.type === "review_collections",
  );
  proofRow.data.proof.sourceEvidence.queryText = "status:archived";
  assert.throws(
    () =>
      assertGeneratedRefreshProof(
        proofRow.data,
        receiptRow.data,
        collectionRow.data,
      ),
    /Generated refresh proof disagrees/,
  );
});

test("collection recovery rejects an incomplete generated graph", () => {
  const records = makeGeneratedFixture().filter(
    (row) => row.type !== "review_collection_refresh_proofs",
  );
  assert.throws(
    () =>
      assertCollectionRecoveryRecords(
        records,
        registry,
        collectionRecoverySelection(collectionId),
      ),
    /generated collection records were retired|missing its proof|incomplete recovery reference/,
  );
});

test("collection selection cannot widen the new CLI to another root family", () => {
  assert.throws(
    () =>
      assertCollectionSelection({
        version: 1,
        projectIds: ["10000000-0000-4000-8000-000000000001"],
      }),
    /one explicit collectionId/,
  );
});
