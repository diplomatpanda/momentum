"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { LibraryScreen } from "./screens";
import { LibraryDiscover } from "./library-discover";
import { PeopleView } from "./people-view";
import { useCamp } from "./camp";
import {
  LIBRARY_INVALIDATED_EVENT,
  readLibraryCards,
  type LibraryCard,
  type LibraryCardsResponse,
} from "../lib/library-cards";

type SavedTab =
  "Discover" | "Browse" | "Notes" | "Review" | "Archived" | "People";

type PageState = {
  items: LibraryCard[];
  nextCursor: string | null;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  loadMoreError: string | null;
};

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

function pageFilter(tab: SavedTab, query: string, tag: string) {
  return {
    ...(query ? { q: query } : {}),
    ...(tag ? { tag } : {}),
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
  const filter = useMemo(() => pageFilter(tab, query, tag), [tab, query, tag]);
  const filterKey = JSON.stringify(filter);
  const [page, setPage] = useState<PageState>(EMPTY_PAGE);
  const [returnPosition, setReturnPosition] = useState<{
    id: string;
    y: number;
    minimumItems: number;
    path: string;
  } | null>(null);
  const sequence = useRef(0);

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
      setPage(EMPTY_PAGE);
      return;
    }
    const controller = new AbortController();
    void loadFirstPage(controller.signal);
    return () => {
      controller.abort();
      sequence.current += 1;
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
    try {
      const raw = window.sessionStorage.getItem("momentum:library-position");
      if (!raw) return;
      const saved = JSON.parse(raw) as {
        id?: string;
        y?: number;
        minimumItems?: number;
        path?: string;
      };
      if (
        typeof saved.id !== "string" ||
        typeof saved.y !== "number" ||
        typeof saved.minimumItems !== "number" ||
        typeof saved.path !== "string"
      )
        return;
      const currentPath = `${window.location.pathname}${window.location.search}`;
      if (saved.path !== currentPath) {
        window.sessionStorage.removeItem("momentum:library-position");
        return;
      }
      setReturnPosition({
        id: saved.id,
        y: saved.y,
        minimumItems: Math.max(1, saved.minimumItems),
        path: saved.path,
      });
    } catch {
      // Position restoration is a convenience, not a requirement for browsing.
    }
  }, []);

  useEffect(() => {
    if (
      !returnPosition ||
      page.loading ||
      page.loadingMore ||
      page.error ||
      page.loadMoreError
    )
      return;
    const card = page.items.find((item) => item.id === returnPosition.id);
    if (
      !card &&
      page.nextCursor &&
      page.items.length < returnPosition.minimumItems
    ) {
      void loadMore();
      return;
    }
    if (!card) {
      setReturnPosition(null);
      try {
        window.sessionStorage.removeItem("momentum:library-position");
      } catch {
        // Position restoration is a convenience, not a requirement for browsing.
      }
      return;
    }
    window.requestAnimationFrame(() => {
      window.scrollTo({ top: returnPosition.y, behavior: "auto" });
      const cardElement = Array.from(
        document.querySelectorAll<HTMLElement>("[data-library-card-id]"),
      ).find((element) => element.dataset.libraryCardId === returnPosition.id);
      cardElement?.setAttribute("data-library-return-card", "true");
      cardElement?.focus({ preventScroll: true });
    });
    setReturnPosition(null);
    try {
      window.sessionStorage.removeItem("momentum:library-position");
    } catch {
      // Position restoration is a convenience, not a requirement for browsing.
    }
  }, [loadMore, page, returnPosition]);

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

  const onCardOpen = (card: LibraryCard) => {
    try {
      const index = page.items.findIndex((item) => item.id === card.id);
      window.sessionStorage.setItem(
        "momentum:library-position",
        JSON.stringify({
          id: card.id,
          y: window.scrollY,
          minimumItems: Math.max(1, index + 1),
          path: `${window.location.pathname}${window.location.search}`,
        }),
      );
    } catch {
      // Detail navigation remains usable when browser storage is unavailable.
    }
  };

  const onTabChange = (next: SavedTab) => {
    if (next === tab) return;
    window.history.pushState(null, "", libraryTabQuery(next));
  };

  const retryFirstPage = () => void loadFirstPage();
  const retryLoadMore = () => void loadMore();

  return (
    <LibraryScreen
      cards={page.items}
      savedTab={tab}
      onTabChange={onTabChange}
      includeDiscover
      discoverContent={<LibraryDiscover />}
      peopleContent={
        <PeopleView key={person} initialPersonId={person ?? undefined} />
      }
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
