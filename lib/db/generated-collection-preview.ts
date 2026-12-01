import { createHash } from "node:crypto";
import {
  assertGeneratedSourceEvidence,
  GENERATED_QUERY_MAX_BYTES,
  type GeneratedSourceEvidence,
} from "../../scripts/m23-refresh-proof.mjs";
export type { GeneratedSourceEvidence } from "../../scripts/m23-refresh-proof.mjs";

import {
  canonicalJson,
  generatedFilterFingerprint,
  normalizeGeneratedFilter,
} from "../generated-filter";
import { getDb } from "./client";
import {
  hasGeneratedCollectionSchema,
  MOVEMENT_REVIEW_COLLECTION_REQUEST_ID,
} from "./review-collections";
import { WorkspaceError } from "../workspace";

type Sql = ReturnType<typeof getDb>["sql"];

const OWNER = "local";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export type GeneratedCandidate = {
  itemId: string;
  itemVersion: number;
  itemStatus: "active" | "archived";
  ordinal: number;
  explanation?: string;
};

export type GeneratedCandidates = {
  version: 1;
  definitionChecksum: string;
  sourceEvidenceChecksum: string;
  items: GeneratedCandidate[];
};

export type GeneratedPreviewDescriptor = {
  version: 1;
  collectionId: string;
  collectionVersion: number;
  definitionChecksum: string;
  sourceEvidenceChecksum: string;
  candidates: GeneratedCandidates;
  limited: boolean;
  diff: {
    add: string[];
    retain: string[];
    remove: string[];
    move: Array<{ itemId: string; from: number; to: number }>;
  };
};

export type GeneratedPreviewResult = {
  status: "ok" | "missing_canonical_mapping";
  filterFingerprint: string;
  sourceEvidence: GeneratedSourceEvidence;
  preview: GeneratedPreviewDescriptor & {
    candidateFingerprint: string;
    previewFingerprint: string;
  };
};

export class GeneratedPreviewValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GeneratedPreviewValidationError";
  }
}

function fail(message: string): never {
  throw new GeneratedPreviewValidationError(message);
}

function canonicalUuid(value: unknown, label: string) {
  if (typeof value !== "string" || !UUID_PATTERN.test(value))
    fail(`${label} must be a canonical UUID.`);
  return value.toLowerCase();
}

function sha256(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function hashDomain(domain: string, value: unknown) {
  return sha256(`${domain}\0${canonicalJson(value)}`);
}

export function normalizeGeneratedSourceEvidence(
  input: unknown,
): GeneratedSourceEvidence {
  try {
    assertGeneratedSourceEvidence(input);
    return input;
  } catch (error) {
    fail(error instanceof Error ? error.message : "Invalid source evidence.");
  }
}

export function generatedCandidateFingerprint(candidates: GeneratedCandidates) {
  return hashDomain("momentum:m23-generated-candidates:v1", candidates);
}

export function generatedPreviewFingerprint(
  preview: GeneratedPreviewDescriptor,
) {
  return hashDomain("momentum:m23-generated-preview:v1", preview);
}

export function generatedSourceEvidenceChecksum(
  evidence: GeneratedSourceEvidence,
) {
  return sha256(canonicalJson(evidence));
}

export function generatedDefinitionChecksum(
  definition: unknown,
  sourceEvidence: GeneratedSourceEvidence,
) {
  return hashDomain("momentum:m23-generated-definition:v1", {
    definition,
    sourceEvidence,
  });
}

export async function generatedSourceIsCurrent(
  sql: Sql,
  evidence: GeneratedSourceEvidence,
  lock = false,
) {
  if (evidence.status !== "resolved") return false;
  if (evidence.sourceItemId === null) return true;
  const lockSql = lock ? sql` FOR SHARE` : sql``;
  const [row] = await sql`
    SELECT id,version,status,body
    FROM content_items
    WHERE owner_key=${OWNER} AND id=${evidence.sourceItemId} AND kind='Note'${lockSql}
  `;
  if (!row || row.status !== "active") return false;
  if (Number(row.version) !== evidence.sourceItemVersion) return false;
  return sha256(String(row.body)) === evidence.sourceItemChecksum;
}

function diffFor(
  members: { itemId: string; generated: boolean; position: number }[],
  candidateIds: string[],
) {
  const current = new Set(members.map((member) => member.itemId));
  const candidate = new Set(candidateIds);
  const pinned = members.filter((member) => !member.generated);
  const previousPositions = new Map(
    members.map(({ itemId, position }) => [itemId, position]),
  );
  const move = [...pinned.map(({ itemId }) => itemId), ...candidateIds].flatMap(
    (itemId, index) => {
      const from = previousPositions.get(itemId);
      const to = index + 1;
      return from !== undefined && from !== to ? [{ itemId, from, to }] : [];
    },
  );
  return {
    add: candidateIds.filter((id) => !current.has(id)).sort(),
    retain: members
      .filter((member) => !member.generated || candidate.has(member.itemId))
      .map((member) => member.itemId)
      .sort(),
    move,
    remove: members
      .filter((member) => member.generated && !candidate.has(member.itemId))
      .map((member) => member.itemId)
      .sort(),
  };
}

export async function buildGeneratedCollectionPreviewInTransaction(
  tx: Sql,
  input: {
    collectionId: string;
    definition: unknown;
    sourceEvidence: unknown;
  },
): Promise<GeneratedPreviewResult> {
  const collectionId = canonicalUuid(input.collectionId, "collectionId");
  const definition = normalizeGeneratedFilter(input.definition);
  const sourceEvidence = normalizeGeneratedSourceEvidence(input.sourceEvidence);
  const filterFingerprint = generatedFilterFingerprint(definition);
  const sourceEvidenceChecksum =
    generatedSourceEvidenceChecksum(sourceEvidence);
  const definitionChecksum = generatedDefinitionChecksum(
    definition,
    sourceEvidence,
  );

  const [collection] = await tx`
      SELECT id,version,request_id
      FROM review_collections
      WHERE owner_key=${OWNER} AND id=${collectionId}
    `;
  if (!collection) throw new WorkspaceError("Collection not found.", 404);
  if (String(collection.request_id) === MOVEMENT_REVIEW_COLLECTION_REQUEST_ID)
    throw new WorkspaceError(
      "Movement Review is managed by its dedicated workflow. Open Movement Review to change it.",
      409,
    );
  const generatedSchema = await hasGeneratedCollectionSchema(tx);
  if (!generatedSchema)
    throw new WorkspaceError(
      "Generated collections are unavailable on this schema.",
      409,
    );
  const memberRows = await tx`
      SELECT item_id,origin,position
      FROM review_collection_members
      WHERE owner_key=${OWNER} AND collection_id=${collectionId}
        AND member_status='active'
      ORDER BY position,id
    `;
  const currentMembers = memberRows.map((row) => ({
    itemId: String(row.item_id),
    generated: row.origin === "generated",
    position: Number(row.position),
  }));
  const currentSource = await generatedSourceIsCurrent(tx, sourceEvidence);
  const status = currentSource ? "ok" : "missing_canonical_mapping";
  let candidateRows: Array<{
    id: string;
    version: number;
    status: string;
    explanation: string;
  }> = [];
  if (currentSource) {
    const direction =
      definition.sort[0].direction === "asc" ? tx`ASC` : tx`DESC`;
    const rows = await tx`
        SELECT c.id,c.version,c.status
        FROM content_items c
        WHERE c.owner_key=${OWNER} AND c.status='active' AND c.kind <> 'Review'
          AND c.review_stage=${definition.clauses[0].value}
          AND NOT EXISTS (
            SELECT 1 FROM review_collection_members m
            WHERE m.owner_key=c.owner_key AND m.collection_id=${collectionId}
              AND m.item_id=c.id AND m.origin='manual'
          )
        ORDER BY c.review_priority ${direction} NULLS LAST,c.id ASC
        LIMIT ${definition.limit + 1}
      `;
    candidateRows = rows.map((row) => ({
      id: String(row.id),
      version: Number(row.version),
      status: String(row.status),
      explanation: `Review stage equals “${definition.clauses[0].value}”; priority sorted ${definition.sort[0].direction === "asc" ? "lowest first" : "highest first"}.`,
    }));
  }
  const candidates: GeneratedCandidates = {
    version: 1,
    definitionChecksum,
    sourceEvidenceChecksum,
    items: candidateRows.slice(0, definition.limit).map((row, ordinal) => ({
      itemId: row.id,
      itemVersion: row.version,
      itemStatus: row.status as "active" | "archived",
      ordinal,
      explanation: row.explanation,
    })),
  };
  const descriptor: GeneratedPreviewDescriptor = {
    version: 1,
    collectionId,
    collectionVersion: Number(collection.version),
    definitionChecksum,
    sourceEvidenceChecksum,
    candidates,
    limited: candidateRows.length > definition.limit,
    diff: currentSource
      ? diffFor(
          currentMembers,
          candidates.items.map((item) => item.itemId),
        )
      : {
          add: [],
          retain: currentMembers.map((member) => member.itemId).sort(),
          remove: [],
          move: [],
        },
  };
  return {
    status,
    filterFingerprint,
    sourceEvidence,
    preview: {
      ...descriptor,
      candidateFingerprint: generatedCandidateFingerprint(candidates),
      previewFingerprint: generatedPreviewFingerprint(descriptor),
    },
  };
}

export async function previewGeneratedCollection(input: {
  collectionId: string;
  definition: unknown;
  sourceEvidence?: unknown;
  sourceNote?: { id: string; version: number };
}): Promise<GeneratedPreviewResult> {
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    if (input.sourceEvidence !== undefined)
      return buildGeneratedCollectionPreviewInTransaction(tx, {
        ...input,
        sourceEvidence: input.sourceEvidence,
      });
    if (!input.sourceNote)
      return buildGeneratedCollectionPreviewInTransaction(tx, {
        ...input,
        sourceEvidence: {
          version: 1,
          status: "resolved",
          queryText: "",
          queryChecksum: sha256(""),
          sourceItemId: null,
          sourceItemVersion: null,
          sourceItemChecksum: null,
          unmappedProperties: [],
        },
      });
    const { id, version } = input.sourceNote;
    const [note] = await tx`
      SELECT id, version,
        CASE WHEN octet_length(body) <= ${GENERATED_QUERY_MAX_BYTES} THEN body END AS body
      FROM content_items
      WHERE owner_key=${OWNER} AND id=${id} AND kind='Note' AND status='active'
    `;
    if (!note) throw new WorkspaceError("Source note not found.", 404);
    if (Number(note.version) !== version)
      throw new WorkspaceError(
        "The source note changed. Select it again.",
        409,
      );
    if (typeof note.body !== "string") fail("Source note is too large.");
    const queryText = String(note.body);
    const checksum = sha256(queryText);
    return buildGeneratedCollectionPreviewInTransaction(tx, {
      collectionId: input.collectionId,
      definition: input.definition,
      sourceEvidence: {
        version: 1,
        status: "resolved",
        queryText,
        queryChecksum: checksum,
        sourceItemId: String(note.id),
        sourceItemVersion: version,
        sourceItemChecksum: checksum,
        unmappedProperties: [],
      },
    });
  });
}
