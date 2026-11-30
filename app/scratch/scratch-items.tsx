"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { notifyLibraryCardsChanged } from "../../lib/library-cards";
import styles from "./scratch.module.css";

type ScratchItem = {
  id: string;
  title: string;
  context: string | null;
  version: number;
};

const actions = {
  task: "Task",
  note: "Note",
  review: "Review",
  delete: "Archive",
} as const;
type Action = keyof typeof actions;
type Receipt = {
  action: Action;
  id: string;
  sourceId: string;
  archivedVersion?: number;
  conversionVersion?: number;
};

function destination({ action, id }: Receipt) {
  const key = encodeURIComponent(id);
  if (action === "task") return `/tasks/${key}`;
  if (action === "review") return `/movement/review?item=${key}`;
  return `/library/${key}`;
}

export function ScratchItems({
  items,
  total,
  hasMore,
  nextCursor,
}: {
  items: ScratchItem[];
  total: number;
  hasMore: boolean;
  nextCursor: string | null;
}) {
  const busy = useRef(new Set<string>());
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [removed, setRemoved] = useState<Record<string, number>>({});
  const [versions, setVersions] = useState<Record<string, number>>({});
  const [latest, setLatest] = useState<Receipt | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"newest" | "oldest">("newest");
  const [loaded, setLoaded] = useState(items);
  const [pageTotal, setPageTotal] = useState(total);
  const [pageHasMore, setPageHasMore] = useState(hasMore);
  const [cursor, setCursor] = useState<string | null>(nextCursor);
  const [loadingPage, setLoadingPage] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [bulkSummary, setBulkSummary] = useState<string[]>([]);
  const link = useRef<HTMLAnchorElement>(null);
  const removedFocus = useRef<HTMLElement | null>(null);

  const currentItems = loaded.map((item) => ({
    ...item,
    version: versions[item.id] ?? item.version,
  }));
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visible = currentItems.filter((item) => {
    if (removed[item.id] === item.version) return false;
    if (!normalizedQuery) return true;
    return `${item.title}\n${item.context ?? ""}`
      .toLocaleLowerCase()
      .includes(normalizedQuery);
  });

  useEffect(() => {
    const term = query.trim();
    if (!term && sort === "newest") {
      setLoaded(items);
      setPageTotal(total);
      setPageHasMore(hasMore);
      setCursor(nextCursor);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setLoadingPage(true);
      const params = new URLSearchParams({ limit: "25", q: term });
      params.set("sort", sort);
      void fetch(`/api/library/scratch?${params}`, {
        signal: controller.signal,
      })
        .then(async (response) => {
          if (!response.ok) throw new Error("Scratch could not be searched.");
          return (await response.json()) as {
            items: ScratchItem[];
            total: number;
            hasMore: boolean;
            nextCursor: string | null;
          };
        })
        .then((result) => {
          setLoaded(result.items);
          setPageTotal(result.total);
          setPageHasMore(result.hasMore);
          setCursor(result.nextCursor);
        })
        .catch((error) => {
          if (error?.name !== "AbortError")
            setErrors((current) => ({
              ...current,
              _page: "Could not load Scratch items.",
            }));
        })
        .finally(() => setLoadingPage(false));
    }, 150);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, sort, items, total, hasMore, nextCursor]);

  async function loadMore() {
    if (loadingPage || !pageHasMore) return;
    setLoadingPage(true);
    try {
      const params = new URLSearchParams({
        limit: "25",
        q: normalizedQuery,
        sort,
      });
      if (cursor) params.set("after", cursor);
      const response = await fetch(`/api/library/scratch?${params}`);
      if (!response.ok) throw new Error("Could not load more Scratch items.");
      const result = (await response.json()) as {
        items: ScratchItem[];
        total: number;
        hasMore: boolean;
        nextCursor: string | null;
      };
      setLoaded((current) => [...current, ...result.items]);
      setPageTotal(result.total);
      setPageHasMore(result.hasMore);
      setCursor(result.nextCursor);
    } catch (failure) {
      setErrors((current) => ({
        ...current,
        _page:
          failure instanceof Error
            ? failure.message
            : "Could not load more Scratch items.",
      }));
    } finally {
      setLoadingPage(false);
    }
  }

  useLayoutEffect(() => {
    if (removedFocus.current && document.activeElement === document.body)
      link.current?.focus();
    removedFocus.current = null;
  }, [removed]);

  async function update(
    item: ScratchItem,
    action: Action,
    control?: HTMLButtonElement,
  ) {
    if (busy.current.has(item.id)) return false;
    busy.current.add(item.id);
    setPending((current) => ({ ...current, [item.id]: true }));
    setErrors((current) => ({ ...current, [item.id]: "" }));
    try {
      const deleting = action === "delete";
      const response = await fetch(
        `/api/library/${item.id}${deleting ? "" : "/scratch"}`,
        {
          method: deleting ? "DELETE" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            deleting
              ? { version: item.version }
              : { target: action, version: item.version },
          ),
        },
      );
      const result = await response.json().catch(() => null);
      const id = deleting
        ? result?.item?.id
        : result?.target === action && result.id;
      if (!response.ok || typeof id !== "string")
        throw new Error(result?.error || "Could not update this Scratch item.");

      if (control?.closest("li")?.contains(document.activeElement))
        removedFocus.current = control;
      const archivedVersion = deleting ? result?.item?.version : undefined;
      const conversionVersion = deleting ? undefined : result?.sourceVersion;
      if (typeof archivedVersion === "number")
        setVersions((current) => ({ ...current, [item.id]: archivedVersion }));
      setRemoved((current) => ({
        ...current,
        [item.id]: archivedVersion ?? item.version,
      }));
      setPageTotal((current) => Math.max(0, current - 1));
      setLatest({
        action,
        id,
        sourceId: item.id,
        archivedVersion,
        conversionVersion,
      });
      notifyLibraryCardsChanged();
      return true;
    } catch (failure) {
      setErrors((current) => ({
        ...current,
        [item.id]:
          failure instanceof Error
            ? failure.message
            : "Could not update this Scratch item. Try again.",
      }));
      return false;
    } finally {
      busy.current.delete(item.id);
      setPending((current) => {
        const next = { ...current };
        delete next[item.id];
        return next;
      });
    }
  }

  async function convertSelected(action: Exclude<Action, "delete">) {
    const batch = currentItems.filter((item) => selected.has(item.id));
    if (!batch.length) return;
    const results: string[] = [];
    for (const item of batch) {
      const ok = await update(item, action);
      results.push(`${item.title}: ${ok ? "converted" : "failed"}`);
    }
    setSelected(new Set());
    setBulkSummary(results);
  }

  async function undoDelete() {
    if (!latest) return;
    try {
      const isArchive = latest.action === "delete";
      if (isArchive && latest.archivedVersion === undefined) return;
      if (!isArchive && latest.conversionVersion === undefined) return;
      const response = await fetch(
        isArchive
          ? `/api/library/${latest.sourceId}`
          : `/api/library/${latest.sourceId}/scratch/undo`,
        {
          method: isArchive ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            version: isArchive
              ? latest.archivedVersion
              : latest.conversionVersion,
            ...(isArchive ? { status: "active" } : {}),
          }),
        },
      );
      const result = await response.json().catch(() => null);
      const restored = result?.item;
      if (!response.ok || typeof restored?.id !== "string")
        throw new Error(
          result?.error || "Could not restore this Scratch item.",
        );
      setVersions((current) => ({
        ...current,
        [latest.sourceId]: restored.version,
      }));
      setRemoved((current) => {
        const next = { ...current };
        delete next[latest.sourceId];
        return next;
      });
      setPageTotal((current) => current + 1);
      setLatest(null);
      notifyLibraryCardsChanged();
    } catch (failure) {
      setErrors((current) => ({
        ...current,
        [latest.id]:
          failure instanceof Error
            ? failure.message
            : "Could not restore this Scratch item. Try again.",
      }));
    }
  }

  return (
    <section className={styles.scratch} aria-label="Scratch items">
      <label className={styles.search}>
        <span>Search Scratch</span>
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          placeholder="Search titles and context"
        />
      </label>
      <label className={styles.sort}>
        <span>Order</span>
        <select
          value={sort}
          onChange={(event) =>
            setSort(event.currentTarget.value as "newest" | "oldest")
          }
        >
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
        </select>
      </label>
      <p className={styles.count} aria-live="polite">
        {pageTotal} {pageTotal === 1 ? "item" : "items"}
        {normalizedQuery ? ` matching “${query.trim()}”` : ""}
      </p>
      {selected.size > 0 && (
        <div
          className={styles.bulk}
          role="toolbar"
          aria-label="Bulk Scratch actions"
        >
          <strong>{selected.size} selected</strong>
          <button
            type="button"
            className="secondary-button"
            onClick={() => void convertSelected("task")}
          >
            Task
          </button>
          <button
            type="button"
            className="secondary-button"
            onClick={() => void convertSelected("note")}
          >
            Note
          </button>
          <button
            type="button"
            className="secondary-button"
            onClick={() => void convertSelected("review")}
          >
            Review
          </button>
          <button
            type="button"
            className="link-button"
            onClick={() => setSelected(new Set())}
          >
            Clear selection
          </button>
        </div>
      )}
      {bulkSummary.length > 0 && (
        <ul
          className={styles.bulkSummary}
          role="status"
          aria-label="Bulk conversion results"
        >
          {bulkSummary.map((result) => (
            <li key={result}>{result}</li>
          ))}
        </ul>
      )}
      <div role="status" className={latest ? styles.receipt : undefined}>
        {latest && (
          <>
            <span>
              Moved to{" "}
              {latest.action === "delete" ? "Archived" : actions[latest.action]}
              .
            </span>{" "}
            <Link ref={link} href={destination(latest)}>
              Open{" "}
              {latest.action === "delete" ? "archived item" : latest.action}
            </Link>
            {latest.action !== "delete" ||
            latest.archivedVersion !== undefined ? (
              <button
                type="button"
                className="toast-undo"
                onClick={() => void undoDelete()}
              >
                Undo
              </button>
            ) : null}
          </>
        )}
      </div>
      {errors._page && <p role="alert">{errors._page}</p>}
      {visible.length ? (
        <ul className={styles.list} role="list">
          {visible.map((item) => (
            <li key={item.id} id={`scratch-${item.id}`} className={styles.item}>
              <label className={styles.selectItem}>
                <input
                  type="checkbox"
                  checked={selected.has(item.id)}
                  onChange={(event) => {
                    const checked = event.currentTarget.checked;
                    setSelected((current) => {
                      const next = new Set(current);
                      if (checked) next.add(item.id);
                      else next.delete(item.id);
                      return next;
                    });
                  }}
                />
                <span className="sr-only">Select {item.title}</span>
              </label>
              <Link
                id={`scratch-title-${item.id}`}
                href={`/library/${item.id}`}
              >
                {item.title}
              </Link>
              {item.context && <p>{item.context}</p>}
              <div
                className={styles.actions}
                role="group"
                aria-labelledby={`scratch-title-${item.id}`}
                aria-busy={Boolean(pending[item.id])}
              >
                {(Object.keys(actions) as Action[]).map((action) => (
                  <button
                    key={action}
                    type="button"
                    className="secondary-button"
                    aria-disabled={Boolean(pending[item.id])}
                    onClick={(event) =>
                      void update(item, action, event.currentTarget)
                    }
                  >
                    {actions[action]}
                  </button>
                ))}
              </div>
              {errors[item.id] && <p role="alert">{errors[item.id]}</p>}
            </li>
          ))}
        </ul>
      ) : normalizedQuery ? (
        <p>
          No Scratch items match “{query.trim()}”.{" "}
          <button
            type="button"
            className="link-button"
            onClick={() => setQuery("")}
          >
            Clear search
          </button>
        </p>
      ) : (
        <p>No items yet. Use Capture to add one.</p>
      )}
      {pageHasMore && (
        <button
          type="button"
          className="secondary-button"
          onClick={() => void loadMore()}
          disabled={loadingPage}
        >
          {loadingPage
            ? "Loading…"
            : `Load more (${Math.max(pageTotal - loaded.length, 0)} remaining)`}
        </button>
      )}
    </section>
  );
}
