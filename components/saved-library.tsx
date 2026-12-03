"use client";

import {
  type ComponentPropsWithRef,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FolderInput, Search, Shapes, Tags } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { LibraryScreen, libraryTabHref, type LibraryTab } from "./screens";
import { LibraryDiscover } from "./library-discover";
import { PeopleView } from "./people-view";
import { useCamp } from "./camp";
import { Dialog } from "./camp-dialog";
import {
  LIBRARY_INVALIDATED_EVENT,
  notifyLibraryCardsChanged,
  readLibraryCards,
  type LibraryCard,
  type LibraryCardsFilter,
  type LibraryCardsResponse,
} from "../lib/library-cards";
import type { LibraryNoteSubtype } from "../lib/library-note";

type LibraryPanel = "search" | "subtype" | "tags";

function LibraryAction({
  label,
  children,
  ...props
}: ComponentPropsWithRef<"button"> & { label: string }) {
  return (
    <button
      {...props}
      type="button"
      className="library-toolbar-control"
      aria-label={label}
    >
      {children}
      <span className="library-toolbar-tooltip" aria-hidden="true">
        {label}
      </span>
    </button>
  );
}

type PageState = {
  items: LibraryCard[];
  nextCursor: string | null;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  loadMoreError: string | null;
  total?: number;
  subtypeCounts?: Record<string, number>;
  tagCounts?: LibraryCardsResponse["tagCounts"];
  untaggedCount?: number;
};

const libraryPositionKey = "momentum:library-position";
const cardSelector = "[data-library-card-container-id]";

type LibraryPosition = {
  id: string;
  y: number;
  top?: number;
  minimumItems: number;
  path: string;
  restoreFocus?: boolean;
};

function libraryHeaderOffset() {
  const header = document.querySelector<HTMLElement>(".topbar");
  return Math.max(72, (header?.getBoundingClientRect().bottom ?? 0) + 16);
}

const EMPTY_PAGE: PageState = {
  items: [],
  nextCursor: null,
  loading: false,
  loadingMore: false,
  error: null,
  loadMoreError: null,
};

function pageFilter(
  tab: LibraryTab,
  query: string,
  tag: string,
  subtype: string,
  sort: "recent" | "relevance",
  tags: string[],
  tagMode: "all" | "any",
  unresolved: boolean,
  archiveMonth: string,
  unfiled: boolean,
  archiveKind: string,
  untagged: boolean,
): LibraryCardsFilter {
  return {
    ...(tab !== "Archived" ? { scope: "library" as const } : {}),
    ...(untagged && tab !== "Archived" ? { untagged: true } : {}),
    ...(query ? { q: query } : {}),
    ...(tab === "Notes" ? { sort } : {}),
    ...(tag ? { tag } : {}),
    ...(tags.length ? { tags, tagMode } : {}),
    ...(unresolved ? { unresolved: true } : {}),
    ...(archiveMonth ? { archiveMonth } : {}),
    ...(unfiled ? { unfiled: true } : {}),
    ...(tab === "Archived" && archiveKind
      ? { kind: archiveKind as LibraryCardsFilter["kind"] }
      : {}),
    ...(subtype ? { subtype: subtype as LibraryNoteSubtype } : {}),
    ...(tab === "Notes" ? { kind: "note" as const } : {}),
    ...(tab === "Archived"
      ? { status: "archived" as const }
      : { status: "active" as const }),
  };
}

function sameCardPage(a: LibraryCard[], b: LibraryCard[]) {
  return (
    a.length === b.length && a.every((card, index) => card.id === b[index].id)
  );
}

export function SavedLibrary({
  archive = false,
  reviewContent,
}: {
  archive?: boolean;
  reviewContent?: ReactNode;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { openCapture } = useCamp();
  const router = useRouter();
  const view = searchParams.get("view");
  const tab: LibraryTab = archive
    ? "Archived"
    : view === "people"
      ? "People"
      : view === "discover"
        ? "Discover"
        : view === "notes"
          ? "Notes"
          : view === "review"
            ? "Review"
            : "Browse";
  const person = tab === "People" ? searchParams.get("person") : null;
  const query = searchParams.get("q")?.trim() ?? "";
  const tag = searchParams.get("tag")?.trim() ?? "";
  const tags = useMemo(
    () =>
      searchParams
        .getAll("tag")
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean),
    [searchParams],
  );
  const untagged = !archive && searchParams.get("untagged") === "true";
  const tagMode = searchParams.get("tagMode") === "any" ? "any" : "all";
  const unresolved = searchParams.get("unresolved") === "true";
  const archiveMonth = searchParams.get("archiveMonth")?.trim() ?? "";
  const unfiled = searchParams.get("unfiled") === "true";
  const archiveKind = searchParams.get("kind")?.trim().toLowerCase() ?? "";
  const subtype = searchParams.get("subtype")?.trim().toLowerCase() ?? "";
  const sort =
    searchParams.get("sort") === "relevance" ? "relevance" : "recent";
  const filter = useMemo(
    () =>
      pageFilter(
        tab,
        query,
        tag,
        subtype,
        sort,
        tags,
        tagMode,
        unresolved,
        archiveMonth,
        unfiled,
        archiveKind,
        untagged,
      ),
    [
      tab,
      query,
      tag,
      subtype,
      sort,
      tags,
      tagMode,
      unresolved,
      archiveMonth,
      unfiled,
      archiveKind,
      untagged,
    ],
  );
  const filterKey = JSON.stringify(filter);
  const [page, setPage] = useState<PageState>(EMPTY_PAGE);
  const [restored, setRestored] = useState<LibraryCard | null>(null);
  const [cardActionPending, setCardActionPending] = useState(false);
  const [cardActionError, setCardActionError] = useState("");
  const [deletePrompt, setDeletePrompt] = useState<{
    card: LibraryCard;
    opener: HTMLButtonElement;
  } | null>(null);
  const [undoCard, setUndoCard] = useState<LibraryCard | null>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  const restoredLink = useRef<HTMLAnchorElement>(null);
  const closeDeletePrompt = useCallback(() => setDeletePrompt(null), []);
  const [returnPosition, setReturnPosition] = useState<LibraryPosition | null>(
    null,
  );
  const [toolbar, setToolbar] = useState<{
    tab: LibraryTab;
    panel: LibraryPanel | null;
  }>({ tab, panel: null });
  if (toolbar.tab !== tab) setToolbar({ tab, panel: null });
  const panel = toolbar.tab === tab ? toolbar.panel : null;
  const searchTrigger = useRef<HTMLButtonElement>(null);
  const subtypeTrigger = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const subtypeInput = useRef<HTMLSelectElement>(null);
  const tagTrigger = useRef<HTMLButtonElement>(null);
  const tagSearchInput = useRef<HTMLInputElement>(null);
  const [tagSearch, setTagSearch] = useState("");
  const showsListing =
    tab === "Browse" || tab === "Notes" || tab === "Archived";
  const showsTags = tab === "Browse" || tab === "Notes";
  const tagQuery = tagSearch.trim().toLowerCase();
  const matchingTags = page.tagCounts?.filter(({ tag }) =>
    tag.includes(tagQuery),
  );
  const matchesUntagged = "untagged".includes(tagQuery);
  const viewPath =
    pathname + (searchParams.size ? "?" + searchParams.toString() : "");
  const restoring = useRef(true);
  const openingCard = useRef(false);
  const pendingActionPosition = useRef<LibraryPosition | null>(null);
  const sequence = useRef(0);
  const initialLoad = useRef<{
    key: string;
    controller: AbortController;
  } | null>(null);

  useEffect(() => {
    if (panel === "search") searchInput.current?.focus();
    if (panel === "subtype") subtypeInput.current?.focus();
    if (panel === "tags") tagSearchInput.current?.focus();
  }, [panel]);

  useEffect(() => {
    if (searchInput.current) searchInput.current.value = query;
  }, [query, tab]);

  const loadFirstPage = useCallback(
    async (signal?: AbortSignal) => {
      const requestSequence = ++sequence.current;
      const position =
        pendingActionPosition.current?.path === viewPath
          ? pendingActionPosition.current
          : null;
      if (!position)
        setPage((current) => ({
          ...current,
          items: [],
          nextCursor: null,
          subtypeCounts: undefined,
          tagCounts: undefined,
          untaggedCount: undefined,
          loading: true,
          loadingMore: false,
          error: null,
          loadMoreError: null,
        }));
      try {
        const firstPage = await readLibraryCards(filter, signal);
        if (requestSequence !== sequence.current) return;
        const items = new Map(firstPage.items.map((item) => [item.id, item]));
        let nextCursor = firstPage.nextCursor;
        // Keep the existing cards visible until the same depth has been read.
        while (position && nextCursor && items.size < position.minimumItems) {
          const nextPage = await readLibraryCards(
            { ...filter, cursor: nextCursor },
            signal,
          );
          if (requestSequence !== sequence.current) return;
          for (const item of nextPage.items) items.set(item.id, item);
          if (nextCursor === nextPage.nextCursor) break;
          nextCursor = nextPage.nextCursor;
        }
        setPage({
          items: [...items.values()],
          total: firstPage.total,
          subtypeCounts: firstPage.subtypeCounts,
          tagCounts: firstPage.tagCounts,
          untaggedCount: firstPage.untaggedCount,
          nextCursor,
          loading: false,
          loadingMore: false,
          error: null,
          loadMoreError: null,
        });
        if (position) {
          pendingActionPosition.current = null;
          setReturnPosition(position);
        }
      } catch (cause) {
        if (signal?.aborted || requestSequence !== sequence.current) return;
        if (position) {
          pendingActionPosition.current = null;
          setCardActionError("The Library list could not be updated.");
          return;
        }
        setPage((current) => ({
          ...current,
          loading: false,
          error:
            cause instanceof Error
              ? cause.message
              : "Library could not be loaded.",
        }));
      }
    },
    [filter, viewPath],
  );

  const loadMore = useCallback(async () => {
    if (!page.nextCursor || page.loading || page.loadingMore) return;
    const cursor = page.nextCursor;
    const requestSequence = sequence.current;
    setPage((current) => ({
      ...current,
      loadingMore: true,
      loadMoreError: null,
    }));
    try {
      const result: LibraryCardsResponse = await readLibraryCards({
        ...filter,
        cursor,
      });
      if (requestSequence !== sequence.current) return;
      setPage((current) => {
        const items = sameCardPage(current.items, result.items)
          ? result.items
          : Array.from(
              new Map(
                [...current.items, ...result.items].map((item) => [
                  item.id,
                  item,
                ]),
              ).values(),
            );
        return {
          ...current,
          items,
          nextCursor: result.nextCursor,
          loadingMore: false,
          loadMoreError: null,
        };
      });
    } catch (cause) {
      if (requestSequence !== sequence.current) return;
      setPage((current) => ({
        ...current,
        loadingMore: false,
        loadMoreError:
          cause instanceof Error
            ? cause.message
            : "More Library items could not be loaded.",
      }));
    }
  }, [filter, page.loading, page.loadingMore, page.nextCursor]);

  useEffect(() => {
    if (!showsListing) {
      initialLoad.current?.controller.abort();
      initialLoad.current = null;
      sequence.current++;
      setPage(EMPTY_PAGE);
      return;
    }
    const key = `${tab}:${filterKey}`;
    if (initialLoad.current?.key === key) return;
    initialLoad.current?.controller.abort();
    const controller = new AbortController();
    initialLoad.current = { key, controller };
    void loadFirstPage(controller.signal);
    return () => {
      // Keep the request alive through React's development effect replay;
      // the next distinct filter aborts it before starting another request.
    };
  }, [filterKey, loadFirstPage, showsListing, tab]);

  useEffect(() => {
    if (tab === "Review") return;
    try {
      const currentQuery = searchParams.toString();
      window.sessionStorage.setItem(
        "momentum:library-return",
        `${pathname}${currentQuery ? `?${currentQuery}` : ""}`,
      );
    } catch {
      // Library navigation remains usable when browser storage is unavailable.
    }
  }, [pathname, searchParams, tab]);

  useEffect(() => {
    restoring.current = true;
    openingCard.current = false;
    const timer = window.setTimeout(() => {
      let position: LibraryPosition | null = null;
      try {
        const raw = window.sessionStorage.getItem(libraryPositionKey);
        const saved = raw
          ? (JSON.parse(raw) as Partial<LibraryPosition>)
          : null;
        if (
          saved?.path === viewPath &&
          typeof saved.id === "string" &&
          typeof saved.y === "number" &&
          typeof saved.minimumItems === "number"
        ) {
          position = {
            ...saved,
            id: saved.id,
            y: saved.y,
            minimumItems: saved.minimumItems,
            path: viewPath,
          };
        }
      } catch {
        // Keep browsing usable if session storage is unavailable.
      }
      setReturnPosition(position);
      if (!position) restoring.current = false;
    }, 0);
    return () => window.clearTimeout(timer);
  }, [viewPath]);

  useEffect(() => {
    if (
      !returnPosition ||
      returnPosition.path !== viewPath ||
      page.loading ||
      page.loadingMore ||
      page.error ||
      page.loadMoreError
    )
      return;
    if (page.nextCursor && page.items.length < returnPosition.minimumItems) {
      void loadMore();
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      const link = document.querySelector<HTMLElement>(
        '[data-library-card-id="' + CSS.escape(returnPosition.id) + '"]',
      );
      const card = link?.closest<HTMLElement>(cardSelector) ?? link;
      const header = libraryHeaderOffset();
      const top =
        returnPosition.restoreFocus === false
          ? returnPosition.top
          : Math.min(
              Math.max(returnPosition.top ?? header, header),
              Math.max(header, innerHeight - 80),
            );
      const y =
        card && typeof top === "number"
          ? window.scrollY + card.getBoundingClientRect().top - top
          : returnPosition.y;
      window.scrollTo({ top: y, behavior: "auto" });
      if (link && returnPosition.restoreFocus !== false) {
        link.setAttribute("data-library-return-card", "true");
        link.focus({ preventScroll: true });
      }
      restoring.current = false;
      setReturnPosition(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [loadMore, page, returnPosition, viewPath]);

  useEffect(() => {
    if (!showsListing) return;
    const invalidate = () => {
      void loadFirstPage();
    };
    window.addEventListener(LIBRARY_INVALIDATED_EVENT, invalidate);
    window.addEventListener("focus", invalidate);
    return () => {
      window.removeEventListener(LIBRARY_INVALIDATED_EVENT, invalidate);
      window.removeEventListener("focus", invalidate);
    };
  }, [loadFirstPage, showsListing]);

  const savePosition = useCallback(
    (id: string, top: number, restoreFocus: boolean) => {
      const index = page.items.findIndex((item) => item.id === id);
      if (index < 0) return;
      try {
        window.sessionStorage.setItem(
          libraryPositionKey,
          JSON.stringify({
            id,
            y: window.scrollY,
            top,
            minimumItems: page.items.length,
            path: viewPath,
            restoreFocus,
          } satisfies LibraryPosition),
        );
      } catch {
        // Keep navigation usable if session storage is unavailable.
      }
    },
    [page.items, viewPath],
  );

  useEffect(() => {
    let frame = 0;
    const flush = () => {
      if (restoring.current || openingCard.current) return;
      const header = libraryHeaderOffset();
      const cards = Array.from(
        document.querySelectorAll<HTMLElement>(cardSelector),
      );
      const card = cards.find((element) => {
        const bounds = element.getBoundingClientRect();
        return bounds.bottom > header && bounds.top < window.innerHeight - 80;
      });
      if (card?.dataset.libraryCardContainerId) {
        savePosition(
          card.dataset.libraryCardContainerId,
          card.getBoundingClientRect().top,
          false,
        );
      }
    };
    const scroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        flush();
      });
    };
    window.addEventListener("scroll", scroll, { passive: true });
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("scroll", scroll);
      window.removeEventListener("pagehide", flush);
      window.cancelAnimationFrame(frame);
    };
  }, [savePosition]);

  const onCardOpen = (card: LibraryCard) => {
    const element = document.querySelector<HTMLElement>(
      '[data-library-card-id="' + CSS.escape(card.id) + '"]',
    );
    const container = element?.closest<HTMLElement>(cardSelector) ?? element;
    if (container)
      savePosition(card.id, container.getBoundingClientRect().top, true);
    openingCard.current = true;
  };

  function listHref(params: URLSearchParams) {
    return params.size ? `${pathname}?${params.toString()}` : pathname;
  }

  const onSubtypeChange = (value: string) => {
    const params = new URLSearchParams(searchParams.toString());
    if (value) params.set("subtype", value);
    else params.delete("subtype");
    router.push(listHref(params));
  };

  function applyListFilter(
    name: "q" | "sort" | "archiveMonth" | "kind",
    value: string,
  ) {
    const params = new URLSearchParams(searchParams.toString());
    if (value) params.set(name, value);
    else params.delete(name);
    router.push(listHref(params));
  }

  function selectTagGroup(group: string | null, noTags = false) {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("tag");
    params.delete("tagMode");
    params.delete("untagged");
    if (group) params.set("tag", group);
    if (noTags) params.set("untagged", "true");
    router.push(listHref(params));
    closePanel();
  }

  function applyTags(value: string) {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("tag");
    params.delete("untagged");
    for (const next of value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean))
      params.append("tag", next);
    if (params.toString() !== searchParams.toString())
      router.push(listHref(params));
  }

  function applyBooleanFilter(name: "unresolved" | "unfiled", value: boolean) {
    const params = new URLSearchParams(searchParams.toString());
    if (value) params.set(name, "true");
    else params.delete(name);
    router.push(listHref(params));
  }

  function closePanel() {
    setToolbar({ tab, panel: null });
    if (panel === "search") searchTrigger.current?.focus();
    if (panel === "subtype") subtypeTrigger.current?.focus();
    if (panel === "tags") tagTrigger.current?.focus();
  }

  function togglePanel(next: LibraryPanel) {
    if (panel === next) closePanel();
    else {
      if (next === "search" && searchInput.current)
        searchInput.current.value = query;
      if (next === "tags") setTagSearch("");
      setToolbar({ tab, panel: next });
    }
  }

  function onPanelKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape" && panel) {
      event.preventDefault();
      event.stopPropagation();
      closePanel();
    }
  }

  function rememberCardActionPosition(cardId: string) {
    const visibleCard = Array.from(
      document.querySelectorAll<HTMLElement>(cardSelector),
    ).find((element) => {
      const bounds = element.getBoundingClientRect();
      const header = libraryHeaderOffset();
      return (
        element.dataset.libraryCardContainerId !== cardId &&
        bounds.bottom > header &&
        bounds.top < window.innerHeight - 80
      );
    });
    const position: LibraryPosition = {
      id: visibleCard?.dataset.libraryCardContainerId ?? cardId,
      y: window.scrollY,
      top: visibleCard?.getBoundingClientRect().top,
      minimumItems: page.items.length,
      path: viewPath,
      restoreFocus: false,
    };
    pendingActionPosition.current = position;
    setReturnPosition(position);
  }

  async function changeCardStatus(
    card: LibraryCard,
    status: "active" | "archived",
  ) {
    if (cardActionPending || card.version === undefined) return;
    setCardActionPending(true);
    setCardActionError("");
    const movingToArchive = status === "archived";
    const failureMessage = movingToArchive
      ? "The note could not be moved to Archive."
      : "The item could not be restored.";
    try {
      const response = await fetch(
        `/api/library/${encodeURIComponent(card.id)}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ version: card.version, status }),
        },
      );
      const body = (await response.json().catch(() => null)) as {
        error?: string;
        item?: { version?: number };
      } | null;
      if (!response.ok || typeof body?.item?.version !== "number") {
        if (response.status === 404 || response.status === 409) {
          rememberCardActionPosition(card.id);
          void loadFirstPage();
        }
        throw new Error(body?.error ?? failureMessage);
      }
      if (movingToArchive) {
        setRestored(null);
        setUndoCard({ ...card, status, version: body.item.version });
      } else {
        setUndoCard(null);
        setRestored(card);
      }
      rememberCardActionPosition(card.id);
      notifyLibraryCardsChanged();
    } catch (failure) {
      setCardActionError(
        failure instanceof Error ? failure.message : failureMessage,
      );
    } finally {
      setCardActionPending(false);
    }
  }

  useEffect(() => {
    if (undoCard) undoButton.current?.focus({ preventScroll: true });
    else if (restored) restoredLink.current?.focus({ preventScroll: true });
  }, [restored, undoCard]);

  const retryFirstPage = () => void loadFirstPage();
  const retryLoadMore = () => void loadMore();

  return (
    <LibraryScreen
      cards={page.items}
      cardsTotal={page.total}
      onRestoreLibraryCard={(card) => void changeCardStatus(card, "active")}
      onDeleteLibraryCard={(card, opener) => setDeletePrompt({ card, opener })}
      cardActionPending={cardActionPending}
      savedTab={tab}
      libraryActions={
        showsListing && (
          <div
            className="library-toolbar-actions"
            role="group"
            aria-label="Library actions"
            onKeyDown={onPanelKeyDown}
          >
            <LibraryAction
              ref={searchTrigger}
              label="Search Library"
              aria-expanded={panel === "search"}
              aria-controls="library-search-panel"
              onClick={() => togglePanel("search")}
            >
              <Search size={20} aria-hidden="true" />
            </LibraryAction>
            <LibraryAction
              ref={subtypeTrigger}
              label="Subtype"
              aria-expanded={panel === "subtype"}
              aria-controls="library-subtype-panel"
              onClick={() => togglePanel("subtype")}
            >
              <Shapes size={20} aria-hidden="true" />
            </LibraryAction>
            {showsTags && (
              <LibraryAction
                ref={tagTrigger}
                label="Tags"
                aria-expanded={panel === "tags"}
                aria-controls="library-tags-panel"
                onClick={() => togglePanel("tags")}
              >
                <Tags size={20} aria-hidden="true" />
              </LibraryAction>
            )}
            {(tab === "Browse" || tab === "Archived") && (
              <LibraryAction
                label="Needs filing"
                aria-pressed={unfiled}
                onClick={() => applyBooleanFilter("unfiled", !unfiled)}
              >
                <FolderInput size={20} aria-hidden="true" />
              </LibraryAction>
            )}
          </div>
        )
      }
      discoverContent={<LibraryDiscover />}
      reviewContent={reviewContent}
      peopleContent={
        <PeopleView key={person} initialPersonId={person ?? undefined} />
      }
      libraryFilterControls={
        <>
          {showsListing && (
            <div
              id="library-search-panel"
              hidden={panel !== "search"}
              onKeyDown={onPanelKeyDown}
            >
              <form
                className="library-list-search"
                role="search"
                onSubmit={(event) => {
                  event.preventDefault();
                  const value = searchInput.current?.value.trim() ?? "";
                  applyListFilter("q", value);
                }}
              >
                <label htmlFor="library-list-search">
                  {tab === "Notes"
                    ? "Search notes"
                    : tab === "Archived"
                      ? "Search archived items"
                      : "Search Library"}
                </label>
                <input
                  id="library-list-search"
                  ref={searchInput}
                  type="search"
                  name="q"
                  defaultValue={query}
                />
                <button type="submit" className="secondary-button">
                  Search
                </button>
              </form>
            </div>
          )}
          {showsListing && (
            <div
              id="library-subtype-panel"
              hidden={panel !== "subtype"}
              onKeyDown={onPanelKeyDown}
            >
              <div className="library-subtype-picker">
                <label htmlFor="library-subtype-filter">Subtype</label>
                <select
                  id="library-subtype-filter"
                  ref={subtypeInput}
                  value={subtype}
                  onChange={(event) => {
                    onSubtypeChange(event.target.value);
                    closePanel();
                  }}
                >
                  <option value="">All subtypes</option>
                  {[
                    ["resource", "Resource"],
                    ["gallery", "Gallery"],
                    ["link", "Link"],
                    ["tool", "Tool"],
                    ["journal", "Journal"],
                    ["memory", "Memory"],
                    ["person", "Person"],
                    ["runbook", "Runbook"],
                    ["reference", "Reference"],
                  ].map(([value, label]) => (
                    <option value={value} key={value}>
                      {label}
                      {page.subtypeCounts &&
                        ` (${page.subtypeCounts[value] ?? 0})`}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
          {showsTags && (
            <section
              id="library-tags-panel"
              aria-label="Tag groups"
              hidden={panel !== "tags"}
              onKeyDown={onPanelKeyDown}
            >
              <div className="library-tag-groups">
                <label htmlFor="library-tag-search">Find a tag</label>
                <input
                  id="library-tag-search"
                  ref={tagSearchInput}
                  type="search"
                  value={tagSearch}
                  onChange={(event) => setTagSearch(event.target.value)}
                />
                <ul>
                  <li>
                    <button
                      type="button"
                      className="secondary-button"
                      aria-pressed={!tags.length && !untagged}
                      onClick={() => selectTagGroup(null)}
                    >
                      All notes
                    </button>
                  </li>
                  {matchesUntagged && (
                    <li>
                      <button
                        type="button"
                        className="secondary-button"
                        aria-pressed={untagged}
                        onClick={() => selectTagGroup(null, true)}
                      >
                        <span>Untagged</span>
                        {page.untaggedCount !== undefined && (
                          <span>{page.untaggedCount}</span>
                        )}
                      </button>
                    </li>
                  )}
                  {matchingTags?.map(({ tag, count }) => (
                    <li key={tag}>
                      <button
                        type="button"
                        className="secondary-button"
                        aria-pressed={
                          tags.length === 1 && tags[0] === tag && !untagged
                        }
                        onClick={() => selectTagGroup(tag)}
                      >
                        <span>{tag}</span>
                        <span>{count}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                {page.loading && (
                  <p className="form-note" role="status">
                    Loading tags…
                  </p>
                )}
                {page.error && (
                  <p className="form-note">Tags are unavailable.</p>
                )}
                {matchingTags?.length === 0 && !matchesUntagged && (
                  <p className="form-note">No matching tags.</p>
                )}
              </div>
            </section>
          )}
          {showsListing && cardActionError && (
            <p className="form-note" role="alert">
              {cardActionError}
            </p>
          )}
          {showsListing && undoCard && (
            <div className="library-active-filters">
              <span role="status">Moved “{undoCard.title}” to Archive.</span>
              <button
                ref={undoButton}
                type="button"
                className="secondary-button"
                disabled={cardActionPending}
                onClick={() => void changeCardStatus(undoCard, "active")}
              >
                Undo
              </button>
            </div>
          )}
          {showsListing && !undoCard && restored && (
            <p className="form-note" role="status">
              Restored “{restored.title}” to Library.{" "}
              <Link
                ref={restoredLink}
                href={`/library/${encodeURIComponent(restored.id)}`}
              >
                Open restored record
              </Link>
            </p>
          )}
          {showsListing && deletePrompt && (
            <Dialog
              title="Delete note?"
              opener={deletePrompt.opener}
              onClose={closeDeletePrompt}
              initialFocus="[data-library-delete-cancel]"
            >
              <p>Move “{deletePrompt.card.title}” to Settings → Archive.</p>
              <div className="editor-actions">
                <button
                  type="button"
                  className="secondary-button"
                  data-library-delete-cancel
                  onClick={closeDeletePrompt}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="button button-primary"
                  onClick={() => {
                    closeDeletePrompt();
                    void changeCardStatus(deletePrompt.card, "archived");
                  }}
                >
                  Move to Archive
                </button>
              </div>
            </Dialog>
          )}
          <div
            className="library-filter-controls"
            role="group"
            aria-label="Library filters"
            hidden={tab === "Browse" || !showsListing}
          >
            {tab === "Notes" && (
              <>
                <label htmlFor="library-note-tags">Tags</label>
                <input
                  id="library-note-tags"
                  key={tags.join(", ")}
                  type="search"
                  placeholder="tag-one, tag-two"
                  defaultValue={tags.join(", ")}
                  onBlur={(event) => applyTags(event.target.value)}
                />
                <label htmlFor="library-note-tag-mode">Match tags</label>
                <select
                  id="library-note-tag-mode"
                  value={tagMode}
                  onChange={(event) => {
                    const params = new URLSearchParams(searchParams.toString());
                    params.set("tagMode", event.target.value);
                    router.push(listHref(params));
                  }}
                >
                  <option value="all">All selected tags</option>
                  <option value="any">Any selected tag</option>
                </select>
                <label className="library-filter-check">
                  <input
                    type="checkbox"
                    checked={unresolved}
                    onChange={(event) =>
                      applyBooleanFilter("unresolved", event.target.checked)
                    }
                  />
                  Has unresolved links
                </label>
              </>
            )}
            {tab === "Archived" && (
              <>
                <label htmlFor="library-archive-kind">Original type</label>
                <select
                  id="library-archive-kind"
                  value={archiveKind}
                  onChange={(event) =>
                    applyListFilter("kind", event.target.value)
                  }
                >
                  <option value="">All types</option>
                  <option value="note">Notes</option>
                  <option value="link">Links</option>
                  <option value="review">Review items</option>
                </select>
                <label htmlFor="library-archive-month">Archive month</label>
                <input
                  id="library-archive-month"
                  type="month"
                  value={archiveMonth}
                  onChange={(event) =>
                    applyListFilter("archiveMonth", event.target.value)
                  }
                />
              </>
            )}
            {tab === "Notes" && (
              <>
                <label htmlFor="library-notes-sort">Sort by</label>
                <select
                  id="library-notes-sort"
                  value={sort}
                  onChange={(event) =>
                    applyListFilter("sort", event.target.value)
                  }
                >
                  <option value="recent">Edited recently</option>
                  <option value="relevance">Search relevance</option>
                </select>
              </>
            )}
          </div>
          {(query ||
            tag ||
            tags.length ||
            subtype ||
            unfiled ||
            untagged ||
            unresolved ||
            archiveMonth ||
            archiveKind) && (
            <div className="library-active-filters" aria-label="Active filters">
              <span>Filters</span>
              {query && <span className="filter-chip">Text: {query}</span>}
              {tag && <span className="filter-chip">Tag: #{tag}</span>}
              {tags.length > 1 && (
                <span className="filter-chip">
                  Tags ({tagMode}): {tags.join(", ")}
                </span>
              )}
              {subtype && <span className="filter-chip">{subtype}</span>}
              {unfiled && <span className="filter-chip">Needs filing</span>}
              {untagged && <span className="filter-chip">Untagged</span>}
              {unresolved && (
                <span className="filter-chip">Unresolved links</span>
              )}
              {archiveMonth && (
                <span className="filter-chip">Archived {archiveMonth}</span>
              )}
              {archiveKind && (
                <span className="filter-chip">Type: {archiveKind}</span>
              )}
              <button
                className="link-button"
                type="button"
                onClick={() => router.push(libraryTabHref(tab))}
              >
                Clear all
              </button>
            </div>
          )}
        </>
      }
      cardsLoading={showsListing && page.loading}
      cardsError={showsListing ? page.error : null}
      cardsLoadingMore={page.loadingMore}
      cardsLoadMoreError={page.loadMoreError}
      cardsHasMore={Boolean(page.nextCursor)}
      onLoadMore={page.loadMoreError ? retryLoadMore : loadMore}
      onRetry={retryFirstPage}
      onOpenLibraryCard={onCardOpen}
      realOnly
      onCapture={openCapture}
    />
  );
}
