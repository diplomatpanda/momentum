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
  archivedAt?: string | null;
  version?: number;
  excerpt: string;
  /** A bounded match-centered excerpt when a text query is active. */
  searchSnippet?: string;
  tags: string[];
  source?: string;
  reviewDecision?: "pending" | "accepted" | "deferred" | null;
};

export type LibraryCardsResponse = {
  items: LibraryCard[];
  nextCursor: string | null;
  total?: number;
  subtypeCounts?: Record<string, number>;
  tagCounts?: Array<{ tag: string; count: number }>;
  untaggedCount?: number;
};

export type LibraryCardPage = LibraryCardsResponse;

export type LibraryCardsFilter = {
  scope?: "library";
  q?: string;
  kind?: Lowercase<LibraryContentKind>;
  subtype?: LibraryNoteSubtype | LibraryNoteSubtype[];
  status?: "active" | "archived" | "all";
  tag?: string;
  tags?: string[];
  tagMode?: "all" | "any";
  unresolved?: boolean;
  archiveMonth?: string;
  outstanding?: boolean;
  unfiled?: boolean;
  untagged?: boolean;
  sort?: "relevance" | "recent";
  cursor?: string;
};

export function libraryCardsQuery(filter: LibraryCardsFilter) {
  const params = new URLSearchParams();
  if (filter.scope) params.set("scope", filter.scope);
  if (filter.q) params.set("q", filter.q);
  if (filter.kind) params.set("kind", filter.kind);
  if (filter.subtype) {
    const subtypes = Array.isArray(filter.subtype)
      ? filter.subtype
      : [filter.subtype];
    for (const subtype of subtypes) params.append("subtype", subtype);
  }
  if (filter.status) params.set("status", filter.status);
  for (const tag of filter.tags ?? (filter.tag ? [filter.tag] : []))
    params.append("tag", tag);
  if (filter.tagMode) params.set("tagMode", filter.tagMode);
  if (filter.unresolved) params.set("unresolved", "true");
  if (filter.archiveMonth) params.set("archiveMonth", filter.archiveMonth);
  if (filter.outstanding) params.set("outstanding", "true");
  if (filter.unfiled) params.set("unfiled", "true");
  if (filter.untagged) params.set("untagged", "true");
  if (filter.sort) params.set("sort", filter.sort);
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
    ...(typeof payload.total === "number" ? { total: payload.total } : {}),
    ...(payload.subtypeCounts && typeof payload.subtypeCounts === "object"
      ? { subtypeCounts: payload.subtypeCounts as Record<string, number> }
      : {}),
    ...(Array.isArray(payload.tagCounts)
      ? {
          tagCounts: payload.tagCounts.filter(
            (entry): entry is { tag: string; count: number } =>
              Boolean(entry) &&
              typeof entry === "object" &&
              typeof (entry as { tag?: unknown }).tag === "string" &&
              typeof (entry as { count?: unknown }).count === "number",
          ),
        }
      : {}),
    ...(typeof payload.untaggedCount === "number"
      ? { untaggedCount: payload.untaggedCount }
      : {}),
  };
}

export const LIBRARY_INVALIDATED_EVENT = "momentum:library-invalidated";

export function notifyLibraryCardsChanged() {
  if (typeof window !== "undefined")
    window.dispatchEvent(new Event(LIBRARY_INVALIDATED_EVENT));
}
