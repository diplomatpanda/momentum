"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { LibraryScreen } from "./screens";
import { LibraryDiscover } from "./library-discover";
import { PeopleView } from "./people-view";
import { useCamp } from "./camp";
import {
  LIBRARY_INVALIDATED_EVENT,
  notifyLibraryCardsChanged,
  readLibraryCards,
  type LibraryCard,
  type LibraryCardsResponse,
} from "../lib/library-cards";
import type { LibraryNoteSubtype } from "../lib/library-note";

type SavedTab =
  "Discover" | "Browse" | "Notes" | "Review" | "Archived" | "People";

type PageState = {
  items: LibraryCard[];
  nextCursor: string | null;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  loadMoreError: string | null;
  total?: number;
};

const libraryPositionKey = "momentum:library-position";
const cardSelector = "[data-library-card-id]";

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

function libraryTabQuery(tab: SavedTab) {
  const params = new URLSearchParams();
  if (tab === "Discover") params.set("view", "discover");
  if (tab === "Notes") params.set("view", "notes");
  if (tab === "Review") params.set("view", "review");
  if (tab === "People") params.set("view", "people");
  if (tab === "Archived") params.set("status", "archived");
  const query = params.toString();
  return query ? `/library?${query}` : "/library";
}

function pageFilter(
  tab: SavedTab,
  query: string,
  tag: string,
  subtype: string,
  sort: "recent" | "relevance",
) {
  return {
    ...(query ? { q: query } : {}),
    ...(tab === "Notes" ? { sort } : {}),
    ...(tag ? { tag } : {}),
    ...(subtype ? { subtype: subtype as LibraryNoteSubtype } : {}),
    ...(tab === "Notes" ? { kind: "note" as const } : {}),
    ...(tab === "Review" ? { kind: "review" as const } : {}),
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

export function SavedLibrary() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { openCapture } = useCamp();
  const router = useRouter();
  const view = searchParams.get("view");
  const tab: SavedTab =
    view === "people"
      ? "People"
      : view === "discover"
        ? "Discover"
        : view === "notes"
          ? "Notes"
          : searchParams.get("status") === "archived"
            ? "Archived"
            : view === "review"
              ? "Review"
              : "Browse";
  const person = tab === "People" ? searchParams.get("person") : null;
  const query = searchParams.get("q")?.trim() ?? "";
  const tag = searchParams.get("tag")?.trim() ?? "";
  const subtype = searchParams.get("subtype")?.trim().toLowerCase() ?? "";
  const sort =
    searchParams.get("sort") === "relevance" ? "relevance" : "recent";
  const filter = useMemo(
    () => pageFilter(tab, query, tag, subtype, sort),
    [tab, query, tag, subtype, sort],
  );
  const filterKey = JSON.stringify(filter);
  const [page, setPage] = useState<PageState>(EMPTY_PAGE);
  const [restored, setRestored] = useState<LibraryCard | null>(null);
  const [restoreBusy, setRestoreBusy] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState("");
  const [returnPosition, setReturnPosition] = useState<LibraryPosition | null>(
    null,
  );
  const [reviewPendingCount, setReviewPendingCount] = useState<number | null>(
    null,
  );
  const [reviewResumeId, setReviewResumeId] = useState<string | null>(null);
  const viewPath =
    pathname + (searchParams.size ? "?" + searchParams.toString() : "");
  const restoring = useRef(true);
  const openingCard = useRef(false);
  const sequence = useRef(0);
  const initialLoad = useRef<{
    key: string;
    controller: AbortController;
  } | null>(null);

  useEffect(() => {
    if (tab !== "Review") return;
    const controller = new AbortController();
    void fetch("/api/movement/review?state=pending", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Review count unavailable.");
        const body = (await response.json()) as {
          counts?: { pending?: number };
          items?: { id: string; state: string }[];
        };
        if (controller.signal.aborted) return;
        setReviewPendingCount(
          body.counts?.pending ?? body.items?.length ?? null,
        );
        let previous: string | null = null;
        try {
          previous = sessionStorage.getItem("momentum:movement-review-current");
        } catch {
          // Review is still available with browser storage disabled.
        }
        setReviewResumeId(
          body.items?.some(
            ({ id, state }) => id === previous && state === "pending",
          )
            ? previous
            : null,
        );
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setReviewPendingCount(null);
          setReviewResumeId(null);
        }
      });
    return () => controller.abort();
  }, [tab]);

  const loadFirstPage = useCallback(
    async (signal?: AbortSignal) => {
      const requestSequence = ++sequence.current;
      setPage((current) => ({
        ...current,
        items: [],
        nextCursor: null,
        loading: true,
        loadingMore: false,
        error: null,
        loadMoreError: null,
      }));
      try {
        const result = await readLibraryCards(filter, signal);
        if (requestSequence !== sequence.current) return;
        setPage({
          items: result.items,
          total: result.total,
          nextCursor: result.nextCursor,
          loading: false,
          loadingMore: false,
          error: null,
          loadMoreError: null,
        });
      } catch (cause) {
        if (signal?.aborted || requestSequence !== sequence.current) return;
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
    [filter],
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
    if (tab === "Discover" || tab === "People") {
      initialLoad.current = null;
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
  }, [filterKey, loadFirstPage, tab]);

  useEffect(() => {
    try {
      const currentQuery = searchParams.toString();
      window.sessionStorage.setItem(
        "momentum:library-return",
        `${pathname}${currentQuery ? `?${currentQuery}` : ""}`,
      );
    } catch {
      // Library navigation remains usable when browser storage is unavailable.
    }
  }, [pathname, searchParams]);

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
      const card = document.querySelector<HTMLElement>(
        '[data-library-card-id="' + CSS.escape(returnPosition.id) + '"]',
      );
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
      if (card && returnPosition.restoreFocus !== false) {
        card.setAttribute("data-library-return-card", "true");
        card.focus({ preventScroll: true });
      }
      restoring.current = false;
      setReturnPosition(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [loadMore, page, returnPosition, viewPath]);

  useEffect(() => {
    if (tab === "Discover" || tab === "People") return;
    const invalidate = () => {
      void loadFirstPage();
    };
    window.addEventListener(LIBRARY_INVALIDATED_EVENT, invalidate);
    window.addEventListener("focus", invalidate);
    return () => {
      window.removeEventListener(LIBRARY_INVALIDATED_EVENT, invalidate);
      window.removeEventListener("focus", invalidate);
    };
  }, [loadFirstPage, tab]);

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
      if (card?.dataset.libraryCardId) {
        savePosition(
          card.dataset.libraryCardId,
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
    if (element)
      savePosition(card.id, element.getBoundingClientRect().top, true);
    openingCard.current = true;
  };

  const onTabChange = (next: SavedTab) => {
    if (next === tab) return;
    restoring.current = true;
    window.scrollTo({ top: 0, behavior: "auto" });
    window.history.pushState(null, "", libraryTabQuery(next));
  };

  const onSubtypeChange = (value: string) => {
    const params = new URLSearchParams(searchParams.toString());
    if (value) params.set("subtype", value);
    else params.delete("subtype");
    router.push(`/library?${params.toString()}`);
  };

  function applyListFilter(name: "q" | "sort", value: string) {
    const params = new URLSearchParams(searchParams.toString());
    if (value) params.set(name, value);
    else params.delete(name);
    const suffix = params.toString();
    router.push(suffix ? `/library?${suffix}` : "/library");
  }

  async function restoreCard(card: LibraryCard) {
    if (restoreBusy || card.version === undefined) return;
    setRestoreBusy(card.id);
    setRestoreError("");
    try {
      const response = await fetch(
        `/api/library/${encodeURIComponent(card.id)}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ version: card.version, status: "active" }),
        },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        if (response.status === 409) void loadFirstPage();
        throw new Error(body?.error ?? "The item could not be restored.");
      }
      setRestored(card);
      notifyLibraryCardsChanged();
    } catch (failure) {
      setRestoreError(
        failure instanceof Error
          ? failure.message
          : "The item could not be restored.",
      );
    } finally {
      setRestoreBusy(null);
    }
  }

  const retryFirstPage = () => void loadFirstPage();
  const retryLoadMore = () => void loadMore();

  return (
    <LibraryScreen
      cards={page.items}
      cardsTotal={page.total}
      onRestoreLibraryCard={restoreCard}
      restoreLibraryCardPending={restoreBusy !== null}
      savedTab={tab}
      onTabChange={onTabChange}
      includeDiscover
      discoverContent={<LibraryDiscover />}
      peopleContent={
        <PeopleView key={person} initialPersonId={person ?? undefined} />
      }
      libraryFilterControls={
        <>
          {(tab === "Notes" || tab === "Archived") && (
            <form
              key={query}
              className="library-list-search"
              onSubmit={(event) => {
                event.preventDefault();
                const value = new FormData(event.currentTarget).get("q");
                applyListFilter(
                  "q",
                  typeof value === "string" ? value.trim() : "",
                );
              }}
            >
              <label htmlFor="library-list-search">
                {tab === "Notes" ? "Search notes" : "Search archived items"}
              </label>
              <input
                id="library-list-search"
                type="search"
                name="q"
                defaultValue={query}
              />
              <button type="submit" className="secondary-button">
                Search
              </button>
            </form>
          )}
          {tab === "Archived" && (restored || restoreError) && (
            <p className="form-note" role={restoreError ? "alert" : "status"}>
              {restoreError || (
                <>
                  Restored “{restored?.title}” to Library.{" "}
                  <Link href="/library">Browse Library</Link>
                </>
              )}
            </p>
          )}
          <div
            className="library-filter-controls"
            role="group"
            aria-label="Library Note filters"
          >
            <label htmlFor="library-subtype-filter">Subtype</label>
            <select
              id="library-subtype-filter"
              value={subtype}
              onChange={(event) => onSubtypeChange(event.target.value)}
            >
              <option value="">All subtypes</option>
              <option value="resource">Resource</option>
              <option value="gallery">Gallery</option>
              <option value="link">Link</option>
              <option value="tool">Tool</option>
              <option value="journal">Journal</option>
              <option value="memory">Memory</option>
              <option value="person">Person</option>
              <option value="runbook">Runbook</option>
              <option value="reference">Reference</option>
            </select>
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
          {(query || tag || subtype) && (
            <div className="library-active-filters" aria-label="Active filters">
              <span>Filters</span>
              {query && <span className="filter-chip">Text: {query}</span>}
              {tag && <span className="filter-chip">Tag: #{tag}</span>}
              {subtype && <span className="filter-chip">{subtype}</span>}
              <button
                className="link-button"
                type="button"
                onClick={() => router.push(libraryTabQuery(tab))}
              >
                Clear all
              </button>
            </div>
          )}
        </>
      }
      reviewPendingCount={reviewPendingCount}
      reviewResumeId={reviewResumeId}
      cardsLoading={tab !== "Discover" && tab !== "People" && page.loading}
      cardsError={tab !== "Discover" && tab !== "People" ? page.error : null}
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
