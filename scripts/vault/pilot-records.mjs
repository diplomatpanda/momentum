import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { importAssets, importProjectEvents } from "./import-runtime.mjs";
import { reviewedImportDigest } from "./reviewed-authority.mjs";

const tableFor = {
  project: "projects",
  quest: "quests",
  note: "content_items",
  "note-relation": "note_relations",
  "content-item-attachment": "content_item_attachments",
};

export async function readPilotDestination(tx, kind, id) {
  const table = tableFor[kind];
  if (!table || !id) throw new Error("unsupported reviewed import destination");
  const [row] = await tx`
    SELECT to_jsonb(t) AS data FROM ${tx(table)} t
    WHERE t.id = ${id} AND t.owner_key = 'local' FOR UPDATE
  `;
  if (!row || kind !== "content-item-attachment") return row?.data ?? null;
  const [gallery] = await tx`
    SELECT to_jsonb(g) AS data FROM content_item_gallery_occurrences g
    WHERE g.owner_key = 'local' AND g.attachment_id = ${id} FOR UPDATE
  `;
  return { ...row.data, gallery: gallery?.data ?? null };
}

async function insertProject(tx, entry, scope) {
  const { recordProjectEvent } = importProjectEvents();
  await tx`
    INSERT INTO projects (id, request_id, name, description, created_at, updated_at)
    VALUES (${entry.destinationId}, ${entry.requestId}, ${entry.mapping.name},
      ${entry.mapping.description ?? ""}, now(), now())
  `;
  await recordProjectEvent(tx, entry.destinationId, "project_created", {
    name: entry.mapping.name,
    importId: scope.batch_id,
  });
}

async function insertNote(tx, entry, snapshot) {
  const contents = await readFile(join(snapshot, entry.sourcePath));
  const assets = importAssets();
  if (assets.checksumForBytes(contents) !== entry.sourceChecksum)
    throw new Error("reviewed note bytes changed before application");
  const body = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(contents);
  if (body.includes("\u0000"))
    throw new Error("reviewed note is not PostgreSQL text");
  await tx`
    INSERT INTO content_items (id, request_id, kind, title, body, original_body,
      captured_at, created_at, updated_at)
    VALUES (${entry.destinationId}, ${entry.requestId}, 'Note', ${entry.mapping.title},
      ${body}, ${body}, now(), now(), now())
  `;
}

async function insertQuest(tx, entry, scope) {
  const { recordProjectEvent } = importProjectEvents();
  const { projectId, title, status, notes, blockedReason } = entry.mapping;
  await tx`
    INSERT INTO quests (id, request_id, project_id, title, notes, status, blocked_reason,
      created_at, updated_at)
    VALUES (${entry.destinationId}, ${entry.requestId}, ${projectId}, ${title},
      ${notes ?? ""}, ${status ?? "ready"}, ${blockedReason ?? null}, now(), now())
  `;
  await recordProjectEvent(tx, projectId, "quest_created", {
    questId: entry.destinationId,
    title,
    importId: scope.batch_id,
  });
}

async function insertRelation(tx, entry, scope) {
  const mapping = entry.mapping;
  await tx`
    INSERT INTO note_relations (id, request_id, caller_id, import_id, source_item_id,
      source_version, source_checksum, occurrence_locator, raw_target, raw_fragment,
      raw_label, relation_type, target_item_id, target_status, anchor_status, target_candidate_ids)
    VALUES (${entry.destinationId}, ${entry.requestId}, ${entry.sourceKey}, ${scope.batch_id},
      ${mapping.sourceItemId}, 1, ${entry.sourceChecksum}, ${entry.occurrenceLocator},
      ${mapping.rawTarget}, ${mapping.rawFragment ?? null}, ${mapping.rawLabel ?? null},
      ${mapping.relationType ?? "link"}, ${mapping.targetItemId ?? null},
      ${mapping.targetStatus}, ${mapping.anchorStatus},
      ${mapping.targetCandidateIds ?? []}::uuid[])
  `;
}

async function insertAttachment(tx, entry, context) {
  const mapping = entry.mapping;
  const assets = importAssets();
  const { blobChecksum, byteSize } = mapping;
  const leases = {
    batchId: context.scope.batch_id,
    checksumSha256: blobChecksum,
    sourceKey: entry.sourceKey,
    sourceChecksum: entry.sourceChecksum,
    byteSize,
    leaseFence: context.leaseFence,
    leaseOwner: context.leaseOwner,
    leaseMs: context.leaseMs,
  };
  await context.proofs.acquireSyntheticBlobLeaseInTransaction(tx, leases);
  const staged = await assets.stageAssetFile(
    join(context.snapshot, mapping.blobPath),
    blobChecksum,
  );
  await assets.publishStagedAsset(staged);
  const { mediaType } = await assets.verifyPublishedAsset(
    blobChecksum,
    byteSize,
    mapping.detectedMediaType,
  );
  await tx`
    INSERT INTO content_asset_blobs
      (checksum_sha256, byte_size, state, published_at, updated_at)
    VALUES (${blobChecksum}, ${byteSize}, 'published', now(), now())
    ON CONFLICT (owner_key, checksum_sha256) DO NOTHING
  `;
  const [blob] = await tx`
    SELECT state, byte_size FROM content_asset_blobs
    WHERE owner_key = 'local' AND checksum_sha256 = ${blobChecksum} FOR SHARE
  `;
  if (blob?.state !== "published" || Number(blob.byte_size) !== byteSize)
    throw new Error(
      "managed attachment conflicts with the existing blob ledger",
    );
  const sourceKey = "vault-" + entry.destinationId;
  const originalReference = assets.normalizeOriginalReference(mapping.blobPath);
  await tx`
    INSERT INTO content_item_attachments (id, content_item_id, source_key, original_reference,
      detected_media_type, checksum_sha256, byte_size, position, caption)
    VALUES (${entry.destinationId}, ${mapping.sourceItemId}, ${sourceKey}, ${originalReference},
      ${mediaType}, ${blobChecksum}, ${byteSize}, ${mapping.position}, ${mapping.caption ?? null})
  `;
  await tx`
    INSERT INTO content_item_gallery_occurrences (
      occurrence_key, content_item_id, source_version, source_checksum_sha256,
      occurrence_locator, source_position, raw_reference, raw_target, raw_fragment,
      raw_pipe, caption, alt_text, confirmed_width, status, attachment_id
    ) VALUES (
      ${sourceKey}, ${mapping.sourceItemId}, 1, ${entry.sourceChecksum}, ${entry.occurrenceLocator},
      ${mapping.position}, ${mapping.rawReference},
      ${mapping.rawTarget ?? null}, ${mapping.rawFragment ?? null}, ${mapping.rawPipe ?? null},
      ${mapping.caption ?? null}, ${mapping.altText ?? null}, ${mapping.displayWidthPx ?? null},
      'resolved', ${entry.destinationId}
    )
  `;
  await tx`
    UPDATE import_blob_leases SET state = 'released', updated_at = now()
    WHERE batch_id = ${context.scope.batch_id} AND checksum_sha256 = ${blobChecksum}
      AND lease_fence = ${context.leaseFence}
  `;
  return {
    byteChecksum: blobChecksum,
    byteLength: byteSize,
    mediaType,
    sourceKey,
  };
}

export async function materializePilotEntry(tx, entry, context) {
  const { scope, snapshot, proofs } = context;
  let asset;
  if (!entry.destinationId && entry.decision === "unresolved") {
    return {
      snapshot: proofs.buildSyntheticAbsentApplySnapshot({
        reason: "unresolved-source-target",
      }),
      result: "unresolved",
      version: null,
    };
  }
  switch (entry.destinationKind) {
    case "project":
      await insertProject(tx, entry, scope);
      break;
    case "quest":
      await insertQuest(tx, entry, scope);
      break;
    case "note":
      await insertNote(tx, entry, snapshot);
      break;
    case "note-relation":
      await insertRelation(tx, entry, scope);
      break;
    case "content-item-attachment":
      asset = await insertAttachment(tx, entry, context);
      break;
    default:
      throw new Error("reviewed import entry has an unsupported destination");
  }
  const row = await readPilotDestination(
    tx,
    entry.destinationKind,
    entry.destinationId,
  );
  if (!row || row.version !== 1)
    throw new Error("unexpected reviewed destination version");
  return {
    snapshot: proofs.buildSyntheticPresentApplySnapshot(
      {},
      {
        identity: row.id,
        owner: row.owner_key,
        destination: entry.destinationKind,
        creationProof: entry.requestId,
        version: row.version,
        mutableFingerprint: reviewedImportDigest(row),
        asset,
      },
    ),
    version: row.version,
    result: { unresolved: "unresolved", link: "linked", create: "created" }[
      entry.decision
    ],
    canonicalRelationId:
      entry.destinationKind === "note-relation" ? row.id : null,
  };
}

export async function setPilotLibraryLink(
  tx,
  kind,
  destinationId,
  itemId,
  linked,
) {
  const destinationField = kind === "project" ? "project_id" : "quest_id";
  const table =
    kind === "project" ? "project_library_items" : "quest_library_items";
  const { recordProjectEvent } = importProjectEvents();
  const [note] = await tx`SELECT title FROM content_items
    WHERE id = ${itemId} AND owner_key = 'local' AND status = 'active' FOR SHARE`;
  const [destination] =
    kind === "project"
      ? await tx`SELECT id AS project_id FROM projects WHERE id = ${destinationId} AND owner_key = 'local' FOR UPDATE`
      : await tx`SELECT project_id FROM quests WHERE id = ${destinationId} AND owner_key = 'local' FOR UPDATE`;
  if (!note || !destination?.project_id)
    throw new Error("reviewed source link has no destination");
  const [row] = linked
    ? await tx`INSERT INTO ${tx(table)} (${tx(destinationField)}, item_id)
        VALUES (${destinationId}, ${itemId}) RETURNING item_id`
    : await tx`DELETE FROM ${tx(table)} WHERE ${tx(destinationField)} = ${destinationId}
        AND item_id = ${itemId} RETURNING item_id`;
  if (!row) throw new Error("reviewed source link changed");
  await recordProjectEvent(
    tx,
    destination.project_id,
    linked ? "library_linked" : "library_unlinked",
    {
      itemId,
      itemTitle: note.title,
      destinationKind: kind,
      destinationId,
    },
  );
}

export async function linkPilotSources(tx, entries) {
  for (const entry of entries) {
    if (!["project", "quest"].includes(entry.destinationKind)) continue;
    for (const { sourceItemId } of entry.mapping.libraryLinks ?? [])
      await setPilotLibraryLink(
        tx,
        entry.destinationKind,
        entry.destinationId,
        sourceItemId,
        true,
      );
  }
}
