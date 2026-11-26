import { randomUUID } from "node:crypto";
import {
  buildGeneratedCollectionPreviewInTransaction,
  generatedCandidateFingerprint,
  generatedDefinitionChecksum,
  generatedSourceEvidenceChecksum,
  normalizeGeneratedSourceEvidence,
  type GeneratedCandidate,
  type GeneratedPreviewResult,
  type GeneratedSourceEvidence,
} from "./generated-collection-preview";
import { getDb } from "./client";
import {
  hasGeneratedCollectionSchema,
  MOVEMENT_REVIEW_COLLECTION_REQUEST_ID,
  readCollection,
} from "./review-collections";
import {
  canonicalJson,
  generatedFilterFingerprint,
  normalizeGeneratedFilter,
} from "../generated-filter";
import { WorkspaceError } from "../workspace";
import {
  assertGeneratedRefreshProof,
  generatedProofHash,
  generatedReceiptHash,
} from "../../scripts/m23-refresh-proof.mjs";

type Sql = ReturnType<typeof getDb>["sql"];

const OWNER = "local";
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type RefreshBase = {
  collectionId: string;
  requestId: string;
  collectionVersion: number;
};

type ReviewedRule = {
  useSavedRule?: false;
  definition: unknown;
  sourceEvidence: unknown;
  filterFingerprint: string;
  sourceEvidenceChecksum: string;
  candidateFingerprint: string;
  previewFingerprint: string;
  items: unknown;
};

export type GeneratedRefreshInput = RefreshBase &
  (ReviewedRule | { useSavedRule: true });

type Preview = GeneratedPreviewResult["preview"];
type MemberRow = {
  id: string;
  item_id: string;
  position: number;
  item_version: number;
  item_status: string;
  member_status: string;
  origin: string;
};

function conflict(message: string): never {
  throw new WorkspaceError(message, 409);
}

function validateRequest(input: RefreshBase) {
  if (
    !UUID.test(input.collectionId) ||
    !UUID.test(input.requestId) ||
    !Number.isSafeInteger(input.collectionVersion) ||
    input.collectionVersion < 1
  )
    throw new WorkspaceError(
      "Provide valid collection and request versions.",
      400,
    );
}

function reviewedRule(input: ReviewedRule) {
  const definition = normalizeGeneratedFilter(input.definition);
  const sourceEvidence = normalizeGeneratedSourceEvidence(input.sourceEvidence);
  const definitionChecksum = generatedDefinitionChecksum(
    definition,
    sourceEvidence,
  );
  const sourceEvidenceChecksum =
    generatedSourceEvidenceChecksum(sourceEvidence);
  if (
    generatedFilterFingerprint(definition) !== input.filterFingerprint ||
    sourceEvidenceChecksum !== input.sourceEvidenceChecksum ||
    !Array.isArray(input.items) ||
    input.items.length > definition.limit ||
    generatedCandidateFingerprint({
      version: 1,
      definitionChecksum,
      sourceEvidenceChecksum,
      items: input.items as GeneratedCandidate[],
    }) !== input.candidateFingerprint
  )
    conflict("The reviewed preview does not match its rule or candidates.");
  return {
    definition,
    sourceEvidence,
    definitionChecksum,
    sourceEvidenceChecksum,
    previewFingerprint: input.previewFingerprint,
    items: input.items as GeneratedCandidate[],
  };
}

async function lockSources(
  tx: Sql,
  preview: Preview,
  sourceEvidence: GeneratedSourceEvidence,
) {
  const ids = new Set(preview.candidates.items.map(({ itemId }) => itemId));
  if (sourceEvidence.sourceItemId) ids.add(sourceEvidence.sourceItemId);
  if (!ids.size) return;
  const rows = await tx`
    SELECT id FROM content_items
    WHERE owner_key=${OWNER} AND id=ANY(${[...ids]}::uuid[])
    ORDER BY id FOR SHARE
  `;
  if (rows.length !== ids.size)
    conflict("A collection source or match changed. Refresh the review.");
}

async function replaceGeneratedMembership(
  tx: Sql,
  collectionId: string,
  items: GeneratedCandidate[],
  hasSavedRule: boolean,
) {
  const rows = await tx<MemberRow[]>`
    SELECT id,item_id,position,item_version,item_status,member_status,origin
    FROM review_collection_members
    WHERE owner_key=${OWNER} AND collection_id=${collectionId}
    ORDER BY position,id FOR UPDATE
  `;
  if (!hasSavedRule && rows.some((row) => row.origin === "generated"))
    conflict("Generated members require a previously saved rule.");
  const active = rows.filter((row) => row.member_status === "active");
  if (active.some(({ position }) => position >= 2_147_483_647 - active.length))
    conflict("Collection positions cannot be safely refreshed.");
  const pinned = active.filter((row) => row.origin === "manual");
  const byItem = new Map(rows.map((row) => [row.item_id, row]));
  const selected = new Map(
    items.map((item, index) => [
      item.itemId,
      { ...item, position: pinned.length + index + 1 },
    ]),
  );
  await tx`
    WITH ranked AS (
      SELECT id,(2147483647 - row_number() OVER (ORDER BY position,id))::integer AS position
      FROM review_collection_members
      WHERE owner_key=${OWNER} AND collection_id=${collectionId} AND member_status='active'
    )
    UPDATE review_collection_members AS member SET position=ranked.position
    FROM ranked WHERE member.owner_key=${OWNER} AND member.id=ranked.id
  `;
  const pinOrder = new Map(pinned.map((row, index) => [row.id, index + 1]));
  for (const row of rows) {
    const pick = selected.get(row.item_id);
    const position = pinOrder.get(row.id) ?? pick?.position ?? row.position;
    const status = pinOrder.has(row.id) || pick ? "active" : "removed";
    const version = pick?.itemVersion ?? row.item_version;
    const itemStatus = pick?.itemStatus ?? row.item_status;
    const changed =
      row.position !== position ||
      row.member_status !== status ||
      row.item_version !== version ||
      row.item_status !== itemStatus;
    if (!changed && row.member_status === "removed") continue;
    await tx`
      UPDATE review_collection_members
      SET position=${position},member_status=${status},item_version=${version},
          item_status=${itemStatus},version=version+CASE WHEN ${changed} THEN 1 ELSE 0 END,
          updated_at=CASE WHEN ${changed} THEN now() ELSE updated_at END
      WHERE owner_key=${OWNER} AND id=${row.id}
    `;
  }
  for (const [itemId, item] of selected) {
    if (byItem.has(itemId)) continue;
    await tx`
      INSERT INTO review_collection_members
        (id,owner_key,collection_id,item_id,position,item_version,item_status,origin)
      VALUES
        (${randomUUID()},${OWNER},${collectionId},${itemId},${item.position},
         ${item.itemVersion},${item.itemStatus},'generated')
    `;
  }
}

export async function refreshGeneratedCollectionInTransaction(
  tx: Sql,
  input: GeneratedRefreshInput,
) {
  validateRequest(input);
  const { collectionVersion } = input;
  const collectionId = input.collectionId.toLowerCase();
  const requestId = input.requestId.toLowerCase();
  const [identity] = await tx`
    SELECT request_id
    FROM review_collections
    WHERE owner_key=${OWNER} AND id=${collectionId}
  `;
  if (!identity) throw new WorkspaceError("Collection not found.", 404);
  if (String(identity.request_id) === MOVEMENT_REVIEW_COLLECTION_REQUEST_ID)
    conflict(
      "Movement Review is managed by its dedicated workflow. Open Movement Review to change it.",
    );
  if (!(await hasGeneratedCollectionSchema(tx)))
    conflict("Generated collections are unavailable on this schema.");
  const reviewed = input.useSavedRule ? null : reviewedRule(input);
  const request = {
    version: 1,
    action: "generated_refresh",
    mode: reviewed ? "reviewed" : "saved",
    collectionId,
    collectionVersion,
    ...(reviewed
      ? {
          definitionChecksum: reviewed.definitionChecksum,
          sourceEvidenceChecksum: reviewed.sourceEvidenceChecksum,
          previewFingerprint: reviewed.previewFingerprint,
          items: reviewed.items,
        }
      : {}),
  };
  const payloadHash = generatedReceiptHash(request);
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${requestId},725))`;
  const [receipt] = await tx`
    SELECT r.owner_key,r.request_id,r.collection_id,r.action,r.payload_hash,r.result,
           p.proof,p.proof_sha256
    FROM review_collection_action_receipts r
    LEFT JOIN review_collection_refresh_proofs p USING (owner_key,request_id,collection_id)
    WHERE r.owner_key=${OWNER} AND r.request_id=${requestId}
  `;
  if (receipt) {
    if (
      receipt.payload_hash !== payloadHash ||
      receipt.collection_id !== collectionId
    )
      conflict("This request ID belongs to a different collection action.");
    const collection = await readCollection(tx, collectionId);
    if (!collection) throw new WorkspaceError("Collection not found.", 404);
    assertGeneratedRefreshProof(receipt, receipt, collection);
    return {
      collection,
      replayed: true,
      preview: receipt.proof.preview as Preview,
    };
  }

  const [current] = await tx`
    SELECT id,version,status,generated_definition,generated_source_evidence,
           generated_filter_fingerprint,generated_source_evidence_checksum
    FROM review_collections
    WHERE owner_key=${OWNER} AND id=${collectionId} FOR UPDATE
  `;
  if (!current) throw new WorkspaceError("Collection not found.", 404);
  if (current.status === "archived")
    conflict("Restore the collection before refreshing.");
  if (Number(current.version) !== collectionVersion)
    conflict("This collection changed. Reload before refreshing.");
  if (!reviewed && !current.generated_definition)
    conflict("Save a reviewed rule before refreshing.");
  const definition =
    reviewed?.definition ??
    normalizeGeneratedFilter(current.generated_definition);
  const sourceEvidence =
    reviewed?.sourceEvidence ??
    normalizeGeneratedSourceEvidence(current.generated_source_evidence);
  const filterFingerprint = generatedFilterFingerprint(definition);
  const sourceEvidenceChecksum =
    generatedSourceEvidenceChecksum(sourceEvidence);
  if (
    !reviewed &&
    (current.generated_filter_fingerprint !== filterFingerprint ||
      current.generated_source_evidence_checksum !== sourceEvidenceChecksum)
  )
    conflict("The saved rule evidence has changed. Review the rule again.");

  const { status, preview } =
    await buildGeneratedCollectionPreviewInTransaction(tx, {
      collectionId,
      definition,
      sourceEvidence,
    });
  if (status !== "ok")
    conflict(
      "The saved source changed or is unavailable. Review the source again.",
    );
  if (
    reviewed &&
    (preview.previewFingerprint !== reviewed.previewFingerprint ||
      canonicalJson(preview.candidates.items) !== canonicalJson(reviewed.items))
  )
    conflict("The generated preview is stale. Update it before saving.");
  await lockSources(tx, preview, sourceEvidence);
  const proof = {
    version: 1,
    request,
    definition,
    sourceEvidence,
    filterFingerprint,
    preview,
  };
  const proofHash = generatedProofHash(proof);
  if (Buffer.byteLength(canonicalJson(proof), "utf8") > 240 * 1024)
    conflict("This refresh is too large to record. Reduce its scope.");
  await replaceGeneratedMembership(
    tx,
    collectionId,
    preview.candidates.items,
    current.generated_definition !== null,
  );

  const nextVersion = collectionVersion + 1;
  await tx`
    UPDATE review_collections
    SET version=${nextVersion},
        generated_definition=${JSON.stringify(definition)}::text::jsonb,
        generated_filter_fingerprint=${filterFingerprint},
        generated_source_evidence=${JSON.stringify(sourceEvidence)}::text::jsonb,
        generated_source_evidence_checksum=${sourceEvidenceChecksum},
        generated_preview_fingerprint=${preview.previewFingerprint},
        generated_refreshed_at=now(),updated_at=now()
    WHERE owner_key=${OWNER} AND id=${collectionId} AND version=${collectionVersion}
  `;
  await tx`
    INSERT INTO review_collection_action_receipts
      (owner_key,request_id,collection_id,action,payload_hash,result)
    VALUES
      (${OWNER},${requestId},${collectionId},'generated_refresh',${payloadHash},
       ${JSON.stringify({ collectionId, collectionVersion: nextVersion })}::text::jsonb)
  `;
  await tx`
    INSERT INTO review_collection_refresh_proofs
      (owner_key,request_id,collection_id,proof,proof_sha256)
    VALUES
      (${OWNER},${requestId},${collectionId},${JSON.stringify(proof)}::text::jsonb,${proofHash})
  `;
  const collection = await readCollection(tx, collectionId);
  if (!collection) throw new Error("Collection disappeared during refresh.");
  return { collection, replayed: false, preview };
}

export async function refreshGeneratedCollection(input: GeneratedRefreshInput) {
  const { sql } = getDb();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await sql.begin("isolation level serializable", (tx) =>
        refreshGeneratedCollectionInTransaction(tx, input),
      );
    } catch (error) {
      const failure = error as { code?: string; constraint_name?: string };
      if (
        failure.code !== "40001" &&
        !(
          failure.code === "23505" &&
          failure.constraint_name === "review_collection_action_receipts_pkey"
        )
      )
        throw error;
    }
  }
  conflict("The collection changed while refreshing. Reload and try again.");
}
