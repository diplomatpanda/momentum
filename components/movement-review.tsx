"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createBrowserRequestId } from "../lib/browser-request-id";
import { SuccessToast, useSuccessToast } from "./success-toast";

export type MovementReviewKind =
  "note" | "task" | "project" | "link" | "memory";
export type MovementReviewState = "pending" | "kept" | "deferred" | "deleted";

export type MovementReviewItem = {
  id: string;
  contentItemId?: string;
  canonicalSourceItemId?: string | null;
  unresolvedReference?: boolean;
  title: string;
  body: string;
  kind: MovementReviewKind;
  state: MovementReviewState;
  sourcePath?: string | null;
  sourceFamily?: string | null;
  originalUrl?: string | null;
  embedUrl?: string | null;
  embedAllowed?: boolean;
  createdAt?: string | null;
  archivedAt?: string | null;
  deleteAfter?: string | null;
  sourceChecksum?: string;
  sourceVersion?: number;
  version?: number;
  itemVersion?: number;
};

type ReviewAction = "note" | "task" | "project";

export type ReviewLane = Exclude<MovementReviewState, "kept">;
const laneLabels: Record<ReviewLane, string> = {
  pending: "Pending",
  deferred: "Deferred",
  deleted: "Archived",
};

type ReaderPayload = {
  reader: {
    mode: "iframe" | "fallback" | "native-text";
    url: string | null;
    openUrl: string | null;
    fallbackUrl: string;
  };
  text?: string;
  preview: {
    excerpt: string | null;
    status: string;
    title: string | null;
    fetchedAt: string | null;
    contentSha256?: string | null;
  } | null;
};

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });
  const body = (await response.json().catch(() => ({}))) as T & {
    error?: string;
  };
  if (!response.ok) throw new Error(body.error ?? "Review request failed");
  return body;
}

function formatDate(value?: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.valueOf())
    ? value
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(date);
}

export function MovementReviewWorkspace({
  initialItemId,
  initialLane = "pending",
  initialPosition,
  pendingOnly = false,
  embedded = false,
}: {
  initialItemId?: string;
  initialLane?: ReviewLane;
  initialPosition?: number;
  pendingOnly?: boolean;
  /** Render the pending queue inside the Library page rather than standalone. */
  embedded?: boolean;
}) {
  const [items, setItems] = useState<MovementReviewItem[]>([]);
  const [index, setIndex] = useState(0);
  const [lane, setLane] = useState<ReviewLane>(initialLane);
  const [laneCounts, setLaneCounts] = useState<
    Partial<Record<ReviewLane, number>>
  >({});
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const [conversionTarget, setConversionTarget] = useState<{
    href: string;
    returnHref: string;
    label: string;
  } | null>(null);
  const [notice, setNotice] = useSuccessToast();
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{
    action: ReviewAction | "defer";
    title: string;
    description: string;
    target: MovementReviewItem;
    fields: { label: string; value: string }[];
    token?: string;
    bulkIds?: string[];
  } | null>(null);
  const [bulkSelectedIds, setBulkSelectedIds] = useState<Set<string>>(
    new Set(),
  );
  const [archivedItem, setArchivedItem] = useState<MovementReviewItem | null>(
    null,
  );
  const [nextItemId, setNextItemId] = useState<string | null>(null);
  const [actionRequestIds, setActionRequestIds] = useState<
    Record<string, string>
  >({});
  const [reader, setReader] = useState<ReaderPayload | null>(null);
  const [readerLoading, setReaderLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const actionInFlight = useRef(false);
  const reviewItemHeadingRef = useRef<HTMLHeadingElement>(null);
  const initialSelectionRef = useRef(initialItemId);
  const listRequestRef = useRef(0);
  const currentItemRef = useRef<string | undefined>(undefined);
  const headingFocusId = useRef<string | null>(null);

  const loadItems = useCallback(async () => {
    const requestNumber = ++listRequestRef.current;
    const requestedId = initialSelectionRef.current;
    setLoading(true);
    setError(null);
    setUnavailable(false);
    try {
      const query = new URLSearchParams({
        state: pendingOnly ? "pending" : requestedId ? "" : lane,
      });
      if (!query.get("state")) query.delete("state");
      if (pendingOnly) query.set("scope", "library");
      if (requestedId) query.set("item", requestedId);
      const body = await api<
        | {
            items?: MovementReviewItem[];
            item?: MovementReviewItem | null;
            counts?: Partial<Record<ReviewLane, number>>;
          }
        | MovementReviewItem[]
      >(`/api/movement/review?${query.toString()}`);
      if (requestNumber !== listRequestRef.current) return;
      const loadedFromServer = Array.isArray(body)
        ? body
        : [...(body.items ?? []), ...(body.item ? [body.item] : [])].filter(
            (entry, entryIndex, all) =>
              all.findIndex((candidate) => candidate.id === entry.id) ===
              entryIndex,
          );
      // Library Review is a pending-only entry point. The API preserves a
      // selected item for historical deep links, so scope the result here as
      // well to prevent a stale session selection from bypassing the queue.
      const loaded = pendingOnly
        ? loadedFromServer.filter((entry) => entry.state === "pending")
        : loadedFromServer;
      if (!Array.isArray(body) && body.counts) {
        setLaneCounts((current) => ({ ...current, ...body.counts }));
      }
      if (Array.isArray(body)) {
        setLaneCounts((current) => ({ ...current, [lane]: loaded.length }));
      }
      const requested = requestedId
        ? (loaded.find((entry) => entry.id === requestedId) ??
          loaded.find((entry) => entry.contentItemId === requestedId))
        : undefined;
      // Keep the server's collection order. A deep link chooses the selected
      // row in that order instead of moving it to the front, which keeps
      // position and neighboring cards stable across reloads and Back.
      const next = loaded;
      const selectedIndex = requested
        ? next.findIndex((entry) => entry.id === requested.id)
        : initialPosition && initialPosition <= next.length
          ? initialPosition - 1
          : 0;
      const requestedLane =
        requested?.state === "kept" ? "pending" : requested?.state;
      if (requestedId && requested && requestedLane !== lane) {
        // Keep the identity for the follow-up lane load. The first response
        // is intentionally allowed to establish the correct lane, while the
        // second response selects that same card from the stable ordering.
        setLane(requestedLane ?? "pending");
      } else {
        initialSelectionRef.current = undefined;
      }
      setItems(next);
      setIndex(selectedIndex >= 0 ? selectedIndex : 0);
    } catch (cause) {
      if (requestNumber !== listRequestRef.current) return;
      if (requestedId) {
        initialSelectionRef.current = undefined;
        if (pendingOnly || lane === "pending") {
          window.setTimeout(() => void loadItems(), 0);
        } else {
          setLane("pending");
        }
        return;
      }
      setItems([]);
      setUnavailable(true);
      setError(
        cause instanceof Error ? cause.message : "Review list unavailable",
      );
      setIndex(0);
    } finally {
      if (requestNumber === listRequestRef.current) setLoading(false);
    }
  }, [initialPosition, lane, pendingOnly]);

  useEffect(() => {
    if (!listRequestRef.current && !initialSelectionRef.current) {
      try {
        initialSelectionRef.current =
          sessionStorage.getItem("momentum:movement-review-current") ??
          undefined;
      } catch {
        // The queue is usable when browser storage is disabled.
      }
    }
    const timer = window.setTimeout(() => void loadItems(), 0);
    return () => window.clearTimeout(timer);
  }, [loadItems]);

  const item = items[index] ?? null;
  const pendingCount = items.length;
  const currentId = item?.id;
  const currentOriginalUrl = item?.originalUrl;

  useEffect(() => {
    if (!currentId) return;
    try {
      window.sessionStorage.setItem(
        "momentum:movement-review-current",
        currentId,
      );
    } catch {
      // Review remains addressable through the URL when storage is unavailable.
    }
    const url = new URL(window.location.href);
    if (url.searchParams.get("item") === currentId) return;
    // Keep direct links addressable when moving through the queue. Replacing
    // the current entry lets Back from a conversion target return to the
    // exact card that produced it without adding a history entry per click.
    url.searchParams.set("item", currentId);
    window.history.replaceState(window.history.state, "", url);
  }, [currentId]);

  useLayoutEffect(() => {
    currentItemRef.current = currentId;
    if (!currentId || headingFocusId.current !== currentId) return;
    const heading = reviewItemHeadingRef.current;
    if (!heading) return;
    headingFocusId.current = null;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({
      block: "center",
      behavior: "instant",
    });
  }, [currentId]);

  useEffect(() => {
    if (!currentId) return;
    let active = true;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setPreview(null);
      setReader(null);
      setReaderLoading(Boolean(currentOriginalUrl));
      const path = `/api/movement/review/${encodeURIComponent(currentId)}/reader`;
      void (async () => {
        let cached: ReaderPayload | undefined;
        try {
          cached = await api<ReaderPayload>(path, {
            signal: controller.signal,
          });
          if (!active || currentItemRef.current !== currentId) return;
          setReader(cached);
          if (cached.reader.mode === "native-text") return;
          if (
            !cached.reader.openUrl ||
            !cached.reader.openUrl.startsWith("https://") ||
            (cached.preview?.status === "ready" && cached.preview.excerpt)
          )
            return;
          const refreshed = await api<ReaderPayload>(path, {
            method: "POST",
            signal: controller.signal,
            body: JSON.stringify({
              action: "refresh",
              requestId: createBrowserRequestId(),
            }),
          });
          if (active && currentItemRef.current === currentId)
            setReader(refreshed);
        } catch {
          if (active && currentItemRef.current === currentId)
            setReader(cached ?? null);
        } finally {
          if (active && currentItemRef.current === currentId)
            setReaderLoading(false);
        }
      })();
    }, 0);
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [currentId, currentOriginalUrl]);

  const goTo = (next: number) => {
    const nextItem = items[next];
    if (!nextItem || next === index) return;
    setPreview(null);
    headingFocusId.current = nextItem.id;
    setIndex(next);
  };

  // Optional shortcuts keep the queue fast without hijacking text fields.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target?.closest(
          "input, textarea, select, button, [contenteditable='true']",
        )
      )
        return;
      if (event.key === "ArrowRight" || event.key.toLowerCase() === "n") {
        event.preventDefault();
        goTo(Math.min(items.length - 1, index + 1));
      } else if (event.key === "ArrowLeft" || event.key.toLowerCase() === "p") {
        event.preventDefault();
        goTo(Math.max(0, index - 1));
      } else if (event.key.toLowerCase() === "d" && item && !applying) {
        event.preventDefault();
        void apply("defer");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // apply/goTo are intentionally the current queue actions; including their
    // render identities would reinstall the listener on every state update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applying, index, item, items.length]);

  function requestIdFor(itemId: string, version: number, action: string) {
    const key = `${itemId}:${version}:${action}`;
    const existing = actionRequestIds[key];
    if (existing) return existing;
    const requestId = createBrowserRequestId();
    setActionRequestIds((current) => ({ ...current, [key]: requestId }));
    return requestId;
  }

  function prepare(action: ReviewAction) {
    if (!item || actionInFlight.current) return;
    setNotice(null);
    setError(null);
    setPreview({
      action,
      title: `Make ${action}: ${item.title}`,
      description: `Confirm to create a ${action} from this review item. The original source remains preserved.`,
      target: item,
      fields: [
        { label: "Title", value: item.title },
        { label: "Body", value: item.body },
        {
          label: "Original source",
          value: item.sourcePath ?? "Review capture",
        },
      ],
    });
  }

  function prepareBulkDefer() {
    if (!item || actionInFlight.current) return;
    const ids = [...bulkSelectedIds];
    if (!ids.includes(item.id)) ids.push(item.id);
    setPreview({
      action: "defer",
      title: `Defer ${ids.length} review item${ids.length === 1 ? "" : "s"}`,
      description:
        "Review the selected records once. Each item is sent with its current version; a stale item stops the batch without hiding the remaining queue.",
      target: item,
      fields: [
        { label: "Lane", value: laneLabels[lane] },
        { label: "Selected records", value: String(ids.length) },
      ],
      bulkIds: ids,
    });
  }

  async function applyBulkDefer(ids: string[]) {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setApplying(true);
    setError(null);
    try {
      for (const id of ids) {
        const selected = items.find((entry) => entry.id === id);
        if (!selected) continue;
        await api(`/api/movement/review/${encodeURIComponent(id)}/actions`, {
          method: "POST",
          body: JSON.stringify({
            requestId: requestIdFor(id, selected.version ?? 1, "defer"),
            itemVersion: selected.version ?? 1,
            contentVersion: selected.itemVersion,
            action: "defer",
          }),
        });
      }
      setNotice(
        `Deferred ${ids.length} selected item${ids.length === 1 ? "" : "s"}.`,
      );
      setBulkSelectedIds(new Set());
      setPreview(null);
      await loadItems();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Bulk defer stopped on a stale item.",
      );
    } finally {
      actionInFlight.current = false;
      setApplying(false);
    }
  }

  async function apply(
    action: "archive" | "restore" | "delete" | "keep" | "defer" | ReviewAction,
    activeItem = item,
  ) {
    if (!activeItem || actionInFlight.current) return;
    actionInFlight.current = true;
    setApplying(true);
    setConversionTarget(null);
    setNotice(null);
    setError(null);
    try {
      if (action === "restore") {
        const current = await api<{ item?: MovementReviewItem }>(
          `/api/movement/review/${encodeURIComponent(activeItem.id)}`,
        );
        await api(
          "/api/movement/review/" +
            encodeURIComponent(activeItem.id) +
            "/restore",
          {
            method: "POST",
            body: JSON.stringify({
              requestId: requestIdFor(
                activeItem.id,
                current.item?.version ?? activeItem.version ?? 1,
                "restore",
              ),
              itemVersion: current.item?.version ?? activeItem.version ?? 1,
            }),
          },
        );
        setNotice("Restored.");
        setArchivedItem((previous) =>
          previous?.id === activeItem.id ? null : previous,
        );
        await loadItems();
        return;
      }
      const isConversion =
        action === "note" || action === "task" || action === "project";
      const result = await api<{ target?: { kind: string; id: string } }>(
        "/api/movement/review/" +
          encodeURIComponent(activeItem.id) +
          "/actions",
        {
          method: "POST",
          body: JSON.stringify({
            requestId: requestIdFor(
              activeItem.id,
              activeItem.version ?? 1,
              action,
            ),
            itemVersion: activeItem.version ?? 1,
            contentVersion: activeItem.itemVersion,
            action: isConversion
              ? "convert"
              : action === "archive"
                ? "delete"
                : action,
            ...(isConversion
              ? {
                  targetKind: action,
                  title: activeItem.title,
                  body: activeItem.body,
                }
              : {}),
          }),
        },
      );
      if (result.target) {
        const { id, kind } = result.target;
        const position =
          items.findIndex((entry) => entry.id === activeItem.id) + 1;
        const returnQuery = new URLSearchParams({
          lane: pendingOnly ? "pending" : lane,
          item: activeItem.id,
          position: String(Math.max(1, position)),
          ...(pendingOnly ? { from: "library" } : {}),
        });
        const base =
          kind === "note"
            ? "/library/"
            : kind === "project"
              ? "/quests/projects/"
              : "/tasks/";
        setConversionTarget({
          href:
            base +
            encodeURIComponent(id) +
            `?fromReview=1&${returnQuery.toString()}`,
          returnHref: embedded
            ? `/library?view=review&${returnQuery.toString()}`
            : `/movement/review?${returnQuery.toString()}`,
          label: kind === "quest" ? "Open task" : "Open " + kind,
        });
      }
      setNotice(
        action === "archive"
          ? "Archived."
          : action === "defer"
            ? "Deferred."
            : `Saved as ${action}.`,
      );
      if (action === "archive") setArchivedItem(activeItem);
      setItems((current) =>
        current.filter((entry) => entry.id !== activeItem.id),
      );
      const removedIndex = items.findIndex(
        (entry) => entry.id === activeItem.id,
      );
      setNextItemId(
        items[removedIndex + 1]?.id ?? items[removedIndex - 1]?.id ?? null,
      );
      const nextLength = Math.max(0, items.length - 1);
      setIndex((current) => {
        if (!nextLength) return 0;
        if (removedIndex >= 0 && current > removedIndex) return current - 1;
        return Math.min(current, nextLength - 1);
      });
      setPreview(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Review action failed");
    } finally {
      actionInFlight.current = false;
      setApplying(false);
    }
  }

  async function undoArchive() {
    if (archivedItem) await apply("restore", archivedItem);
  }

  const positionLabel = useMemo(
    () => (item ? `${index + 1} of ${pendingCount}` : "0 of 0"),
    [index, item, pendingCount],
  );

  const showConversions = lane === "pending" || lane === "deferred";

  return (
    <div
      className={`movement-review${embedded ? " movement-review-embedded" : ""}`}
      data-testid="movement-review"
      data-embedded={embedded ? "true" : undefined}
    >
      {!pendingOnly && (
        <nav className="movement-review-lanes" aria-label="Review list status">
          {(Object.keys(laneLabels) as ReviewLane[]).map((value) => (
            <button
              key={value}
              type="button"
              className={value === lane ? "is-active" : undefined}
              aria-current={value === lane ? "page" : undefined}
              aria-describedby={
                laneCounts[value] === undefined
                  ? undefined
                  : `review-lane-count-${value}`
              }
              disabled={applying}
              onClick={() => {
                setLane(value);
                setIndex(0);
                setNotice(null);
                setPreview(null);
              }}
            >
              {laneLabels[value]}
              {laneCounts[value] !== undefined && (
                <span id={`review-lane-count-${value}`} aria-hidden="true">
                  {" "}
                  ({laneCounts[value]})
                </span>
              )}
            </button>
          ))}
        </nav>
      )}
      {!embedded && (
        <p className="movement-review-guide-link">
          <Link href="/movement">Review guide</Link>
        </p>
      )}
      <p className="tiny-note" aria-label="Optional keyboard shortcuts">
        Shortcuts: N / → next · P / ← previous · D defer
      </p>
      {loading && (
        <p className="empty-note" role="status">
          Loading review list…
        </p>
      )}
      {unavailable && !loading && (
        <section
          className="movement-review-empty panel"
          aria-labelledby="review-unavailable-title"
        >
          <h2 id="review-unavailable-title">Review list unavailable</h2>
          <p>
            The workspace could not load this lane. No records were changed.
          </p>
          <button
            type="button"
            className="secondary-button"
            onClick={() => void loadItems()}
          >
            Retry
          </button>
        </section>
      )}
      {!loading && !unavailable && !item && (
        <section
          className="movement-review-empty panel"
          aria-labelledby="review-empty-title"
        >
          <h2 id="review-empty-title">{laneLabels[lane]} is clear</h2>
          <p>
            {pendingOnly
              ? "No decisions are waiting."
              : "No records are in this lane."}
          </p>
          <button
            type="button"
            className="secondary-button"
            onClick={() => void loadItems()}
          >
            Refresh lane
          </button>
        </section>
      )}

      <SuccessToast message={error ? null : notice} />
      {error && (
        <p className="movement-review-error" role="alert">
          {error}
        </p>
      )}
      {nextItemId && !error && (
        <p className="movement-review-next" role="status">
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              const nextIndex = items.findIndex(
                (entry) => entry.id === nextItemId,
              );
              if (nextIndex >= 0) goTo(nextIndex);
              setNextItemId(null);
            }}
          >
            Next item
          </button>{" "}
          The next item uses the same review lane and Library filters.
        </p>
      )}
      {!error && conversionTarget && (
        <p className="movement-review-conversion-link">
          <Link href={conversionTarget.href}>{conversionTarget.label}</Link>
          {" · "}
          <Link href={conversionTarget.returnHref}>Return to review</Link>
        </p>
      )}
      {!item && !loading && archivedItem && (
        <div className="workspace-actions">
          <button
            type="button"
            className="secondary-button"
            disabled={applying}
            onClick={() => void undoArchive()}
          >
            Undo archive
          </button>
        </div>
      )}

      {item && !loading && (
        <>
          <article
            className="movement-review-card panel"
            aria-labelledby="review-item-title"
          >
            <div className="movement-review-card-heading">
              <div>
                <span className="status-pill">
                  {item.state === "kept" ? "Kept" : laneLabels[item.state]}
                </span>
                <h2
                  ref={reviewItemHeadingRef}
                  id="review-item-title"
                  tabIndex={-1}
                  aria-describedby="review-item-position"
                >
                  {item.title}
                </h2>
              </div>
            </div>
            <div className="movement-review-source">
              {item.canonicalSourceItemId ? (
                <Link
                  href={
                    "/library/" +
                    encodeURIComponent(item.canonicalSourceItemId) +
                    `?fromReview=1&lane=${encodeURIComponent(lane)}&item=${encodeURIComponent(item.id)}&position=${index + 1}`
                  }
                >
                  Open Library source
                </Link>
              ) : (
                <span>Review capture</span>
              )}
              {reader?.reader.openUrl && (
                <a
                  href={reader.reader.openUrl}
                  rel="noreferrer"
                  target="_blank"
                >
                  Open saved link
                </a>
              )}
              {item.unresolvedReference && <span>Unresolved reference</span>}
              {item.createdAt && (
                <time dateTime={item.createdAt}>
                  Added {formatDate(item.createdAt)}
                </time>
              )}
              {lane === "deleted" && (
                <span className="movement-review-retention">
                  {item.deleteAfter
                    ? `Permanent cleanup after ${formatDate(item.deleteAfter)}`
                    : "Retained for 30 days before permanent cleanup"}
                </span>
              )}
            </div>

            <p className="movement-review-body" aria-live="polite">
              {readerLoading && !reader?.text
                ? "Loading native review text…"
                : reader?.preview?.status === "ready" && reader.preview.excerpt
                  ? reader.preview.excerpt
                  : item.body}
            </p>
            {showConversions && (
              <label className="movement-review-bulk-select">
                <input
                  type="checkbox"
                  checked={bulkSelectedIds.has(item.id)}
                  onChange={() =>
                    setBulkSelectedIds((current) => {
                      const next = new Set(current);
                      if (next.has(item.id)) next.delete(item.id);
                      else next.add(item.id);
                      return next;
                    })
                  }
                />
                Select for bulk defer
              </label>
            )}
          </article>

          {preview && (
            <section
              className="movement-review-preview panel"
              aria-labelledby="review-preview-title"
            >
              <div>
                <p className="eyebrow">Confirm change</p>
                <h2 id="review-preview-title">{preview.title}</h2>
                <p>{preview.description}</p>
              </div>
              <dl className="movement-review-preview-fields">
                {preview.fields.map((field) => (
                  <div key={field.label}>
                    <dt>{field.label}</dt>
                    <dd>{field.value}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}

          <div className="movement-review-sticky-rails">
            <div
              role="group"
              className="movement-review-action-rail"
              aria-label="Review actions"
            >
              {preview ? (
                <>
                  <button
                    type="button"
                    className="primary-button"
                    disabled={applying}
                    onClick={() =>
                      preview.bulkIds
                        ? void applyBulkDefer(preview.bulkIds)
                        : void apply(preview.action, preview.target)
                    }
                  >
                    Confirm {preview.action}
                  </button>
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={applying}
                    onClick={() => setPreview(null)}
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  {showConversions && (
                    <>
                      {lane === "pending" && (
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={applying}
                          onClick={() => void apply("defer")}
                        >
                          Defer
                        </button>
                      )}
                      {bulkSelectedIds.size > 0 && lane === "pending" && (
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={applying}
                          onClick={prepareBulkDefer}
                        >
                          Preview defer ({bulkSelectedIds.size})
                        </button>
                      )}
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={applying}
                        onClick={() => void prepare("note")}
                      >
                        Note
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={applying}
                        onClick={() => void prepare("task")}
                      >
                        Task
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={applying}
                        onClick={() => void prepare("project")}
                      >
                        Project
                      </button>
                    </>
                  )}
                  {lane !== "deleted" && (
                    <>
                      <button
                        type="button"
                        className="quiet-button"
                        disabled={applying}
                        onClick={() => void apply("archive")}
                      >
                        Archive
                      </button>
                    </>
                  )}
                  {lane === "deleted" && (
                    <button
                      type="button"
                      className="primary-button"
                      disabled={applying}
                      onClick={() => void apply("restore")}
                    >
                      Restore
                    </button>
                  )}
                  {archivedItem && (
                    <button
                      type="button"
                      className="link-button"
                      aria-label="Undo archive"
                      disabled={applying}
                      onClick={() => void undoArchive()}
                    >
                      Undo
                    </button>
                  )}
                </>
              )}
            </div>
            {lane !== "deleted" && (
              <span className="form-note movement-review-retention-note">
                Archived items can be restored for 30 days.
              </span>
            )}
            <div className="movement-review-pagination-rail">
              <div className="movement-review-progress" aria-live="polite">
                <span id="review-item-position">{positionLabel}</span>
                <div
                  className="movement-review-progress-bar"
                  aria-hidden="true"
                >
                  <span
                    style={{ width: `${((index + 1) / pendingCount) * 100}%` }}
                  />
                </div>
              </div>
              <nav aria-label="Review item pagination">
                <button
                  type="button"
                  className="link-button"
                  onClick={() => goTo(index - 1)}
                  disabled={applying || pendingCount < 2 || index === 0}
                >
                  ← Previous
                </button>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => goTo(index + 1)}
                  disabled={
                    applying || pendingCount < 2 || index === pendingCount - 1
                  }
                >
                  Next →
                </button>
              </nav>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
