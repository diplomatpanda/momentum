import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { getDb } from "./client";
import {
  contentItemAttachments,
  contentItemGalleryOccurrences,
  contentItems,
  type ContentItemAttachment,
  type ContentItemGalleryOccurrence,
} from "./schema";

export const GALLERY_OCCURRENCE_STATUSES = [
  "resolved",
  "unresolved",
  "ambiguous",
] as const;
export type GalleryOccurrenceStatus =
  (typeof GALLERY_OCCURRENCE_STATUSES)[number];
export const MAX_GALLERY_OCCURRENCES = 2_000;

type GalleryQuery = Pick<ReturnType<typeof getDb>["db"], "execute" | "select">;

async function hasGalleryTable(db: GalleryQuery) {
  const [state] = await db.execute<{
    has_table: boolean;
    was_migrated: boolean;
  }>(sql`
    SELECT to_regclass('public.content_item_gallery_occurrences') IS NOT NULL AS has_table,
           EXISTS (SELECT 1 FROM schema_migrations WHERE id = '0036_gallery_occurrences') AS was_migrated
  `);
  if (state.was_migrated && !state.has_table)
    throw new Error("Gallery occurrence storage is unavailable.");
  return state.has_table;
}

/** Call while holding the Library item write lock. */
export async function reservedGalleryPositions(
  db: GalleryQuery,
  itemId: string,
) {
  if (!(await hasGalleryTable(db))) return new Set<number>();
  const rows = await db
    .select({ position: contentItemGalleryOccurrences.sourcePosition })
    .from(contentItemGalleryOccurrences)
    .where(
      and(
        eq(contentItemGalleryOccurrences.ownerKey, "local"),
        eq(contentItemGalleryOccurrences.contentItemId, itemId),
        ne(contentItemGalleryOccurrences.status, "resolved"),
      ),
    );
  return new Set(rows.map(({ position }) => position));
}

export type CreateGalleryOccurrenceInput = {
  occurrenceKey: string;
  contentItemId: string;
  sourceVersion: number;
  sourceChecksumSha256: string;
  occurrenceLocator: string;
  sourcePosition: number;
  rawReference: string;
  rawTarget?: string | null;
  rawFragment?: string | null;
  rawPipe?: string | null;
  caption?: string | null;
  altText?: string | null;
  confirmedWidth?: number | null;
  status: GalleryOccurrenceStatus;
  attachmentId?: string | null;
  ownerKey?: string;
};

export type GalleryOccurrenceView = ContentItemGalleryOccurrence & {
  attachment: ContentItemAttachment | null;
};

function assertText(value: string, label: string) {
  if (!value || value.includes("\0")) throw new Error(`Invalid ${label}.`);
}

function validateInput(input: CreateGalleryOccurrenceInput) {
  const ownerKey = input.ownerKey ?? "local";
  if (ownerKey !== "local") throw new Error("Gallery owner is not available.");
  assertText(input.occurrenceKey, "gallery occurrence key");
  assertText(input.occurrenceLocator, "gallery occurrence locator");
  assertText(input.rawReference, "gallery raw reference");
  if (
    !Number.isSafeInteger(input.sourceVersion) ||
    input.sourceVersion < 1 ||
    !Number.isSafeInteger(input.sourcePosition) ||
    input.sourcePosition < 0 ||
    (input.confirmedWidth !== null &&
      input.confirmedWidth !== undefined &&
      (!Number.isSafeInteger(input.confirmedWidth) ||
        input.confirmedWidth <= 0))
  )
    throw new Error("Invalid gallery occurrence position or width.");
  if (!/^[0-9a-f]{64}$/i.test(input.sourceChecksumSha256))
    throw new Error("Invalid gallery source checksum.");
  if (!GALLERY_OCCURRENCE_STATUSES.includes(input.status))
    throw new Error("Invalid gallery occurrence status.");
  if (input.status === "resolved" && !input.attachmentId)
    throw new Error("A resolved gallery occurrence requires an attachment.");
  if (input.status !== "resolved" && input.attachmentId)
    throw new Error(
      "Only resolved gallery occurrences may reference an attachment.",
    );
  for (const [value, label] of [
    [input.rawTarget, "gallery raw target"],
    [input.rawFragment, "gallery raw fragment"],
    [input.rawPipe, "gallery raw pipe"],
    [input.caption, "gallery caption"],
    [input.altText, "gallery alt text"],
  ] as const)
    if (value?.includes("\0")) throw new Error(`Invalid ${label}.`);
  return {
    ...input,
    ownerKey,
    sourceChecksumSha256: input.sourceChecksumSha256.toLowerCase(),
  };
}

/** Persist resolver-authored embed rows without parsing or resolving vault text. */
export async function upsertGalleryOccurrences(
  inputs: readonly CreateGalleryOccurrenceInput[],
) {
  if (inputs.length > MAX_GALLERY_OCCURRENCES)
    throw new Error("Gallery occurrence batch is too large.");
  const rows = inputs.map(validateInput);
  if (new Set(rows.map((row) => row.contentItemId)).size > 1)
    throw new Error("Gallery occurrence batches must target one source item.");
  const keys = new Set<string>();
  const positions = new Set<string>();
  for (const row of rows) {
    const key = `${row.ownerKey}\u0000${row.occurrenceKey}`;
    const position = `${row.ownerKey}\u0000${row.contentItemId}\u0000${row.sourcePosition}`;
    if (keys.has(key) || positions.has(position))
      throw new Error(
        "Gallery occurrence keys and source positions must be unique.",
      );
    keys.add(key);
    positions.add(position);
  }
  const { db } = getDb();
  await db.transaction(async (tx) => {
    const itemIds = [...new Set(rows.map((row) => row.contentItemId))];
    if (itemIds.length) {
      const items = await tx
        .select({ id: contentItems.id })
        .from(contentItems)
        .where(
          and(
            inArray(contentItems.id, itemIds),
            eq(contentItems.ownerKey, "local"),
          ),
        );
      if (items.length !== itemIds.length)
        throw new Error(
          "Every gallery occurrence item must belong to the local owner.",
        );
      await tx
        .select({ id: contentItems.id })
        .from(contentItems)
        .where(
          and(
            inArray(contentItems.id, itemIds),
            eq(contentItems.ownerKey, "local"),
          ),
        )
        .for("update");
    }
    const attachmentIds = rows
      .map((row) => row.attachmentId)
      .filter((id): id is string => Boolean(id));
    if (attachmentIds.length) {
      const attachments = await tx
        .select({
          id: contentItemAttachments.id,
          ownerKey: contentItemAttachments.ownerKey,
          contentItemId: contentItemAttachments.contentItemId,
        })
        .from(contentItemAttachments)
        .where(inArray(contentItemAttachments.id, attachmentIds));
      const byId = new Map(attachments.map((row) => [row.id, row]));
      for (const row of rows) {
        if (!row.attachmentId) continue;
        const attachment = byId.get(row.attachmentId);
        if (
          !attachment ||
          attachment.ownerKey !== row.ownerKey ||
          attachment.contentItemId !== row.contentItemId
        )
          throw new Error(
            "Gallery occurrence attachment must belong to the same owner and item.",
          );
      }
    }
    const existing = rows.length
      ? await tx
          .select()
          .from(contentItemGalleryOccurrences)
          .where(
            and(
              eq(contentItemGalleryOccurrences.ownerKey, "local"),
              inArray(
                contentItemGalleryOccurrences.occurrenceKey,
                rows.map((row) => row.occurrenceKey),
              ),
            ),
          )
      : [];
    const existingByKey = new Map(
      existing.map((row) => [row.occurrenceKey, row]),
    );
    const attachmentPositions = new Map<string, Set<number>>();
    for (const attachment of await tx
      .select({
        contentItemId: contentItemAttachments.contentItemId,
        position: contentItemAttachments.position,
      })
      .from(contentItemAttachments)
      .where(
        and(
          inArray(contentItemAttachments.contentItemId, itemIds),
          eq(contentItemAttachments.ownerKey, "local"),
        ),
      )
      .for("update")) {
      const positionsForItem =
        attachmentPositions.get(attachment.contentItemId) ?? new Set<number>();
      positionsForItem.add(attachment.position);
      attachmentPositions.set(attachment.contentItemId, positionsForItem);
    }
    for (const row of rows) {
      const prior = existingByKey.get(row.occurrenceKey);
      if (
        prior &&
        (prior.contentItemId !== row.contentItemId ||
          prior.sourcePosition !== row.sourcePosition)
      )
        throw new Error("Gallery occurrence source position is immutable.");
      if (
        !prior &&
        row.status !== "resolved" &&
        attachmentPositions.get(row.contentItemId)?.has(row.sourcePosition)
      )
        throw new Error(
          "An unresolved gallery occurrence cannot occupy an attachment position.",
        );
      if (prior && !samePayload(prior, row))
        throw new Error(
          "Gallery occurrence changed; review it as a replacement before writing.",
        );
      if (prior) continue;
      const values = {
        ownerKey: row.ownerKey,
        occurrenceKey: row.occurrenceKey,
        contentItemId: row.contentItemId,
        sourceVersion: row.sourceVersion,
        sourceChecksumSha256: row.sourceChecksumSha256,
        occurrenceLocator: row.occurrenceLocator,
        sourcePosition: row.sourcePosition,
        rawReference: row.rawReference,
        rawTarget: row.rawTarget ?? null,
        rawFragment: row.rawFragment ?? null,
        rawPipe: row.rawPipe ?? null,
        caption: row.caption ?? null,
        altText: row.altText ?? null,
        confirmedWidth: row.confirmedWidth ?? null,
        status: row.status,
        attachmentId: row.attachmentId ?? null,
        updatedAt: new Date(),
      };
      await tx.insert(contentItemGalleryOccurrences).values(values);
    }
  });
  return listGalleryOccurrences(
    rows[0]?.contentItemId ?? "",
    rows[0]?.ownerKey ?? "local",
  );
}

function samePayload(
  existing: ContentItemGalleryOccurrence,
  input: ReturnType<typeof validateInput>,
) {
  return (
    existing.contentItemId === input.contentItemId &&
    existing.sourceVersion === input.sourceVersion &&
    existing.sourceChecksumSha256 === input.sourceChecksumSha256 &&
    existing.occurrenceLocator === input.occurrenceLocator &&
    existing.sourcePosition === input.sourcePosition &&
    existing.rawReference === input.rawReference &&
    existing.rawTarget === (input.rawTarget ?? null) &&
    existing.rawFragment === (input.rawFragment ?? null) &&
    existing.rawPipe === (input.rawPipe ?? null) &&
    existing.caption === (input.caption ?? null) &&
    existing.altText === (input.altText ?? null) &&
    existing.confirmedWidth === (input.confirmedWidth ?? null) &&
    existing.status === input.status &&
    existing.attachmentId === (input.attachmentId ?? null)
  );
}

/** Read imported occurrences in immutable source order with current attachment metadata. */
export async function listGalleryOccurrences(
  itemId: string,
  ownerKey = "local",
) {
  if (ownerKey !== "local") return [] as GalleryOccurrenceView[];
  const { db } = getDb();
  if (!(await hasGalleryTable(db))) return [];
  const rows = await db
    .select({
      occurrence: contentItemGalleryOccurrences,
      attachment: contentItemAttachments,
    })
    .from(contentItemGalleryOccurrences)
    .leftJoin(
      contentItemAttachments,
      and(
        eq(
          contentItemAttachments.id,
          contentItemGalleryOccurrences.attachmentId,
        ),
        eq(
          contentItemAttachments.ownerKey,
          contentItemGalleryOccurrences.ownerKey,
        ),
        eq(
          contentItemAttachments.contentItemId,
          contentItemGalleryOccurrences.contentItemId,
        ),
      ),
    )
    .where(
      and(
        eq(contentItemGalleryOccurrences.ownerKey, "local"),
        eq(contentItemGalleryOccurrences.contentItemId, itemId),
      ),
    )
    .orderBy(asc(contentItemGalleryOccurrences.sourcePosition));
  return rows.map(({ occurrence, attachment }) => ({
    ...occurrence,
    attachment,
  }));
}

export const createContentItemGalleryOccurrences = upsertGalleryOccurrences;
export const listContentItemGalleryOccurrences = listGalleryOccurrences;
