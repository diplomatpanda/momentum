import { createHash } from "node:crypto";
import { getDb, newEntityId } from "./client";
import { WorkspaceError } from "../workspace";
import type {
  ReviewCollectionActionResult,
  ReviewCollectionDecision,
  GeneratedCollectionMetadataView,
  ReviewCollectionMemberView,
  ReviewCollectionCandidate,
  ReviewCollectionStatus,
  ReviewCollectionView,
} from "../collections";

type Sql = ReturnType<typeof getDb>["sql"];
type Row = Record<string, unknown>;
type ReceiptMetadata = {
  collectionId: string;
  collectionVersion: number;
};

const OWNER = "local";
// This identity is persisted in review_collections.request_id by Movement
// Review. API views expose only the derived managed kind, never this value.
export const MOVEMENT_REVIEW_COLLECTION_REQUEST_ID =
  "a5d4c5cf-c90e-4025-9d1a-ad4194f1aef7";
const conflict = (message: string): never => {
  throw new WorkspaceError(message, 409);
};
const missing = (message: string): never => {
  throw new WorkspaceError(message, 404);
};

function text(value: unknown) {
  return String(value ?? "");
}

function date(value: unknown) {
  return value instanceof Date ? value.toISOString() : String(value);
}

function hashPayload(payload: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(payload), "utf8")
    .digest("hex");
}

function collection(row: Row) {
  return {
    id: text(row.id),
    name: text(row.name),
    managed:
      text(row.request_id) === MOVEMENT_REVIEW_COLLECTION_REQUEST_ID
        ? ("movement" as const)
        : null,
    kind:
      row.collection_kind === "managed"
        ? ("managed" as const)
        : row.collection_kind === "generated"
          ? ("generated" as const)
          : ("manual" as const),
    status: text(row.status) as ReviewCollectionStatus,
    version: Number(row.version),
    updatedAt: date(row.updated_at),
    itemCount: Number(row.item_count ?? 0),
    archivedItemCount: Number(row.archived_item_count ?? 0),
    pendingCount: Number(row.pending_count ?? 0),
  };
}

function member(row: Row): ReviewCollectionMemberView {
  return {
    id: text(row.id),
    itemId: text(row.item_id),
    position: Number(row.position),
    itemVersion: Number(row.item_version),
    itemStatus: text(row.item_status) as "active" | "archived",
    memberStatus: text(row.member_status) as "active" | "removed",
    origin: row.origin === "generated" ? "generated" : "manual",
    decision: text(row.decision) as ReviewCollectionDecision,
    decisionAt: row.decision_at ? date(row.decision_at) : null,
    version: Number(row.member_version),
    item: {
      id: text(row.item_id),
      title: text(row.item_title),
      kind: text(row.item_kind),
      status: text(row.current_item_status) as "active" | "archived",
      version: Number(row.current_item_version),
    },
  };
}

export async function hasGeneratedCollectionSchema(tx: Sql) {
  const rows = await tx`
    SELECT EXISTS (
      SELECT 1
      FROM schema_migrations
      WHERE id='0038_generated_collection_persistence'
    ) AND to_regclass('public.review_collection_refresh_proofs') IS NOT NULL AS present
  `;
  return rows[0]?.present === true;
}

export async function readCollection(
  tx: Sql,
  id: string,
  lock = false,
): Promise<ReviewCollectionView | null> {
  const lockSql = lock ? tx` FOR UPDATE` : tx``;
  const generatedSchema = await hasGeneratedCollectionSchema(tx);
  const metadataSql = generatedSchema
    ? tx`,generated_definition,generated_filter_fingerprint,generated_source_evidence,
          generated_source_evidence_checksum,generated_preview_fingerprint,generated_refreshed_at`
    : tx``;
  const rows = await tx`
    SELECT rc.id,rc.name,rc.request_id,rc.status,rc.version,rc.updated_at,
           CASE WHEN rc.request_id=${MOVEMENT_REVIEW_COLLECTION_REQUEST_ID} THEN 'managed'
                WHEN EXISTS (SELECT 1 FROM review_collection_members gm
                             WHERE gm.owner_key=rc.owner_key AND gm.collection_id=rc.id
                               AND gm.member_status='active' AND gm.origin='generated') THEN 'generated'
                ELSE 'manual' END AS collection_kind,
           (SELECT COUNT(*)::int FROM review_collection_members m
            WHERE m.owner_key=rc.owner_key AND m.collection_id=rc.id
              AND m.member_status='active') AS item_count,
           (SELECT COUNT(*)::int FROM review_collection_members m
            WHERE m.owner_key=rc.owner_key AND m.collection_id=rc.id
              AND m.member_status='active' AND m.item_status='archived') AS archived_item_count,
           (SELECT COUNT(*)::int FROM review_collection_members m
            WHERE m.owner_key=rc.owner_key AND m.collection_id=rc.id
              AND m.member_status='active' AND m.decision='pending') AS pending_count
           ${metadataSql}
    FROM review_collections rc
    WHERE rc.owner_key=${OWNER} AND rc.id=${id}${lockSql}
  `;
  if (!rows[0]) return null;
  const originSql = generatedSchema ? tx`m.origin,` : tx``;
  const rowsMembers = await tx`
    SELECT m.id,m.item_id,m.position,m.item_version,m.item_status,
           ${originSql}
           m.member_status,m.decision,m.decision_at,m.version AS member_version,
           c.title AS item_title,c.kind AS item_kind,c.status AS current_item_status,
           c.version AS current_item_version
    FROM review_collection_members m
    JOIN content_items c
      ON c.owner_key=m.owner_key AND c.id=m.item_id
    WHERE m.owner_key=${OWNER} AND m.collection_id=${id}
    ORDER BY CASE WHEN m.member_status='active' THEN 0 ELSE 1 END,
             m.position,m.id
  `;
  return {
    ...collection(rows[0]),
    generated: generatedMetadata(rows[0]),
    members: rowsMembers.map(member),
  };
}

export async function listReviewCollections() {
  const { sql } = getDb();
  const rows = await sql`
    SELECT rc.id,rc.name,rc.request_id,rc.status,rc.version,rc.updated_at,
           CASE WHEN rc.request_id=${MOVEMENT_REVIEW_COLLECTION_REQUEST_ID} THEN 'managed'
                WHEN EXISTS (SELECT 1 FROM review_collection_members gm
                             WHERE gm.owner_key=rc.owner_key AND gm.collection_id=rc.id
                               AND gm.member_status='active' AND gm.origin='generated') THEN 'generated'
                ELSE 'manual' END AS collection_kind,
           (SELECT COUNT(*)::int FROM review_collection_members m
            WHERE m.owner_key=rc.owner_key AND m.collection_id=rc.id
              AND m.member_status='active') AS item_count,
           (SELECT COUNT(*)::int FROM review_collection_members m
            WHERE m.owner_key=rc.owner_key AND m.collection_id=rc.id
              AND m.member_status='active' AND m.item_status='archived') AS archived_item_count,
           (SELECT COUNT(*)::int FROM review_collection_members m
            WHERE m.owner_key=rc.owner_key AND m.collection_id=rc.id
              AND m.member_status='active' AND m.decision='pending') AS pending_count
    FROM review_collections rc
    WHERE rc.owner_key=${OWNER}
    ORDER BY CASE WHEN status='active' THEN 0 ELSE 1 END, updated_at DESC,id
  `;
  return rows.map(collection);
}

/** Return bounded owner metadata without exposing authored source-query text. */
function generatedMetadata(row: Row): GeneratedCollectionMetadataView | null {
  if (!row.generated_definition) return null;
  const definition = row.generated_definition;
  const evidence = row.generated_source_evidence;
  if (
    typeof definition !== "object" ||
    definition === null ||
    Array.isArray(definition) ||
    typeof evidence !== "object" ||
    evidence === null ||
    Array.isArray(evidence)
  )
    throw new Error("Generated collection metadata is invalid.");
  const source = evidence as Record<string, unknown>;
  const queryText =
    typeof source.queryText === "string" ? source.queryText : "";
  const rawUnmapped = Array.isArray(source.unmappedProperties)
    ? source.unmappedProperties
    : [];
  const unmappedProperties = rawUnmapped.slice(0, 16).flatMap((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const value = entry as Record<string, unknown>;
    if (
      typeof value.name !== "string" ||
      typeof value.operator !== "string" ||
      typeof value.value !== "string"
    )
      return [];
    return [
      {
        name: value.name.slice(0, 200),
        operator: value.operator.slice(0, 200),
        value: value.value.slice(0, 200),
      },
    ];
  });
  return {
    collectionId: text(row.id),
    collectionVersion: Number(row.version),
    definition: definition as Record<string, unknown>,
    filterFingerprint: text(row.generated_filter_fingerprint),
    sourceEvidence: {
      status: source.status === "resolved" ? "resolved" : "unresolved",
      queryChecksum: text(source.queryChecksum),
      queryText: {
        redacted: true,
        byteLength: new TextEncoder().encode(queryText).byteLength,
      },
      sourceItemId:
        typeof source.sourceItemId === "string" ? source.sourceItemId : null,
      sourceItemVersion:
        typeof source.sourceItemVersion === "number"
          ? source.sourceItemVersion
          : null,
      sourceItemChecksum:
        typeof source.sourceItemChecksum === "string"
          ? source.sourceItemChecksum
          : null,
      unmappedProperties,
    },
    sourceEvidenceChecksum: text(row.generated_source_evidence_checksum),
    previewFingerprint: text(row.generated_preview_fingerprint),
    refreshedAt: date(row.generated_refreshed_at),
  };
}

export async function listReviewCollectionCandidates(
  query = "",
): Promise<ReviewCollectionCandidate[]> {
  const { sql } = getDb();
  const normalizedQuery = query.trim().slice(0, 200);
  const searchSql = normalizedQuery
    ? sql`AND (title ILIKE ${`%${normalizedQuery}%`} OR kind ILIKE ${`%${normalizedQuery}%`})`
    : sql``;
  const rows = await sql`
    SELECT id,title,kind,status,version
    FROM content_items
    WHERE owner_key=${OWNER} AND status='active' AND kind <> 'Review'
      ${searchSql}
    ORDER BY updated_at DESC,id
    LIMIT 100
  `;
  return rows.map((row) => ({
    id: text(row.id),
    title: text(row.title),
    kind: text(row.kind),
    status: text(row.status) as "active" | "archived",
    version: Number(row.version),
  }));
}

async function receipt(
  tx: Sql,
  requestId: string,
  payloadHash: string,
): Promise<ReceiptMetadata | null> {
  const rows = await tx`
    SELECT payload_hash,result
    FROM review_collection_action_receipts
    WHERE owner_key=${OWNER} AND request_id=${requestId}
  `;
  if (!rows[0]) return null;
  if (text(rows[0].payload_hash) !== payloadHash)
    conflict("This request ID belongs to a different collection action.");
  const result = rows[0].result as Partial<ReceiptMetadata>;
  if (
    typeof result.collectionId !== "string" ||
    !Number.isSafeInteger(result.collectionVersion)
  )
    throw new Error("Collection action receipt is invalid.");
  return {
    collectionId: result.collectionId,
    collectionVersion: Number(result.collectionVersion),
  };
}

async function saveReceipt(
  tx: Sql,
  requestId: string,
  collectionId: string,
  action: string,
  payloadHash: string,
  result: ReceiptMetadata,
) {
  await tx`
    INSERT INTO review_collection_action_receipts
      (owner_key,request_id,collection_id,action,payload_hash,result)
    VALUES
      (${OWNER},${requestId},${collectionId},${action},${payloadHash},
       ${JSON.stringify({
         ...result,
         collectionId: collectionId.toLowerCase(),
       })}::text::jsonb)
  `;
}

async function assertCollectionVersion(row: Row, expected: number) {
  if (!Number.isSafeInteger(expected) || Number(row.version) !== expected)
    conflict("This collection changed. Reload before retrying.");
  if (row.status === "archived")
    conflict("Restore the collection before changing its members.");
}

async function activeBounds(tx: Sql, collectionId: string) {
  const rows = await tx`
    SELECT COALESCE(MAX(position),0)::int AS max_position,
           COUNT(*)::int AS count
    FROM review_collection_members
    WHERE owner_key=${OWNER} AND collection_id=${collectionId}
      AND member_status='active'
  `;
  return {
    max: Number(rows[0]?.max_position ?? 0),
    count: Number(rows[0]?.count ?? 0),
  };
}

async function shiftForInsert(
  tx: Sql,
  collectionId: string,
  from: number,
  excludeId?: string,
) {
  const bounds = await activeBounds(tx, collectionId);
  if (bounds.count === 0) return;
  const offset = bounds.max + bounds.count + 1;
  await tx`
    UPDATE review_collection_members
    SET position=position+${offset}
    WHERE owner_key=${OWNER} AND collection_id=${collectionId}
      AND member_status='active' AND position >= ${from}
      ${excludeId ? tx`AND id <> ${excludeId}` : tx``}
  `;
  await tx`
    UPDATE review_collection_members
    SET position=position-${offset - 1}
    WHERE owner_key=${OWNER} AND collection_id=${collectionId}
      AND member_status='active' AND position >= ${from + offset}
      ${excludeId ? tx`AND id <> ${excludeId}` : tx``}
  `;
}

async function reorderMembers(
  tx: Sql,
  collectionId: string,
  orderedItemIds: string[],
) {
  const rows = await tx`
    SELECT id,item_id,position
    FROM review_collection_members
    WHERE owner_key=${OWNER} AND collection_id=${collectionId}
      AND member_status='active'
    ORDER BY position,id
  `;
  const current = rows.map((row) => text(row.item_id));
  if (
    orderedItemIds.length !== current.length ||
    new Set(orderedItemIds).size !== orderedItemIds.length ||
    orderedItemIds.some((id) => !current.includes(id))
  )
    conflict("Reorder must include each active collection item exactly once.");
  if (!rows.length) return;
  const offset =
    Math.max(...rows.map((row) => Number(row.position))) + rows.length + 1;
  await tx`
    UPDATE review_collection_members
    SET position=position+${offset}
    WHERE owner_key=${OWNER} AND collection_id=${collectionId}
      AND member_status='active'
  `;
  for (const [index, itemId] of orderedItemIds.entries()) {
    await tx`
      UPDATE review_collection_members
      SET position=${index + 1},version=version+1,updated_at=now()
      WHERE owner_key=${OWNER} AND collection_id=${collectionId}
        AND item_id=${itemId} AND member_status='active'
    `;
  }
}

async function replayResult(
  tx: Sql,
  metadata: ReceiptMetadata,
): Promise<ReviewCollectionActionResult> {
  const view = await readCollection(tx, metadata.collectionId, true);
  if (!view) throw new WorkspaceError("Collection not found.", 404);
  return { collection: view };
}

export async function createReviewCollection(input: {
  requestId: string;
  name: string;
}) {
  const payload = { action: "create", name: input.name.trim() };
  const payloadHash = hashPayload(payload);
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${input.requestId},725))`;
    const replay = await receipt(tx, input.requestId, payloadHash);
    if (replay) return replayResult(tx, replay);
    if (!payload.name)
      throw new WorkspaceError("Collection name is required.", 400);
    const id = newEntityId("collection", input.requestId);
    await tx`
      INSERT INTO review_collections(id,owner_key,request_id,name)
      VALUES(${id},${OWNER},${input.requestId},${payload.name})
    `;
    const view = await readCollection(tx, id);
    if (!view) throw new Error("Collection was not created.");
    const result = { collection: view };
    await saveReceipt(tx, input.requestId, id, "create", payloadHash, {
      collectionId: id,
      collectionVersion: view.version,
    });
    return result;
  });
}

export async function getReviewCollection(id: string) {
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", (tx) =>
    readCollection(tx, id),
  );
}

export async function mutateReviewCollection(input: {
  collectionId: string;
  requestId: string;
  action: "add" | "remove" | "reorder" | "decision" | "archive" | "restore";
  collectionVersion: number;
  itemId?: string;
  itemVersion?: number;
  memberVersion?: number;
  position?: number;
  orderedItemIds?: string[];
  decision?: ReviewCollectionDecision;
}) {
  const payload = {
    action: input.action,
    collectionId: input.collectionId,
    collectionVersion: input.collectionVersion,
    ...(input.itemId ? { itemId: input.itemId } : {}),
    ...(input.itemVersion !== undefined
      ? { itemVersion: input.itemVersion }
      : {}),
    ...(input.memberVersion !== undefined
      ? { memberVersion: input.memberVersion }
      : {}),
    ...(input.position !== undefined ? { position: input.position } : {}),
    ...(input.orderedItemIds ? { orderedItemIds: input.orderedItemIds } : {}),
    ...(input.decision ? { decision: input.decision } : {}),
  };
  const payloadHash = hashPayload(payload);
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${input.requestId},725))`;
    const replay = await receipt(tx, input.requestId, payloadHash);
    if (replay) return replayResult(tx, replay);
    const rows = await tx`
      SELECT id,name,request_id,status,version,updated_at
      FROM review_collections
      WHERE owner_key=${OWNER} AND id=${input.collectionId}
      FOR UPDATE
    `;
    if (!rows[0]) missing("Collection not found.");
    const current = rows[0] as Row;
    if (text(current.request_id) === MOVEMENT_REVIEW_COLLECTION_REQUEST_ID)
      conflict(
        "Movement Review is managed by its dedicated workflow. Open Movement Review to change it.",
      );
    const generatedSchema = await hasGeneratedCollectionSchema(tx);
    const generatedOrder =
      generatedSchema && ["add", "remove", "reorder"].includes(input.action)
        ? await tx`
          SELECT item_id,position FROM review_collection_members
          WHERE owner_key=${OWNER} AND collection_id=${input.collectionId}
            AND member_status='active' AND origin='generated'
          ORDER BY position,id
        `
        : [];
    if (input.action === "restore") {
      if (
        !Number.isSafeInteger(input.collectionVersion) ||
        Number(current.version) !== input.collectionVersion
      )
        conflict("This collection changed. Reload before retrying.");
      await tx`UPDATE review_collections SET status='active',version=version+1,updated_at=now() WHERE owner_key=${OWNER} AND id=${input.collectionId}`;
    } else if (input.action === "archive") {
      if (
        !Number.isSafeInteger(input.collectionVersion) ||
        Number(current.version) !== input.collectionVersion
      )
        conflict("This collection changed. Reload before retrying.");
      await tx`UPDATE review_collections SET status='archived',version=version+1,updated_at=now() WHERE owner_key=${OWNER} AND id=${input.collectionId}`;
    } else {
      await assertCollectionVersion(current, input.collectionVersion);
      if (input.action === "add") {
        if (!input.itemId || !Number.isSafeInteger(input.itemVersion))
          throw new WorkspaceError(
            "Provide the current Library item version.",
            400,
          );
        const items =
          await tx`SELECT id,version,status FROM content_items WHERE owner_key=${OWNER} AND id=${input.itemId} AND kind <> 'Review' FOR SHARE`;
        if (!items[0]) missing("Library item not found.");
        if (items[0].status !== "active")
          conflict("Restore the Library item before adding it.");
        const itemVersion = input.itemVersion as number;
        if (Number(items[0].version) !== itemVersion)
          conflict("The Library item changed. Reload before adding it.");
        const bounds = await activeBounds(tx, input.collectionId);
        const pinEnd = generatedOrder[0]?.position ?? bounds.max + 1;
        const requested = input.position ?? pinEnd;
        if (
          !Number.isSafeInteger(requested) ||
          requested < 1 ||
          requested > pinEnd
        )
          throw new WorkspaceError("Collection position is out of range.", 400);
        const existing =
          await tx`SELECT id,position,member_status FROM review_collection_members WHERE owner_key=${OWNER} AND collection_id=${input.collectionId} AND item_id=${input.itemId} FOR UPDATE`;
        if (existing[0]?.member_status === "active") {
          await tx`UPDATE review_collection_members
            SET position=${bounds.max + bounds.count + 1}
            WHERE owner_key=${OWNER} AND id=${existing[0].id}`;
        }
        await shiftForInsert(
          tx,
          input.collectionId,
          requested,
          existing[0]?.id ? text(existing[0].id) : undefined,
        );
        if (existing[0]) {
          if (generatedSchema) {
            await tx`UPDATE review_collection_members
              SET position=${requested},item_version=${itemVersion},item_status='active',member_status='active',origin='manual',version=version+1,updated_at=now()
              WHERE owner_key=${OWNER} AND id=${existing[0].id}`;
          } else {
            await tx`UPDATE review_collection_members
              SET position=${requested},item_version=${itemVersion},item_status='active',member_status='active',version=version+1,updated_at=now()
              WHERE owner_key=${OWNER} AND id=${existing[0].id}`;
          }
        } else {
          await tx`INSERT INTO review_collection_members
            (id,owner_key,collection_id,item_id,position,item_version,item_status)
            VALUES(${crypto.randomUUID()},${OWNER},${input.collectionId},${input.itemId},${requested},${itemVersion},'active')`;
        }
        await tx`UPDATE review_collections SET version=version+1,updated_at=now() WHERE owner_key=${OWNER} AND id=${input.collectionId}`;
      } else if (input.action === "remove") {
        if (!input.itemId || !Number.isSafeInteger(input.memberVersion))
          throw new WorkspaceError(
            "Provide the item and current member version.",
            400,
          );
        if (generatedOrder.some((row) => row.item_id === input.itemId))
          conflict(
            "Change the item's Stage or collection rule before refreshing its membership.",
          );
        const members =
          await tx`SELECT id,version,member_status FROM review_collection_members
          WHERE owner_key=${OWNER} AND collection_id=${input.collectionId} AND item_id=${input.itemId} FOR UPDATE`;
        if (!members[0]) missing("Collection item not found.");
        if (members[0].member_status !== "active")
          conflict("This collection item is already removed.");
        if (Number(members[0].version) !== input.memberVersion)
          conflict("This collection item changed. Reload before removing it.");
        await tx`UPDATE review_collection_members
          SET member_status='removed',version=version+1,updated_at=now()
          WHERE owner_key=${OWNER} AND id=${members[0].id}`;
        await tx`UPDATE review_collections SET version=version+1,updated_at=now() WHERE owner_key=${OWNER} AND id=${input.collectionId}`;
      } else if (input.action === "reorder") {
        if (!input.orderedItemIds)
          throw new WorkspaceError("Provide the full collection order.", 400);
        if (
          generatedOrder.length &&
          generatedOrder.some(
            ({ item_id }, index) =>
              input.orderedItemIds!.at(index - generatedOrder.length) !==
              item_id,
          )
        )
          conflict("Priority sets the order of generated members.");
        await reorderMembers(tx, input.collectionId, input.orderedItemIds);
        await tx`UPDATE review_collections SET version=version+1,updated_at=now() WHERE owner_key=${OWNER} AND id=${input.collectionId}`;
      } else {
        if (
          !input.itemId ||
          !input.decision ||
          !Number.isSafeInteger(input.memberVersion) ||
          !Number.isSafeInteger(input.itemVersion)
        )
          throw new WorkspaceError(
            "Provide the item, member, and Library versions.",
            400,
          );
        const members =
          await tx`SELECT * FROM review_collection_members WHERE owner_key=${OWNER} AND collection_id=${input.collectionId} AND item_id=${input.itemId} FOR UPDATE`;
        if (!members[0]) missing("Collection item not found.");
        if (members[0].member_status !== "active")
          conflict("Restore the collection item before deciding it.");
        if (Number(members[0].version) !== input.memberVersion)
          conflict("This collection item changed. Reload before deciding it.");
        const itemVersion = input.itemVersion as number;
        const items =
          await tx`SELECT version,status FROM content_items WHERE owner_key=${OWNER} AND id=${input.itemId} FOR SHARE`;
        if (!items[0]) missing("Library item not found.");
        if (
          Number(items[0].version) !== itemVersion ||
          Number(items[0].version) !== Number(members[0].item_version)
        )
          conflict("The Library item changed. Reload before deciding it.");
        await tx`UPDATE review_collection_members
          SET decision=${input.decision},decision_at=now(),version=version+1,updated_at=now()
          WHERE owner_key=${OWNER} AND id=${members[0].id}`;
        await tx`UPDATE review_collections SET version=version+1,updated_at=now() WHERE owner_key=${OWNER} AND id=${input.collectionId}`;
      }
    }
    const view = await readCollection(tx, input.collectionId);
    if (!view) throw new Error("Collection disappeared during mutation.");
    const result = { collection: view };
    await saveReceipt(
      tx,
      input.requestId,
      input.collectionId,
      input.action,
      payloadHash,
      {
        collectionId: input.collectionId,
        collectionVersion: view.version,
      },
    );
    return result;
  });
}
