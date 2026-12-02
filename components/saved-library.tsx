"use client";

import {
  type ComponentPropsWithRef,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FolderInput, ListChecks, Search, Tag } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { LibraryScreen, libraryTabHref, type LibraryTab } from "./screens";
import { LibraryDiscover } from "./library-discover";
import { PeopleView } from "./people-view";
import { useCamp } from "./camp";
import {
  LIBRARY_INVALIDATED_EVENT,
  notifyLibraryCardsChanged,
  readLibraryCards,
  type LibraryCard,
  type LibraryCardsFilter,
  type LibraryCardsResponse,
} from "../lib/library-cards";
import type { LibraryNoteSubtype } from "../lib/library-note";

type LibraryPanel = "search" | "subtype";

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
  outstanding: boolean,
  unfiled: boolean,
  archiveKind: string,
): LibraryCardsFilter {
  return {
    ...(query ? { q: query } : {}),
    ...(tab === "Notes" ? { sort } : {}),
    ...(tag ? { tag } : {}),
    ...(tags.length ? { tags, tagMode } : {}),
    ...(unresolved ? { unresolved: true } : {}),
    ...(archiveMonth ? { archiveMonth } : {}),
    ...(outstanding ? { outstanding: true } : {}),
    ...(unfiled ? { unfiled: true } : {}),
    ...(tab === "Archived" && archiveKind
      ? { kind: archiveKind as LibraryCardsFilter["kind"] }
      : {}),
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
  const tab: LibraryTab =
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
  const tags = searchParams
    .getAll("tag")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  const tagMode = searchParams.get("tagMode") === "any" ? "any" : "all";
  const unresolved = searchParams.get("unresolved") === "true";
  const archiveMonth = searchParams.get("archiveMonth")?.trim() ?? "";
  const outstanding = searchParams.get("outstanding") === "true";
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
        outstanding,
        unfiled,
        archiveKind,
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
      outstanding,
      unfiled,
      archiveKind,
    ],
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
  const showsListing = tab !== "People" && tab !== "Discover";
  const allowsBatchActions = tab === "Browse" || tab === "Archived";
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedCardIds, setSelectedCardIds] = useState<string[]>([]);
  const [collectionId, setCollectionId] = useState("");
  const [collections, setCollections] = useState<
    Array<{ id: string; name: string; version: number }>
  >([]);
  const [collectionBusy, setCollectionBusy] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState(
    "Selected Library items",
  );
  const [collectionMessage, setCollectionMessage] = useState<string | null>(
    null,
  );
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
    if (panel === "search") searchInput.current?.focus();
    if (panel === "subtype") subtypeInput.current?.focus();
  }, [panel]);

  useEffect(() => {
    if (searchInput.current) searchInput.current.value = query;
  }, [query, tab]);

  useEffect(() => {
    if (!selectionMode || collections.length) return;
    void fetch("/api/collections", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Collections could not be loaded.");
        const body = (await response.json()) as {
          collections?: typeof collections;
        };
        setCollections(Array.isArray(body.collections) ? body.collections : []);
      })
      .catch((cause) =>
        setCollectionMessage(
          cause instanceof Error
            ? cause.message
            : "Collections could not be loaded.",
        ),
      );
  }, [collections.length, selectionMode]);

  const visibleCards = page.items;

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
          subtypeCounts: result.subtypeCounts,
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

  const onTabChange = (next: LibraryTab) => {
    if (next === tab) return;
    restoring.current = true;
    window.scrollTo({ top: 0, behavior: "auto" });
    window.history.pushState(null, "", libraryTabHref(next));
  };

  const onSubtypeChange = (value: string) => {
    const params = new URLSearchParams(searchParams.toString());
    if (value) params.set("subtype", value);
    else params.delete("subtype");
    router.push(`/library?${params.toString()}`);
  };

  function applyListFilter(
    name: "q" | "sort" | "archiveMonth" | "kind",
    value: string,
  ) {
    const params = new URLSearchParams(searchParams.toString());
    if (value) params.set(name, value);
    else params.delete(name);
    const suffix = params.toString();
    router.push(suffix ? `/library?${suffix}` : "/library");
  }

  function applyTags(value: string) {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("tag");
    for (const next of value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean))
      params.append("tag", next);
    router.push(`/library?${params.toString()}`);
  }

  function applyBooleanFilter(
    name: "unresolved" | "outstanding" | "unfiled",
    value: boolean,
  ) {
    const params = new URLSearchParams(searchParams.toString());
    if (value) params.set(name, "true");
    else params.delete(name);
    router.push(`/library?${params.toString()}`);
  }

  function closePanel() {
    setToolbar({ tab, panel: null });
    if (panel === "search") searchTrigger.current?.focus();
    if (panel === "subtype") subtypeTrigger.current?.focus();
  }

  function togglePanel(next: LibraryPanel) {
    if (panel === next) closePanel();
    else {
      if (next === "search" && searchInput.current)
        searchInput.current.value = query;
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

  async function restoreSelected() {
    const selected = page.items.filter(
      (card) => selectedCardIds.includes(card.id) && card.version !== undefined,
    );
    if (!selected.length || restoreBusy) return;
    setRestoreBusy("bulk");
    setRestoreError("");
    const results = await Promise.all(
      selected.map(async (card) => {
        try {
          const response = await fetch(
            `/api/library/${encodeURIComponent(card.id)}`,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ version: card.version, status: "active" }),
            },
          );
          return { card, ok: response.ok };
        } catch {
          return { card, ok: false };
        }
      }),
    );
    const restoredCount = results.filter((result) => result.ok).length;
    setRestored(restoredCount ? selected[0] : null);
    setSelectedCardIds([]);
    setSelectionMode(false);
    setRestoreBusy(null);
    const failedTitles = results
      .filter((result) => !result.ok)
      .map((result) => result.card.title);
    if (failedTitles.length)
      setRestoreError(
        `${restoredCount} of ${selected.length} items restored. Failed: ${failedTitles.join(", ")}.`,
      );
    notifyLibraryCardsChanged();
    void loadFirstPage();
  }

  const retryFirstPage = () => void loadFirstPage();
  const retryLoadMore = () => void loadMore();

  async function addSelectionToCollection() {
    if (!collectionId || !selectedCardIds.length || collectionBusy) return;
    const target = collections.find(
      (collection) => collection.id === collectionId,
    );
    if (!target) return;
    setCollectionBusy(true);
    setCollectionMessage(null);
    try {
      let version = target.version;
      for (const itemId of selectedCardIds) {
        const item = page.items.find((card) => card.id === itemId);
        if (!item || item.version === undefined) continue;
        const response = await fetch(
          `/api/collections/${encodeURIComponent(collectionId)}/actions`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              requestId: crypto.randomUUID(),
              action: "add",
              collectionVersion: version,
              itemId,
              itemVersion: item.version,
            }),
          },
        );
        const body = (await response.json().catch(() => null)) as {
          collection?: { version?: number };
          error?: string;
        } | null;
        if (!response.ok || !body?.collection)
          throw new Error(
            body?.error ?? "The collection could not be updated.",
          );
        version = body.collection.version ?? version;
      }
      setCollectionMessage(
        `${selectedCardIds.length} item${selectedCardIds.length === 1 ? "" : "s"} added to ${target.name}.`,
      );
      setSelectedCardIds([]);
      setCollectionId("");
    } catch (cause) {
      setCollectionMessage(
        cause instanceof Error
          ? cause.message
          : "The collection could not be updated.",
      );
    } finally {
      setCollectionBusy(false);
    }
  }

  async function createCollectionFromSelection() {
    if (!selectedCardIds.length || collectionBusy || !newCollectionName.trim())
      return;
    setCollectionBusy(true);
    setCollectionMessage(null);
    try {
      const createdResponse = await fetch("/api/collections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: crypto.randomUUID(),
          name: newCollectionName.trim(),
        }),
      });
      const created = (await createdResponse.json()) as {
        collection?: { id: string; name: string; version: number };
        error?: string;
      };
      if (!createdResponse.ok || !created.collection)
        throw new Error(
          created.error ?? "The collection could not be created.",
        );
      let version = created.collection.version;
      for (const itemId of selectedCardIds) {
        const item = page.items.find((card) => card.id === itemId);
        if (!item || item.version === undefined) continue;
        const response = await fetch(
          `/api/collections/${encodeURIComponent(created.collection.id)}/actions`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              requestId: crypto.randomUUID(),
              action: "add",
              collectionVersion: version,
              itemId,
              itemVersion: item.version,
            }),
          },
        );
        const body = (await response.json().catch(() => null)) as {
          collection?: { version?: number };
          error?: string;
        } | null;
        if (!response.ok || !body?.collection)
          throw new Error(
            body?.error ?? "The collection could not be updated.",
          );
        version = body.collection.version ?? version;
      }
      setCollectionMessage(
        `${selectedCardIds.length} item${selectedCardIds.length === 1 ? "" : "s"} added to ${created.collection.name}.`,
      );
      setSelectedCardIds([]);
      setSelectionMode(false);
      setNewCollectionName("Selected Library items");
    } catch (cause) {
      setCollectionMessage(
        cause instanceof Error
          ? cause.message
          : "The collection could not be created.",
      );
    } finally {
      setCollectionBusy(false);
    }
  }

  return (
    <LibraryScreen
      cards={visibleCards}
      cardsTotal={page.total}
      onRestoreLibraryCard={restoreCard}
      restoreLibraryCardPending={restoreBusy !== null}
      savedTab={tab}
      onTabChange={onTabChange}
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
            {allowsBatchActions && (
              <LibraryAction
                label="Multi-select"
                aria-pressed={selectionMode}
                onClick={() => {
                  setSelectionMode((current) => !current);
                  setSelectedCardIds([]);
                }}
              >
                <ListChecks size={20} aria-hidden="true" />
              </LibraryAction>
            )}
            <LibraryAction
              ref={subtypeTrigger}
              label="Subtype"
              aria-expanded={panel === "subtype"}
              aria-controls="library-subtype-panel"
              onClick={() => togglePanel("subtype")}
            >
              <Tag size={20} aria-hidden="true" />
            </LibraryAction>
            {allowsBatchActions && (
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
                      {label} ({page.subtypeCounts?.[value] ?? 0})
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
          {tab === "Archived" && (restored || restoreError) && (
            <p className="form-note" role={restoreError ? "alert" : "status"}>
              {restoreError || (
                <>
                  Restored “{restored?.title}” to Library.{" "}
                  <Link href={`/library/${encodeURIComponent(restored!.id)}`}>
                    Open restored record
                  </Link>{" "}
                  <Link href={`/library?${searchParams.toString()}`}>
                    Back to archived search
                  </Link>
                </>
              )}
            </p>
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
                    router.push(`/library?${params.toString()}`);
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
            {tab === "Review" && (
              <label className="library-filter-check">
                <input
                  type="checkbox"
                  checked={outstanding}
                  onChange={(event) =>
                    applyBooleanFilter("outstanding", event.target.checked)
                  }
                />
                Outstanding decision only
              </label>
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
          {selectionMode && (tab === "Browse" || tab === "Archived") && (
            <div
              className="library-selection-tools"
              role="group"
              aria-label={
                tab === "Archived"
                  ? "Restore selected Library items"
                  : "Add selected Library items to a collection"
              }
            >
              {tab === "Archived" ? (
                <button
                  type="button"
                  className="secondary-button"
                  disabled={!selectedCardIds.length || Boolean(restoreBusy)}
                  onClick={() => void restoreSelected()}
                >
                  {restoreBusy === "bulk"
                    ? "Restoring…"
                    : `Restore selected (${selectedCardIds.length})`}
                </button>
              ) : (
                <>
                  <label htmlFor="library-selection-collection">
                    Collection
                  </label>
                  <select
                    id="library-selection-collection"
                    value={collectionId}
                    onChange={(event) => setCollectionId(event.target.value)}
                    disabled={collectionBusy}
                  >
                    <option value="">Choose a collection</option>
                    {collections.map((collection) => (
                      <option value={collection.id} key={collection.id}>
                        {collection.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={
                      !collectionId || !selectedCardIds.length || collectionBusy
                    }
                    onClick={() => void addSelectionToCollection()}
                  >
                    {collectionBusy
                      ? "Adding…"
                      : `Add selected (${selectedCardIds.length})`}
                  </button>
                  <label htmlFor="library-selection-new-collection">
                    Proposed name
                  </label>
                  <input
                    id="library-selection-new-collection"
                    value={newCollectionName}
                    maxLength={200}
                    onChange={(event) =>
                      setNewCollectionName(event.target.value)
                    }
                    disabled={collectionBusy}
                  />
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={
                      !selectedCardIds.length ||
                      !newCollectionName.trim() ||
                      collectionBusy
                    }
                    onClick={() => void createCollectionFromSelection()}
                  >
                    {collectionBusy ? "Creating…" : "Create from selection"}
                  </button>
                </>
              )}
              {collectionMessage && (
                <span role="status">{collectionMessage}</span>
              )}
            </div>
          )}
          {(query ||
            tag ||
            tags.length ||
            subtype ||
            unfiled ||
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
      selectedCardIds={selectedCardIds}
      onToggleCard={
        selectionMode && (tab === "Browse" || tab === "Archived")
          ? (id) =>
              setSelectedCardIds((current) =>
                current.includes(id)
                  ? current.filter((value) => value !== id)
                  : [...current, id],
              )
          : undefined
      }
      realOnly
      onCapture={openCapture}
    />
  );
}
