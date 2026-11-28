import type { LibraryContentKind } from "./library-kinds";
import type { LibraryNoteSubtype } from "./library-note";

export type LibraryCard = {
  id: string;
  title: string;
  kind: LibraryContentKind;
  /** Canonical Note projection; legacy kind remains for API compatibility. */
  noteSubtype?: LibraryNoteSubtype;
  noteSubtypes?: LibraryNoteSubtype[];
  status: "active" | "archived";
  updatedAt: string;
  excerpt: string;
  tags: string[];
  source?: string;
};

export type LibraryCardsResponse = {
  items: LibraryCard[];
  nextCursor: string | null;
};

export type LibraryCardPage = LibraryCardsResponse;

export type LibraryCardsFilter = {
  q?: string;
  kind?: Lowercase<LibraryContentKind>;
  subtype?: LibraryNoteSubtype | LibraryNoteSubtype[];
  status?: "active" | "archived" | "all";
  tag?: string;
  cursor?: string;
};

export function libraryCardsQuery(filter: LibraryCardsFilter) {
  const params = new URLSearchParams();
  if (filter.q) params.set("q", filter.q);
  if (filter.kind) params.set("kind", filter.kind);
  if (filter.subtype) {
    const subtypes = Array.isArray(filter.subtype)
      ? filter.subtype
      : [filter.subtype];
    for (const subtype of subtypes) params.append("subtype", subtype);
  }
  if (filter.status) params.set("status", filter.status);
  if (filter.tag) params.set("tag", filter.tag);
  if (filter.cursor) params.set("cursor", filter.cursor);
  return params.toString();
}

export async function readLibraryCards(
  filter: LibraryCardsFilter,
  signal?: AbortSignal,
): Promise<LibraryCardsResponse> {
  const query = libraryCardsQuery(filter);
  const response = await fetch(
    `/api/library/cards${query ? `?${query}` : ""}`,
    {
      cache: "no-store",
      signal,
    },
  );
  const payload = (await response.json().catch(() => null)) as
    (Partial<LibraryCardsResponse> & { error?: string }) | null;
  if (!response.ok) {
    throw new Error(
      payload && "error" in payload && typeof payload.error === "string"
        ? payload.error
        : "Library could not be loaded.",
    );
  }
  if (
    !payload ||
    !Array.isArray(payload.items) ||
    (payload.nextCursor !== null && typeof payload.nextCursor !== "string")
  )
    throw new Error("Library returned an invalid page.");
  return {
    items: payload.items as LibraryCard[],
    nextCursor: payload.nextCursor ?? null,
  };
}

export const LIBRARY_INVALIDATED_EVENT = "momentum:library-invalidated";

export function notifyLibraryCardsChanged() {
  if (typeof window !== "undefined")
    window.dispatchEvent(new Event(LIBRARY_INVALIDATED_EVENT));
}
