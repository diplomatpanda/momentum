import { currentWorkspaceWeek } from "../weekly-shortlist";
import { createHash } from "node:crypto";
import { getDb } from "./client";
import { WorkspaceError } from "../workspace";
import {
  tagsWithLibraryNoteSubtype,
  type LibraryNoteSubtype,
  type LibraryNoteSubtypes,
} from "../library-note";
import { insertProjectTx, insertQuestTx, type WorkspaceTx } from "./workspace";
import { setWorkspaceLinkInTransaction } from "./workspace-library";
import {
  MAX_MOVEMENT_REVIEW_ENTRIES,
  extractOriginalUrl,
  type MovementReviewEntry,
} from "../movement-review-import";
import {
  lockMovementReview,
  MOVEMENT_REVIEW_RETENTION_MS,
} from "../movement-review-purge";
import type { ContentItem } from "./schema";
import { MOVEMENT_REVIEW_COLLECTION_REQUEST_ID } from "./review-collections";

type Sql = ReturnType<typeof getDb>["sql"];
type Row = Record<string, unknown>;
const OWNER = "local";
const REVIEW_COLLECTION_REQUEST_ID = MOVEMENT_REVIEW_COLLECTION_REQUEST_ID;

const asText = (value: unknown) => String(value ?? "");
const asDate = (value: unknown) =>
  value instanceof Date ? value.toISOString() : asText(value);
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");

export type MovementReviewItem = {
  id: string;
  contentItemId: string;
  canonicalSourceItemId: string | null;
  title: string;
  body: string;
  kind: string;
  sourceId: string;
  sourcePath: string | null;
  sourceName: string | null;
  sourceChecksum: string;
  sourceVersion: number;
  occurrenceKey: string;
  position: number;
  rawText: string;
  checked: boolean;
  unresolvedReference: boolean;
  state: "pending" | "kept" | "deferred" | "deleted";
  version: number;
  archivedAt: string | null;
  deleteAfter: string | null;
  archivedFromState: "pending" | "kept" | "deferred" | null;
  itemVersion: number;
  itemStatus: "active" | "archived";
  originalUrl: string | null;
  createdAt: string;
  updatedAt: string;
};

function mapItem(row: Row): MovementReviewItem {
  const archivedAt = row.archived_at ? new Date(asDate(row.archived_at)) : null;
  return {
    id: asText(row.id),
    contentItemId: asText(row.content_item_id),
    canonicalSourceItemId: row.canonical_source_item_id
      ? asText(row.canonical_source_item_id)
      : null,
    title: asText(row.title),
    body: asText(row.body),
    kind: asText(row.kind),
    sourceId: asText(row.source_id),
    sourcePath: row.source_path ? asText(row.source_path) : null,
    sourceName: row.source_name ? asText(row.source_name) : null,
    sourceChecksum: asText(row.source_checksum),
    sourceVersion: Number(row.source_version),
    occurrenceKey: asText(row.occurrence_key),
    position: Number(row.position),
    rawText: asText(row.raw_text),
    checked: row.checked === true,
    unresolvedReference: row.unresolved_reference === true,
    archivedAt: archivedAt?.toISOString() ?? null,
    deleteAfter: archivedAt
      ? new Date(
          archivedAt.valueOf() + MOVEMENT_REVIEW_RETENTION_MS,
        ).toISOString()
      : null,
    archivedFromState: row.archived_from_state
      ? (asText(
          row.archived_from_state,
        ) as MovementReviewItem["archivedFromState"])
      : null,
    state:
      row.member_status === "removed"
        ? "deleted"
        : row.decision === "accepted"
          ? "kept"
          : row.decision === "deferred"
            ? "deferred"
            : "pending",
    version: Number(row.review_version),
    itemVersion: Number(row.item_version),
    itemStatus: asText(row.item_status) as "active" | "archived",
    originalUrl: row.original_url ? asText(row.original_url) : null,
    createdAt: asDate(row.created_at),
    updatedAt: asDate(row.updated_at),
  };
}

/** Keep the web/library contract camelCase even though postgres rows are snake_case. */
function mapContentItem(row: Row): ContentItem {
  return {
    id: asText(row.id),
    ownerKey: asText(row.owner_key),
    requestId: asText(row.request_id),
    kind: asText(row.kind),
    title: asText(row.title),
    body: asText(row.body),
    originalUrl: row.original_url == null ? null : asText(row.original_url),
    originalBody: row.original_body == null ? null : asText(row.original_body),
    tags: Array.isArray(row.tags) ? row.tags.map(String) : [],
    status: asText(row.status) as "active" | "archived",
    capturedAt:
      row.captured_at instanceof Date
        ? row.captured_at
        : new Date(asText(row.captured_at)),
    archivedAt:
      row.archived_at instanceof Date
        ? row.archived_at
        : row.archived_at == null
          ? null
          : new Date(asText(row.archived_at)),
    createdAt:
      row.created_at instanceof Date
        ? row.created_at
        : new Date(asText(row.created_at)),
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at
        : new Date(asText(row.updated_at)),
    version: Number(row.version),
  };
}

async function resolveConversionSource(
  tx: Sql,
  current: MovementReviewItem,
  now: string,
) {
  let sourceContentItemId = current.canonicalSourceItemId;
  if (!sourceContentItemId) {
    const currentKind = await tx`
      SELECT kind FROM content_items
      WHERE owner_key=${OWNER} AND id=${current.contentItemId}
      FOR UPDATE
    `;
    if (currentKind[0] && asText(currentKind[0].kind) !== "Review")
      sourceContentItemId = current.contentItemId;
  }
  if (!sourceContentItemId) {
    sourceContentItemId = crypto.randomUUID();
    await tx`INSERT INTO content_items (id,owner_key,request_id,kind,title,body,status,captured_at,created_at,updated_at,version)
      VALUES (${sourceContentItemId},${OWNER},${crypto.randomUUID()},'Note',${current.title},${current.body},'active',${now},${now},${now},1)`;
  }
  const sourceKind =
    await tx`SELECT kind FROM content_items WHERE owner_key=${OWNER} AND id=${sourceContentItemId} FOR UPDATE`;
  if (!sourceKind[0] || asText(sourceKind[0].kind) === "Review")
    throw new WorkspaceError(
      "A conversion source must be a non-Review Library item.",
      409,
    );
  return sourceContentItemId;
}

const itemSelect = (tx: Sql) => tx`
  SELECT r.id,r.content_item_id,r.canonical_source_item_id,r.source_id,r.source_checksum,r.source_version,r.occurrence_key,
         COALESCE(m.position,r.position) AS position,r.position AS source_position,
         m.member_status,m.decision,
         r.raw_text,r.checked,r.unresolved_reference,r.state AS review_state,r.archived_from_state,r.archived_at,
         r.version AS review_version,r.created_at,r.updated_at,
         c.title,c.body,c.kind,c.original_url,c.version AS item_version,c.status AS item_status,
         s.source_path,s.source_name
  FROM movement_review_items r JOIN content_items c
    ON c.owner_key=r.owner_key AND c.id=r.content_item_id
  JOIN movement_review_sources s ON s.owner_key=r.owner_key AND s.source_id=r.source_id
    AND s.source_checksum=r.source_checksum AND s.source_version=r.source_version
  LEFT JOIN review_collections mc ON mc.owner_key=r.owner_key AND mc.request_id=${REVIEW_COLLECTION_REQUEST_ID} AND mc.status='active'
  LEFT JOIN review_collection_members m ON m.owner_key=r.owner_key AND m.collection_id=mc.id AND m.item_id=r.content_item_id`;

export async function listMovementReview(
  options: {
    state?: string;
    limit?: number;
    sort?: "queue" | "oldest";
    excludeScratch?: boolean;
  } = {},
) {
  const { sql } = getDb();
  const state =
    options.state &&
    ["pending", "kept", "deferred", "deleted"].includes(options.state)
      ? options.state
      : null;
  const limit = Math.min(Math.max(options.limit ?? 100, 1), 500);
  const scratchFilter = options.excludeScratch
    ? sql`AND NOT (c.tags @> ARRAY['scratch']::text[])`
    : sql``;
  const rows = await sql`
    SELECT r.id,r.content_item_id,r.canonical_source_item_id,r.source_id,r.source_checksum,r.source_version,r.occurrence_key,
      COALESCE(m.position,r.position) AS position,r.position AS source_position,
      m.member_status,m.decision,r.raw_text,r.checked,r.unresolved_reference,r.state AS review_state,r.archived_from_state,r.archived_at,
      r.version AS review_version,r.created_at,r.updated_at,c.title,c.body,c.kind,c.original_url,
      s.source_path,s.source_name,
      c.version AS item_version,c.status AS item_status
    FROM movement_review_items r JOIN content_items c ON c.owner_key=r.owner_key AND c.id=r.content_item_id
    JOIN movement_review_sources s ON s.owner_key=r.owner_key AND s.source_id=r.source_id
      AND s.source_checksum=r.source_checksum AND s.source_version=r.source_version
    LEFT JOIN review_collections mc ON mc.owner_key=r.owner_key AND mc.request_id=${REVIEW_COLLECTION_REQUEST_ID} AND mc.status='active'
    LEFT JOIN review_collection_members m ON m.owner_key=r.owner_key AND m.collection_id=mc.id AND m.item_id=r.content_item_id
    WHERE r.owner_key=${OWNER} ${scratchFilter} AND (
      ${state}::text IS NULL
      OR (${state}='pending' AND m.member_status='active' AND m.decision='pending')
      OR (${state}='kept' AND m.member_status='active' AND m.decision='accepted')
      OR (${state}='deferred' AND m.member_status='active' AND m.decision='deferred')
      OR (${state}='deleted' AND m.member_status='removed')
    )
    ORDER BY ${options.sort === "oldest" ? sql`r.created_at,r.id` : sql`CASE WHEN m.member_status='active' AND m.decision='pending' THEN 0 WHEN m.decision='deferred' THEN 1 ELSE 2 END, COALESCE(m.position,r.position),r.created_at,r.id`} LIMIT ${limit}`;
  return rows.map(mapItem);
}

export async function getMovementReviewCounts(
  options: { excludeScratch?: boolean } = {},
) {
  const { sql } = getDb();
  const scratchFilter = options.excludeScratch
    ? sql`AND NOT (c.tags @> ARRAY['scratch']::text[])`
    : sql``;
  const rows = await sql`
    SELECT CASE
      WHEN m.member_status='removed' THEN 'deleted'
      WHEN m.member_status='active' AND m.decision='deferred' THEN 'deferred'
      WHEN m.member_status='active' AND m.decision='pending' THEN 'pending'
      ELSE NULL
    END AS lane, COUNT(*)::int AS count
    FROM movement_review_items r
    JOIN content_items c
      ON c.owner_key=r.owner_key AND c.id=r.content_item_id
    JOIN movement_review_sources s
      ON s.owner_key=r.owner_key AND s.source_id=r.source_id
      AND s.source_checksum=r.source_checksum AND s.source_version=r.source_version
    LEFT JOIN review_collections mc
      ON mc.owner_key=r.owner_key AND mc.request_id=${REVIEW_COLLECTION_REQUEST_ID}
      AND mc.status='active'
    LEFT JOIN review_collection_members m
      ON m.owner_key=r.owner_key AND m.collection_id=mc.id
      AND m.item_id=r.content_item_id
    WHERE r.owner_key=${OWNER} ${scratchFilter}
    GROUP BY lane
  `;
  return rows.reduce(
    (counts, row) => {
      const lane = String(row.lane);
      if (lane in counts)
        counts[lane as keyof typeof counts] = Number(row.count);
      return counts;
    },
    { pending: 0, deferred: 0, deleted: 0 },
  );
}

export async function getMovementReviewItem(id: string, includeDeleted = true) {
  const { sql } = getDb();
  const rows =
    await sql`${itemSelect(sql)} WHERE r.owner_key=${OWNER} AND r.id=${id}${includeDeleted ? sql`` : sql` AND r.state <> 'deleted'`}`;
  return rows[0] ? mapItem(rows[0]) : null;
}

export async function getPendingLibraryReviewItem(id: string) {
  const { sql } = getDb();
  const rows = await sql`${itemSelect(sql)}
    WHERE r.owner_key=${OWNER}
      AND (r.id=${id} OR r.content_item_id=${id} OR r.canonical_source_item_id=${id})
      AND m.member_status='active' AND m.decision='pending'
      AND NOT (c.tags @> ARRAY['scratch']::text[])
    ORDER BY (r.id=${id}) DESC, r.created_at DESC LIMIT 1`;
  return rows[0] ? mapItem(rows[0]) : null;
}

async function ensureReviewCollection(tx: Sql) {
  const current =
    await tx`SELECT id FROM review_collections WHERE owner_key=${OWNER} AND request_id=${REVIEW_COLLECTION_REQUEST_ID} AND status='active' FOR UPDATE`;
  if (current[0]) return asText(current[0].id);
  const id = crypto.randomUUID();
  await tx`INSERT INTO review_collections (id,owner_key,request_id,name,status,version,created_at,updated_at)
    VALUES (${id},${OWNER},${REVIEW_COLLECTION_REQUEST_ID},'Movement Review','active',1,now(),now())`;
  return id;
}

type MovementReviewState = "pending" | "kept" | "deferred";

function stateFromMemberDecision(value: unknown): MovementReviewState {
  return value === "accepted"
    ? "kept"
    : value === "deferred"
      ? "deferred"
      : "pending";
}

async function transitionMovementReviewArchiveInTransaction(
  tx: Sql,
  input: {
    contentItemId: string;
    contentVersion: number;
    status: "active" | "archived";
    useLegacyMemberDecision: boolean;
    now: string;
  },
) {
  const { contentItemId, contentVersion, status, now } = input;
  const archived = status === "archived";
  const [content] = await tx`UPDATE content_items
    SET status=${status},archived_at=${archived ? now : null},
        updated_at=${now},version=version+1
    WHERE owner_key=${OWNER} AND id=${contentItemId} AND version=${contentVersion}
    RETURNING *`;
  if (!content) return null;

  const [review] = await tx`SELECT state,archived_from_state
    FROM movement_review_items
    WHERE owner_key=${OWNER} AND content_item_id=${contentItemId}
    FOR UPDATE`;
  const [member] = input.useLegacyMemberDecision
    ? await tx`SELECT decision FROM review_collection_members
      WHERE owner_key=${OWNER} AND item_id=${contentItemId}
        AND collection_id=(SELECT id FROM review_collections
          WHERE owner_key=${OWNER} AND request_id=${REVIEW_COLLECTION_REQUEST_ID}
            AND status='active' LIMIT 1)
      FOR UPDATE`
    : [];
  const restoredState =
    review?.archived_from_state ?? stateFromMemberDecision(member?.decision);
  const archivedFromState =
    review && review.state !== "deleted" ? review.state : restoredState;
  const state = archived ? "deleted" : restoredState;
  await tx`UPDATE movement_review_items SET state=${state},
    archived_from_state=${archived ? archivedFromState : null},archived_at=${archived ? now : null},
    version=version+1,updated_at=${now}
    WHERE owner_key=${OWNER} AND content_item_id=${contentItemId}`;
  await tx`UPDATE review_collection_members SET member_status=${archived ? "removed" : "active"},
    item_status=${status},item_version=${Number(content.version)},
    decision=CASE WHEN ${archived} THEN
      CASE WHEN ${input.useLegacyMemberDecision} THEN ${member?.decision ?? "pending"} ELSE decision END
      ELSE ${state === "kept" ? "accepted" : state === "deferred" ? "deferred" : "pending"} END,
    version=version+1,updated_at=${now}
    WHERE owner_key=${OWNER} AND item_id=${contentItemId}`;
  return { item: mapContentItem(content), reviewState: state };
}

export type MovementReviewImportInput = {
  requestId: string;
  sourceId: string;
  sourcePath: string;
  sourceName: string;
  sourceText: string;
  sourceChecksum: string;
  sourceVersion: number;
  entries: MovementReviewEntry[];
};

export async function importMovementReview(input: MovementReviewImportInput) {
  if (input.entries.length > MAX_MOVEMENT_REVIEW_ENTRIES)
    throw new WorkspaceError(
      `Review sources are limited to ${MAX_MOVEMENT_REVIEW_ENTRIES} entries.`,
      400,
    );
  if (
    !input.sourceText.trim() ||
    !input.sourceId.trim() ||
    !input.sourceChecksum.trim()
  )
    throw new WorkspaceError(
      "Review imports require a nonempty source and checksum.",
      400,
    );
  if (
    !/^[0-9a-f]{64}$/.test(input.sourceChecksum) ||
    !Number.isSafeInteger(input.sourceVersion) ||
    input.sourceVersion < 1
  )
    throw new WorkspaceError(
      "Review source version or checksum is invalid.",
      400,
    );
  const sourceDigest = createHash("sha256")
    .update(input.sourceText, "utf8")
    .digest("hex");
  if (sourceDigest !== input.sourceChecksum)
    throw new WorkspaceError(
      "Review source checksum does not match its contents.",
      409,
    );
  if (!input.entries.length)
    throw new WorkspaceError(
      "Review imports must contain at least one ordered entry.",
      400,
    );
  const { sql } = getDb();
  const payloadHash = hash({
    sourceId: input.sourceId,
    sourceChecksum: input.sourceChecksum,
    sourceVersion: input.sourceVersion,
    entries: input.entries,
  });
  return sql.begin(async (tx) => {
    await lockMovementReview(tx);
    const previous =
      await tx`SELECT payload_hash,result FROM movement_review_action_receipts WHERE owner_key=${OWNER} AND request_id=${input.requestId} FOR UPDATE`;
    if (previous[0]) {
      if (asText(previous[0].payload_hash) !== payloadHash)
        throw new WorkspaceError(
          "This request ID belongs to a different review import.",
          409,
        );
      return previous[0].result;
    }
    const source =
      await tx`SELECT id FROM movement_review_sources WHERE owner_key=${OWNER} AND source_id=${input.sourceId} AND source_checksum=${input.sourceChecksum} AND source_version=${input.sourceVersion} FOR UPDATE`;
    const sourceDbId = asText(source[0]?.id ?? crypto.randomUUID());
    if (!source[0])
      await tx`INSERT INTO movement_review_sources (id,owner_key,source_id,source_checksum,source_version,source_path,source_name)
      VALUES (${sourceDbId},${OWNER},${input.sourceId},${input.sourceChecksum},${input.sourceVersion},${input.sourcePath},${input.sourceName})`;
    const collectionId = await ensureReviewCollection(tx);
    const positionRows =
      await tx`SELECT COALESCE(max(position),0) AS max_position FROM review_collection_members WHERE owner_key=${OWNER} AND collection_id=${collectionId}`;
    let nextCollectionPosition = Number(positionRows[0]?.max_position ?? 0) + 1;
    const items: MovementReviewItem[] = [];
    let newCount = 0;
    for (const entry of input.entries) {
      const tombstone = await tx`SELECT 1 FROM movement_review_tombstones
        WHERE owner_key=${OWNER} AND source_id=${input.sourceId}
          AND source_checksum=${input.sourceChecksum} AND source_version=${input.sourceVersion}
          AND occurrence_key=${entry.occurrenceKey}`;
      if (tombstone[0])
        throw new WorkspaceError(
          "This source occurrence was permanently purged and cannot be re-created.",
          409,
        );
      const existing =
        await tx`SELECT id,content_item_id,checked FROM movement_review_items WHERE owner_key=${OWNER} AND source_id=${input.sourceId} AND source_checksum=${input.sourceChecksum} AND source_version=${input.sourceVersion} AND occurrence_key=${entry.occurrenceKey} FOR UPDATE`;
      let id = asText(existing[0]?.id);
      let contentId = "";
      if (!existing[0]) {
        newCount++;
        contentId = crypto.randomUUID();
        const now = new Date().toISOString();
        await tx`INSERT INTO content_items (id,owner_key,request_id,kind,title,body,original_url,status,captured_at,created_at,updated_at,version)
          VALUES (${contentId},${OWNER},${crypto.randomUUID()},'Review',${entry.rawText.slice(0, 200)},${entry.rawText},${entry.originalUrl},'active',${now},${now},${now},1)`;
        id = crypto.randomUUID();
        await tx`INSERT INTO movement_review_items (id,owner_key,content_item_id,source_id,source_checksum,source_version,occurrence_key,position,raw_text,checked,unresolved_reference,state)
          VALUES (${id},${OWNER},${contentId},${input.sourceId},${input.sourceChecksum},${input.sourceVersion},${entry.occurrenceKey},${entry.position},${entry.rawText},${entry.checked},${entry.unresolvedReference},${entry.checked ? "kept" : "pending"})`;
        await tx`INSERT INTO review_collection_members (id,owner_key,collection_id,item_id,position,item_version,item_status,member_status,origin,decision,decision_at,version,created_at,updated_at)
          VALUES (${crypto.randomUUID()},${OWNER},${collectionId},${contentId},${nextCollectionPosition++},1,'active','active','manual',${entry.checked ? "accepted" : "pending"},${entry.checked ? new Date().toISOString() : null},1,now(),now()) ON CONFLICT (owner_key,collection_id,item_id) DO NOTHING`;
      } else {
        await tx`INSERT INTO review_collection_members (id,owner_key,collection_id,item_id,position,item_version,item_status,member_status,origin,decision,decision_at,version,created_at,updated_at)
          SELECT ${crypto.randomUUID()},${OWNER},${collectionId},${existing[0].content_item_id},${nextCollectionPosition++},c.version,c.status,'active','manual',CASE WHEN ${existing[0].checked}=true THEN 'accepted' ELSE 'pending' END,CASE WHEN ${existing[0].checked}=true THEN now() ELSE NULL END,1,now(),now()
          FROM content_items c WHERE c.owner_key=${OWNER} AND c.id=${existing[0].content_item_id}
          ON CONFLICT (owner_key,collection_id,item_id) DO NOTHING`;
        const row =
          await tx`${itemSelect(tx)} WHERE r.owner_key=${OWNER} AND r.id=${id}`;
        if (row[0]) items.push(mapItem(row[0]));
      }
      if (!existing[0]) {
        const row =
          await tx`${itemSelect(tx)} WHERE r.owner_key=${OWNER} AND r.id=${id}`;
        if (row[0]) items.push(mapItem(row[0]));
      }
    }
    const result = {
      collectionId,
      sourceId: input.sourceId,
      sourceChecksum: input.sourceChecksum,
      sourceVersion: input.sourceVersion,
      items: items.map(({ id, position }) => ({ id, position })),
      created: newCount > 0,
      newCount,
      pendingCount: items.filter((item) => item.state === "pending").length,
      resolvedCount: items.filter((item) => item.checked).length,
    };
    await tx`INSERT INTO movement_review_action_receipts (owner_key,request_id,item_id,action,payload_hash,result) VALUES (${OWNER},${input.requestId},NULL,'import',${payloadHash},${JSON.stringify(result)}::jsonb)`;
    return result;
  });
}

export type MovementReviewAction =
  "keep" | "defer" | "delete" | "restore" | "convert";
export async function dispatchMovementReviewAction(input: {
  requestId: string;
  itemId: string;
  itemVersion: number;
  contentVersion?: number;
  action: MovementReviewAction;
  targetKind?: "note" | "quest" | "task" | "project";
  title?: string;
  body?: string;
  projectId?: string | null;
}) {
  const targetKind = input.targetKind === "task" ? "quest" : input.targetKind;
  if (!(
    "keep" === input.action ||
    "defer" === input.action ||
    "delete" === input.action ||
    "restore" === input.action ||
    "convert" === input.action
  ))
    throw new WorkspaceError("Unsupported review action.", 400);
  if (
    input.action === "convert" &&
    !["note", "quest", "project"].includes(targetKind ?? "")
  )
    throw new WorkspaceError("Choose a supported conversion type.", 400);
  const { sql } = getDb();
  const payloadHash = hash(input);
  return sql.begin(async (tx) => {
    await lockMovementReview(tx);
    const previous =
      await tx`SELECT payload_hash,result FROM movement_review_action_receipts WHERE owner_key=${OWNER} AND request_id=${input.requestId} FOR UPDATE`;
    if (previous[0]) {
      if (asText(previous[0].payload_hash) !== payloadHash)
        throw new WorkspaceError(
          "This request ID belongs to a different review action.",
          409,
        );
      return previous[0].result;
    }
    const rows =
      await tx`${itemSelect(tx)} WHERE r.owner_key=${OWNER} AND r.id=${input.itemId} FOR UPDATE OF r`;
    if (!rows[0]) throw new WorkspaceError("Review item not found.", 404);
    const current = mapItem(rows[0]);
    const membership = await tx`SELECT id FROM review_collection_members
      WHERE owner_key=${OWNER} AND item_id=${current.contentItemId}
        AND collection_id=(SELECT id FROM review_collections WHERE owner_key=${OWNER} AND request_id=${REVIEW_COLLECTION_REQUEST_ID} AND status='active' LIMIT 1)
      FOR UPDATE`;
    if (!membership[0])
      throw new WorkspaceError(
        "Review membership is missing; reload the inbox.",
        409,
      );
    if (
      current.version !== input.itemVersion ||
      (input.contentVersion !== undefined &&
        current.itemVersion !== input.contentVersion)
    )
      throw new WorkspaceError(
        "This review item changed. Reload before acting.",
        409,
      );
    if (current.state === "deleted" && input.action !== "restore")
      throw new WorkspaceError(
        "Restore this item before taking another action.",
        409,
      );
    if (
      input.action === "restore" &&
      (current.state !== "deleted" ||
        (current.deleteAfter &&
          new Date(current.deleteAfter).valueOf() <= Date.now()))
    )
      throw new WorkspaceError(
        "This item is no longer eligible for Undo.",
        409,
      );
    let target: { kind: string; id: string } | null = null;
    let archiveCapture = false;
    const now = new Date().toISOString();
    if (input.action === "convert") {
      if (!targetKind)
        throw new WorkspaceError("Choose a conversion type.", 400);
      if (targetKind !== "note") {
        const [origin] = await tx`
          SELECT c.request_id, EXISTS (
            SELECT 1 FROM scratch_conversions sc
            WHERE sc.owner_key=c.owner_key AND sc.target_kind='review'
              AND sc.target_id=${current.id}
          ) AS from_scratch
          FROM content_items c
          WHERE c.owner_key=${OWNER} AND c.id=${current.contentItemId}
        `;
        archiveCapture =
          origin?.from_scratch === true ||
          current.sourceId === `capture:${origin?.request_id}`;
      }
      const existing =
        await tx`SELECT target_kind,target_id FROM movement_review_conversions WHERE owner_key=${OWNER} AND review_item_id=${current.id} AND target_kind=${targetKind}`;
      if (existing[0])
        target = { kind: targetKind, id: asText(existing[0].target_id) };
      else if (targetKind === "note") {
        const id = crypto.randomUUID();
        await tx`INSERT INTO content_items (id,owner_key,request_id,kind,title,body,status,captured_at,created_at,updated_at,version)
          VALUES (${id},${OWNER},${crypto.randomUUID()},'Note',${input.title?.trim() || current.title},${input.body ?? current.body},'active',${now},${now},${now},1)`;
        await tx`INSERT INTO movement_review_conversions (id,owner_key,review_item_id,target_kind,target_id,source_content_item_id) VALUES (${crypto.randomUUID()},${OWNER},${current.id},'note',${id},${id})`;
        target = { kind: "note", id };
      } else {
        // A direct Review capture is its own source. The action receipt
        // preserves provenance without manufacturing a second Library item.
        const standaloneCapture =
          archiveCapture &&
          current.kind === "Review" &&
          !current.canonicalSourceItemId;
        const sourceContentItemId = standaloneCapture
          ? null
          : await resolveConversionSource(tx, current, now);
        const [priorCapture] = standaloneCapture
          ? await tx`
            SELECT result->'target' AS target
            FROM movement_review_action_receipts
            WHERE owner_key=${OWNER} AND item_id=${current.id}
              AND action='convert' AND result->'target'->>'kind'=${targetKind}
            ORDER BY created_at, request_id LIMIT 1
          `
          : [];
        if (priorCapture) {
          const prior = priorCapture.target as { kind: string; id: string };
          target = prior;
        } else {
          const title = input.title?.trim() || current.title;
          const body = input.body ?? current.body;
          const requestId = crypto.randomUUID();
          const created =
            targetKind === "project"
              ? await insertProjectTx(tx as WorkspaceTx, {
                  requestId,
                  name: title,
                  description: body,
                })
              : await insertQuestTx(tx as WorkspaceTx, {
                  requestId,
                  title,
                  notes: body,
                  projectId: input.projectId ?? null,
                });
          target = { kind: targetKind, id: created.entity.id };
          if (sourceContentItemId) {
            await tx`INSERT INTO movement_review_conversions (id,owner_key,review_item_id,target_kind,target_id,source_content_item_id) VALUES (${crypto.randomUUID()},${OWNER},${current.id},${targetKind},${target.id},${sourceContentItemId})`;
            await setWorkspaceLinkInTransaction(tx as WorkspaceTx, {
              kind: targetKind === "project" ? "project" : "quest",
              destinationId: target.id,
              itemId: sourceContentItemId,
              linked: true,
            });
          }
        }
      }
    }
    let nextState: "pending" | "kept" | "deferred" | "deleted";
    if (
      input.action === "delete" ||
      input.action === "restore" ||
      archiveCapture
    ) {
      const transition = await transitionMovementReviewArchiveInTransaction(
        tx,
        {
          contentItemId: current.contentItemId,
          contentVersion: current.itemVersion,
          useLegacyMemberDecision: false,
          status: input.action === "restore" ? "active" : "archived",
          now,
        },
      );
      if (!transition)
        throw new WorkspaceError(
          "This review item changed. Reload before acting.",
          409,
        );
      nextState = transition.reviewState;
    } else {
      nextState =
        input.action === "keep"
          ? "kept"
          : input.action === "defer"
            ? "deferred"
            : input.action === "convert"
              ? "kept"
              : current.state;
      await tx`UPDATE movement_review_items SET state=${nextState}, archived_from_state=archived_from_state, archived_at=${current.state === "deleted" ? now : null}, version=version+1, updated_at=${now} WHERE id=${current.id} AND owner_key=${OWNER}`;
      await tx`UPDATE review_collection_members SET member_status='active',item_status='active',item_version=CASE WHEN ${input.action} IN ('delete','restore') THEN ${current.itemVersion + 1} ELSE item_version END,decision=${nextState === "kept" ? "accepted" : nextState === "deferred" ? "deferred" : "pending"},decision_at=CASE WHEN ${input.action} IN ('keep','defer','convert') THEN ${now} ELSE decision_at END,version=version+1,updated_at=${now} WHERE owner_key=${OWNER} AND item_id=${current.contentItemId}`;
    }
    // Canonical Notes may also be enrolled in the weekly review projection.
    // Keep both views atomic when a Movement action completes or defers one.
    const hasNoteFeatures = await tx`
      SELECT to_regclass('public.note_features') IS NOT NULL AS present
    `;
    const featureItemId =
      current.kind !== "Review"
        ? current.contentItemId
        : current.canonicalSourceItemId;
    if (hasNoteFeatures[0]?.present === true && featureItemId) {
      const featureState =
        input.action === "keep" || input.action === "convert"
          ? "completed"
          : input.action === "defer"
            ? "deferred"
            : input.action === "delete"
              ? "skipped"
              : "pending";
      await tx`
        UPDATE note_features
        SET review_state=${featureState},
            pending_token=CASE WHEN ${featureState} IN ('completed','skipped') THEN NULL ELSE pending_token END,
            version=version+1, updated_at=${now}
        WHERE owner_key=${OWNER} AND content_item_id=${featureItemId}
      `;
    }
    const hasWeeklyReview = await tx`
      SELECT to_regclass('public.weekly_quest_memberships') IS NOT NULL
        AND to_regclass('public.note_review_outcomes') IS NOT NULL AS present
    `;
    if (hasWeeklyReview[0]?.present === true) {
      const weeklyOutcome =
        input.action === "keep" || input.action === "convert"
          ? "complete"
          : input.action === "defer"
            ? "defer"
            : input.action === "delete"
              ? "skip"
              : "requeue";
      const weeklyItemIds = [
        current.contentItemId,
        ...(current.canonicalSourceItemId
          ? [current.canonicalSourceItemId]
          : []),
      ];
      const weeklyMemberships = await tx`
        SELECT m.review_item_id, m.review_enrollment_id, m.week_start, m.position
        FROM weekly_quest_memberships m
        WHERE m.owner_key=${OWNER} AND m.week_start=${currentWorkspaceWeek()}
          AND m.review_item_id = ANY(${weeklyItemIds}::uuid[])
          AND m.review_enrollment_id IS NOT NULL
        ORDER BY (m.review_item_id=${featureItemId}) DESC NULLS LAST, m.position
        LIMIT 1
      `;
      for (const membership of weeklyMemberships) {
        if (!membership.review_enrollment_id) continue;
        await tx`
          INSERT INTO note_review_outcomes
            (id, owner_key, review_item_id, review_enrollment_id,
             week_start, position, outcome, reason, request_id)
          VALUES
            (${crypto.randomUUID()}, ${OWNER}, ${membership.review_item_id},
             ${membership.review_enrollment_id}, ${membership.week_start},
             ${membership.position}, ${weeklyOutcome},
             ${`Movement Review action: ${input.action}.`}, ${input.requestId})
          ON CONFLICT (request_id) DO NOTHING
        `;
      }
    }
    const result = {
      itemId: current.id,
      action: input.action,
      state: nextState,
      target,
    };
    await tx`INSERT INTO movement_review_action_receipts (owner_key,request_id,item_id,action,payload_hash,result) VALUES (${OWNER},${input.requestId},${current.id},${input.action},${payloadHash},${JSON.stringify(result)}::jsonb)`;
    return result;
  });
}

export async function setMovementReviewStatus(
  id: string,
  version: number,
  state: "pending" | "kept" | "deferred" | "deleted",
) {
  return dispatchMovementReviewAction({
    requestId: crypto.randomUUID(),
    itemId: id,
    itemVersion: version,
    action:
      state === "pending"
        ? "restore"
        : state === "deleted"
          ? "delete"
          : state === "kept"
            ? "keep"
            : "defer",
  });
}

export async function enqueueMovementReviewInTransaction(
  tx: WorkspaceTx,
  input: {
    requestId: string;
    contentItemId: string;
    sourceId?: string;
    sourceChecksum?: string;
    sourceVersion?: number;
    position?: number;
    rawText?: string;
    canonicalSourceItemId?: string;
  },
) {
  const item =
    await tx`SELECT id,title,body,version FROM content_items WHERE owner_key=${OWNER} AND id=${input.contentItemId} FOR UPDATE`;
  if (!item[0]) throw new WorkspaceError("Library item not found.", 404);
  const sourceId = input.sourceId ?? `library:${input.contentItemId}`;
  const sourceChecksum =
    input.sourceChecksum ?? hash(input.rawText ?? String(item[0].body));
  const sourceVersion = input.sourceVersion ?? Number(item[0].version);
  const tombstone = await tx`SELECT 1 FROM movement_review_tombstones
    WHERE owner_key=${OWNER} AND source_id=${sourceId} AND source_version=${sourceVersion}
      AND occurrence_key='line-1'`;
  if (tombstone[0])
    throw new WorkspaceError(
      "This source occurrence was permanently purged and cannot be re-created.",
      409,
    );
  const existing =
    await tx`SELECT id FROM movement_review_items WHERE owner_key=${OWNER} AND source_id=${sourceId} AND source_checksum=${sourceChecksum} AND source_version=${sourceVersion} AND occurrence_key='line-1'`;
  if (existing[0]) return { id: asText(existing[0].id), created: false };
  const id = crypto.randomUUID();
  await tx`INSERT INTO movement_review_sources (id,owner_key,source_id,source_checksum,source_version,source_path,source_name) VALUES (${crypto.randomUUID()},${OWNER},${sourceId},${sourceChecksum},${sourceVersion},${sourceId},${input.canonicalSourceItemId ? "Library item" : "Review capture"}) ON CONFLICT DO NOTHING`;
  const collectionId = await ensureReviewCollection(tx);
  const positionRows =
    await tx`SELECT COALESCE(max(position),0) AS max_position FROM review_collection_members WHERE owner_key=${OWNER} AND collection_id=${collectionId}`;
  const collectionPosition = Number(positionRows[0]?.max_position ?? 0) + 1;
  await tx`INSERT INTO movement_review_items (id,owner_key,content_item_id,canonical_source_item_id,source_id,source_checksum,source_version,occurrence_key,position,raw_text) VALUES (${id},${OWNER},${input.contentItemId},${input.canonicalSourceItemId ?? null},${sourceId},${sourceChecksum},${sourceVersion},'line-1',${input.position ?? 1},${input.rawText ?? asText(item[0].body)})`;
  await tx`INSERT INTO review_collection_members (id,owner_key,collection_id,item_id,position,item_version,item_status,member_status,origin,decision,version,created_at,updated_at) VALUES (${crypto.randomUUID()},${OWNER},${collectionId},${input.contentItemId},${collectionPosition},${Number(item[0].version)},'active','active','manual','pending',1,now(),now()) ON CONFLICT DO NOTHING`;
  return { id, created: true };
}

/**
 * Enroll one canonical Library item in Movement Review without creating a
 * second content row. Legacy Review wrappers are resolved by canonical source
 * id and retain their original item/history; new sends use the Library id as
 * the Movement content id.
 */
export async function ensureMovementReviewForContentInTransaction(
  tx: WorkspaceTx,
  input: { contentItemId: string; requestId?: string; requeue?: boolean },
) {
  await lockMovementReview(tx);
  const source = await tx`
    SELECT id, body, version, status
    FROM content_items
    WHERE owner_key=${OWNER} AND id=${input.contentItemId}
    FOR UPDATE
  `;
  if (!source[0]) throw new WorkspaceError("Library item not found.", 404);
  if (asText(source[0].status) !== "active")
    throw new WorkspaceError(
      "Restore the Library item before adding it to Review.",
      409,
    );
  const existing = await tx`
    SELECT r.id, r.state, r.content_item_id, m.member_status, m.decision
    FROM movement_review_items r
    LEFT JOIN review_collections c
      ON c.owner_key=r.owner_key
     AND c.request_id=${REVIEW_COLLECTION_REQUEST_ID}
     AND c.status='active'
    LEFT JOIN review_collection_members m
      ON m.owner_key=r.owner_key AND m.collection_id=c.id
     AND m.item_id=r.content_item_id
    WHERE r.owner_key=${OWNER}
      AND (r.content_item_id=${input.contentItemId}
        OR r.canonical_source_item_id=${input.contentItemId})
    ORDER BY r.created_at DESC
    LIMIT 1
    FOR UPDATE OF r
  `;
  if (existing[0]) {
    if (asText(existing[0].state) === "deleted")
      throw new WorkspaceError("Restore the item from Review Archives.", 409);
    if (input.requeue !== false) {
      await tx`
        UPDATE movement_review_items
        SET state='pending', archived_from_state=NULL, archived_at=NULL,
            version=version+1, updated_at=now()
        WHERE owner_key=${OWNER} AND id=${existing[0].id}
      `;
      await tx`
        UPDATE review_collection_members
        SET member_status='active', item_status='active', decision='pending',
            decision_at=NULL, version=version+1, updated_at=now()
        WHERE owner_key=${OWNER} AND item_id=${existing[0].content_item_id}
      `;
    }
    return { id: asText(existing[0].id), created: false };
  }
  return enqueueMovementReviewInTransaction(tx, {
    requestId: input.requestId ?? crypto.randomUUID(),
    contentItemId: input.contentItemId,
    sourceId: `library:${input.contentItemId}`,
    sourceVersion: Number(source[0].version),
    rawText: asText(source[0].body),
  });
}

/** Synchronize the canonical Movement projection with a weekly outcome. */
export async function syncMovementReviewStateInTransaction(
  tx: WorkspaceTx,
  input: {
    contentItemId: string;
    state: "pending" | "kept" | "deferred";
  },
) {
  await lockMovementReview(tx);
  const rows = await tx`
    SELECT id, content_item_id
    FROM movement_review_items
    WHERE owner_key=${OWNER}
      AND (content_item_id=${input.contentItemId}
        OR canonical_source_item_id=${input.contentItemId})
    ORDER BY created_at DESC
    LIMIT 1
    FOR UPDATE
  `;
  if (!rows[0]) return null;
  await tx`
    UPDATE movement_review_items
    SET state=${input.state}, archived_from_state=NULL, archived_at=NULL,
        version=version+1, updated_at=now()
    WHERE owner_key=${OWNER} AND id=${rows[0].id}
  `;
  await tx`
    UPDATE review_collection_members
    SET member_status='active', item_status='active',
        decision=${input.state === "kept" ? "accepted" : input.state === "deferred" ? "deferred" : "pending"},
        decision_at=CASE WHEN ${input.state}='pending' THEN NULL ELSE now() END,
        version=version+1, updated_at=now()
    WHERE owner_key=${OWNER} AND item_id=${rows[0].content_item_id}
  `;
  return asText(rows[0].id);
}

export async function getMovementReviewByContentId(contentItemId: string) {
  const { sql } = getDb();
  const rows =
    await sql`${itemSelect(sql)} WHERE r.owner_key=${OWNER} AND (r.content_item_id=${contentItemId} OR r.canonical_source_item_id=${contentItemId}) ORDER BY r.created_at DESC LIMIT 1`;
  return rows[0] ? mapItem(rows[0]) : null;
}

export async function captureMovementReview(input: {
  requestId: string;
  text: string;
  context?: string | null;
  tags?: string[];
  noteSubtype?: LibraryNoteSubtype;
  noteSubtypes?: LibraryNoteSubtypes;
}) {
  const { sql } = getDb();
  const result = await sql.begin(async (tx) => {
    await lockMovementReview(tx);
    const tombstone = await tx`SELECT 1 FROM movement_review_tombstones
      WHERE owner_key=${OWNER} AND source_id=${`capture:${input.requestId}`} AND occurrence_key='line-1'`;
    if (tombstone[0])
      throw new WorkspaceError(
        "This capture was permanently purged and cannot be re-created.",
        409,
      );
    const existing =
      await tx`SELECT id,kind,body,original_body,status FROM content_items WHERE owner_key=${OWNER} AND request_id=${input.requestId} FOR UPDATE`;
    if (existing[0]) {
      const existingItem = existing[0];
      if (
        existingItem.kind !== "Review" ||
        existingItem.status !== "active" ||
        asText(existingItem.original_body ?? existingItem.body) !== input.text
      )
        return null;
      return { itemId: asText(existingItem.id), created: false };
    }
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const tags =
      input.noteSubtypes || input.noteSubtype
        ? tagsWithLibraryNoteSubtype(
            input.tags ?? [],
            input.noteSubtypes ?? input.noteSubtype!,
          )
        : (input.tags ?? []);
    const inserted =
      await tx`INSERT INTO content_items (id,owner_key,request_id,kind,title,body,original_url,tags,status,captured_at,created_at,updated_at,version)
      VALUES (${id},${OWNER},${input.requestId},'Review',${input.text.slice(0, 200)},${input.text},${extractOriginalUrl(input.text)},${tags},'active',${now},${now},${now},1)
      ON CONFLICT (request_id) DO NOTHING RETURNING id`;
    if (!inserted[0]) return null;
    const review = await enqueueMovementReviewInTransaction(tx as WorkspaceTx, {
      requestId: input.requestId,
      contentItemId: id,
      sourceId: `capture:${input.requestId}`,
      rawText: input.text,
    });
    return { itemId: id, created: review.created };
  });
  if (!result) return null;
  const rows =
    await sql`SELECT * FROM content_items WHERE owner_key=${OWNER} AND id=${result.itemId}`;
  if (!rows[0]) return null;
  return { item: mapContentItem(rows[0]), created: result.created };
}

export async function sendMovementReview(input: {
  requestId: string;
  contentItemId: string;
}) {
  const { sql } = getDb();
  const sourceItemId = input.contentItemId;
  const payloadHash = hash({ sourceItemId });
  return sql.begin(async (tx) => {
    await lockMovementReview(tx);
    const [previous] =
      await tx`SELECT payload_hash,result FROM movement_review_action_receipts
      WHERE owner_key=${OWNER} AND request_id=${input.requestId}`;
    if (previous) {
      if (previous.payload_hash !== payloadHash)
        throw new WorkspaceError(
          "This request ID belongs to another Review command.",
          409,
        );
      return previous.result as { id: string; created: boolean };
    }
    const recordSend = async (id: string, created: boolean) => {
      const result = { id, created };
      await tx`INSERT INTO movement_review_action_receipts
        (owner_key,request_id,item_id,action,payload_hash,result) VALUES
        (${OWNER},${input.requestId},${id},'send',${payloadHash},${JSON.stringify(result)}::jsonb)`;
      return result;
    };
    const source =
      await tx`SELECT id,title,body,kind,original_url,status,version FROM content_items WHERE owner_key=${OWNER} AND id=${sourceItemId} FOR UPDATE`;
    if (!source[0]) throw new WorkspaceError("Library item not found.", 404);
    if (asText(source[0].status) !== "active")
      throw new WorkspaceError(
        "Restore the Library item before sending it to Review.",
        409,
      );
    const existing =
      await tx`SELECT id,state,content_item_id FROM movement_review_items
        WHERE owner_key=${OWNER}
          AND (canonical_source_item_id=${sourceItemId} OR content_item_id=${sourceItemId})
        ORDER BY created_at DESC LIMIT 1 FOR UPDATE`;
    if (existing[0]) {
      if (existing[0].state === "deleted")
        throw new WorkspaceError("Restore the item from Review Archives.", 409);
      return recordSend(asText(existing[0].id), false);
    }
    const result = await enqueueMovementReviewInTransaction(tx as WorkspaceTx, {
      requestId: input.requestId,
      contentItemId: sourceItemId,
      sourceId: `library:${sourceItemId}`,
      sourceVersion: Number(source[0].version),
      rawText: asText(source[0].body),
    });
    return recordSend(result.id, true);
  });
}

export async function setMovementReviewLibraryStatus(
  contentItemId: string,
  contentVersion: number,
  status: "active" | "archived",
) {
  const { sql } = getDb();
  return sql.begin(async (tx) => {
    await lockMovementReview(tx);
    const rows =
      await tx`SELECT * FROM content_items WHERE owner_key=${OWNER} AND id=${contentItemId} FOR UPDATE`;
    if (!rows[0]) return null;
    const current = rows[0];
    if (Number(current.version) !== contentVersion)
      return {
        item: mapContentItem(current),
        conflict: true as const,
        reason: "This library item changed. Review the current version.",
      };
    if (current.status === status)
      return { item: mapContentItem(current), conflict: false as const };
    if (
      status === "active" &&
      current.archived_at &&
      new Date(asDate(current.archived_at)).valueOf() +
        MOVEMENT_REVIEW_RETENTION_MS <=
        Date.now()
    )
      return {
        item: mapContentItem(current),
        conflict: true as const,
        reason: "This Review item is beyond its restoration window.",
      };
    const now = new Date().toISOString();
    if (String(current.kind) !== "Review") {
      const updated =
        await tx`UPDATE content_items SET status=${status}, archived_at=${status === "archived" ? now : null}, updated_at=${now}, version=version+1 WHERE owner_key=${OWNER} AND id=${contentItemId} AND version=${contentVersion} RETURNING *`;
      if (!updated[0])
        return {
          item: mapContentItem(current),
          conflict: true as const,
          reason: "This library item changed. Review the current version.",
        };
      return { item: mapContentItem(updated[0]), conflict: false as const };
    }
    const transition = await transitionMovementReviewArchiveInTransaction(tx, {
      contentItemId,
      contentVersion,
      status,
      useLegacyMemberDecision: true,
      now,
    });
    if (!transition)
      return {
        item: mapContentItem(current),
        conflict: true as const,
        reason: "This library item changed. Review the current version.",
      };
    return { item: transition.item, conflict: false as const };
  });
}
