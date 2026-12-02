import { createHash } from "node:crypto";
import { libraryUnavailable } from "../../../../lib/db/http";
import {
  countLibraryCards,
  countLibraryNoteSubtypes,
  countLibraryTags,
  listLibraryCardRows,
  type ContentItemStatusFilter,
  type LibraryCardPosition,
} from "../../../../lib/db/library";
import type {
  LibraryCard,
  LibraryCardPage,
} from "../../../../lib/library-cards";
import type { LibraryContentKind } from "../../../../lib/library-kinds";
import { readableLibraryExcerpt } from "../../../../lib/library-text";
import { searchExcerpt } from "../../../../lib/search-excerpt";
import { normalizeTags, TagValidationError } from "../../../../lib/tags";
import {
  isLibraryNoteSubtype,
  type LibraryNoteSubtype,
} from "../../../../lib/library-note";
import { libraryNoteSubtypes } from "../../../../lib/library-note";

export const dynamic = "force-dynamic";

function cursorPosition(
  value: string,
  key: string,
): LibraryCardPosition | null {
  if (!/^[\w-]{1,512}$/.test(value)) return null;
  try {
    const cursor = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (
      cursor?.key === key &&
      [0, 1, 2].includes(cursor.rank) &&
      typeof cursor.updated === "string" &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(cursor.updated) &&
      Number.isFinite(Date.parse(cursor.updated)) &&
      typeof cursor.id === "string" &&
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(cursor.id)
    ) {
      return { rank: cursor.rank, updated: cursor.updated, id: cursor.id };
    }
  } catch {
    return null;
  }
  return null;
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const query = (params.get("q") ?? "").trim();
  const requestedScope = params.get("scope");
  const requestedSort = params.get("sort") ?? "relevance";
  const requestedStatus = params.get("status") ?? "active";
  const requestedKind = params.get("kind");
  const requestedSubtypes = params
    .getAll("subtype")
    .flatMap((value) => value.split(","))
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  const requestedTags = params
    .getAll("tag")
    .flatMap((value) => value.split(","))
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  const tagMode = params.get("tagMode") === "any" ? "any" : "all";
  const unresolved = params.get("unresolved") === "true";
  const archiveMonth = params.get("archiveMonth")?.trim() || undefined;
  const outstanding = params.get("outstanding") === "true";
  const unfiled = params.get("unfiled") === "true";
  const untagged = params.get("untagged") === "true";
  const scope = requestedScope === "library" ? "library" : undefined;
  if (requestedScope !== null && scope === undefined)
    return Response.json(
      { error: "Choose the library scope." },
      { status: 400 },
    );
  const kinds = new Map<string, LibraryContentKind>([
    ["note", "Note"],
    ["link", "Link"],
    ["review", "Review"],
  ]);
  if (!["active", "archived", "all"].includes(requestedStatus))
    return Response.json(
      { error: "Choose active, archived or all." },
      { status: 400 },
    );
  const statusFilter = requestedStatus as ContentItemStatusFilter;
  if (requestedSort !== "relevance" && requestedSort !== "recent")
    return Response.json(
      { error: "Choose relevance or recently edited sorting." },
      { status: 400 },
    );
  const kind = requestedKind === null ? undefined : kinds.get(requestedKind);
  if (requestedKind !== null && !kind)
    return Response.json(
      { error: "Choose note, link or review." },
      { status: 400 },
    );
  const subtype = requestedSubtypes.length
    ? requestedSubtypes.every(isLibraryNoteSubtype)
      ? (Array.from(new Set(requestedSubtypes)) as LibraryNoteSubtype[])
      : null
    : undefined;
  if (subtype === null)
    return Response.json(
      { error: "Choose note, resource, gallery, link or tool subtype." },
      { status: 400 },
    );

  try {
    const tags = requestedTags.length ? normalizeTags(requestedTags) : [];
    if (requestedTags.length && tags.length !== requestedTags.length)
      return Response.json(
        { error: "Tag must not be empty." },
        { status: 400 },
      );
    if (archiveMonth && !/^\d{4}-(0[1-9]|1[0-2])$/.test(archiveMonth))
      return Response.json(
        { error: "Archive month is invalid." },
        { status: 400 },
      );
    const key = createHash("sha256")
      .update(
        JSON.stringify([
          scope,
          query,
          statusFilter,
          kind,
          tags,
          tagMode,
          unresolved,
          archiveMonth,
          outstanding,
          unfiled,
          untagged,
          subtype,
          requestedSort,
        ]),
      )
      .digest("base64url");
    const cursor = params.get("cursor");
    const after = cursor === null ? undefined : cursorPosition(cursor, key);
    if (after === null)
      return Response.json(
        { error: "This page no longer matches the Library filters." },
        { status: 400 },
      );

    const filters = {
      excludeScratch: scope === "library",
      query,
      kind,
      statusFilter,
      tags,
      tagMode,
      unresolved,
      archiveMonth,
      outstanding,
      unfiled,
      untagged,
      sort: requestedSort,
      subtype: subtype ?? undefined,
    } as const;
    const [rows, total, subtypeCounts, facets] = await Promise.all([
      listLibraryCardRows(filters, after),
      after ? undefined : countLibraryCards(filters),
      after ? undefined : countLibraryNoteSubtypes(filters),
      scope === "library" && !after ? countLibraryTags(filters) : undefined,
    ]);
    const page = rows.slice(0, 25);
    const last = rows.length > page.length ? page.at(-1) : undefined;
    const response: LibraryCardPage = {
      items: page.map(
        ({
          id,
          title,
          kind,
          status,
          updatedAt,
          archivedAt,
          version,
          body,
          searchBody,
          tags,
          source,
          reviewDecision,
          noteSubtype,
        }) => ({
          id,
          title,
          kind: kind as LibraryContentKind,
          status: status as "active" | "archived",
          updatedAt: updatedAt.toISOString(),
          archivedAt: archivedAt ? archivedAt.toISOString() : null,
          version,
          excerpt: readableLibraryExcerpt(body, 360),
          ...(query
            ? {
                searchSnippet:
                  searchExcerpt(searchBody, query) ??
                  searchExcerpt(body, query),
              }
            : {}),
          tags,
          noteSubtype: noteSubtype as LibraryCard["noteSubtype"],
          noteSubtypes: libraryNoteSubtypes(kind, tags),
          ...(source ? { source } : {}),
          ...(kind === "Review"
            ? {
                reviewDecision: reviewDecision as LibraryCard["reviewDecision"],
              }
            : {}),
        }),
      ),
      nextCursor: last
        ? Buffer.from(
            JSON.stringify({
              key,
              rank: last.rank,
              updated: last.updated,
              id: last.id,
            }),
          ).toString("base64url")
        : null,
      total,
      ...(subtypeCounts ? { subtypeCounts } : {}),
      ...(facets ?? {}),
    };
    return Response.json(response, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof TagValidationError)
      return Response.json({ error: error.message }, { status: 400 });
    return libraryUnavailable();
  }
}
