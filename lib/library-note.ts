/**
 * Compatibility helpers for the unified Library Note surface.
 *
 * `content_items.kind` is intentionally left alone: old Link and Review rows
 * are referenced by durable URLs and by Movement Review history. New callers
 * can use the canonical Note projection and the subtype tag without rewriting
 * those rows.
 */
export const LIBRARY_NOTE_SUBTYPES = [
  "note",
  "resource",
  "gallery",
  "link",
  "tool",
  "journal",
  "memory",
  "person",
  "runbook",
  "reference",
] as const;

export type LibraryNoteSubtype = (typeof LIBRARY_NOTE_SUBTYPES)[number];
export type LibraryNoteSubtypes = readonly LibraryNoteSubtype[];

const SUBTYPE_TAG = /^subtype:([a-z][a-z0-9-]{0,31})$/;
const TYPE_TAG = /^type:([a-z][a-z0-9-]{0,31})$/;

export function normalizeLibraryNoteSubtype(
  value: unknown,
): LibraryNoteSubtype | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return (LIBRARY_NOTE_SUBTYPES as readonly string[]).includes(normalized)
    ? (normalized as LibraryNoteSubtype)
    : null;
}

/** Resolve the canonical subtype without mutating user-authored tags. */
export function libraryNoteSubtype(
  kind: string,
  tags: readonly string[] = [],
): LibraryNoteSubtype {
  // Compatibility display value. Review is a state, not a subtype; it falls
  // back to note unless the row has explicit subtype tags.
  const values = libraryNoteSubtypes(kind, tags);
  return values[0] ?? "note";
}

export function libraryNoteSubtypes(
  kind: string,
  tags: readonly string[] = [],
): LibraryNoteSubtype[] {
  const values: LibraryNoteSubtype[] = [];
  if (kind === "Link") values.push("link");
  for (const tag of tags) {
    const value = tag.trim().toLowerCase();
    const match = SUBTYPE_TAG.exec(value) ?? TYPE_TAG.exec(value);
    const subtype = normalizeLibraryNoteSubtype(match?.[1] ?? value);
    if (subtype && !values.includes(subtype)) values.push(subtype);
  }
  if (!values.length) values.push("note");
  return values;
}

export function isLibraryNoteSubtype(
  value: unknown,
): value is LibraryNoteSubtype {
  return normalizeLibraryNoteSubtype(value) !== null;
}

/**
 * Add the canonical subtype tag while preserving all unrelated tags. This is
 * used by importers and explicit subtype edits; ordinary edits need not call
 * it, so existing tag sets remain byte-for-byte stable.
 */
export function tagsWithLibraryNoteSubtype(
  tags: readonly string[],
  subtype: LibraryNoteSubtype | LibraryNoteSubtypes,
) {
  const retained = tags.filter((tag) => {
    const value = tag.trim().toLowerCase();
    const match = SUBTYPE_TAG.exec(value) ?? TYPE_TAG.exec(value);
    return !normalizeLibraryNoteSubtype(match?.[1] ?? value);
  });
  const requested = typeof subtype === "string" ? [subtype] : subtype;
  return [
    ...retained,
    ...Array.from(new Set(requested)).map((value) => `subtype:${value}`),
  ];
}
