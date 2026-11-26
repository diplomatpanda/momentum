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

type ReviewLane = Exclude<MovementReviewState, "kept">;
const laneLabels: Record<ReviewLane, string> = {
  pending: "Pending",
  deferred: "Deferred",
  deleted: "Archived",
};

type ReaderPayload = {
  reader: {
    mode: "iframe" | "fallback";
    url: string | null;
    openUrl: string | null;
    fallbackUrl: string;
  };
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
}: {
  initialItemId?: string;
}) {
  const [items, setItems] = useState<MovementReviewItem[]>([]);
  const [index, setIndex] = useState(0);
  const [lane, setLane] = useState<ReviewLane>("pending");
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const [conversionTarget, setConversionTarget] = useState<{
    href: string;
    label: string;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{
    action: ReviewAction;
    title: string;
    description: string;
    token?: string;
  } | null>(null);
  const [archivedItem, setArchivedItem] = useState<MovementReviewItem | null>(
    null,
  );
  const [actionRequestIds, setActionRequestIds] = useState<
    Record<string, string>
  >({});
  const [reader, setReader] = useState<ReaderPayload | null>(null);
  const [readerLoading, setReaderLoading] = useState(false);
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
      const query = new URLSearchParams(requestedId ? {} : { state: lane });
      if (requestedId) query.set("item", requestedId);
      const body = await api<
        { items?: MovementReviewItem[] } | MovementReviewItem[]
      >(`/api/movement/review?${query.toString()}`);
      const loaded = Array.isArray(body) ? body : (body.items ?? []);
      const requested = requestedId
        ? loaded.find(
            (entry) =>
              entry.id === requestedId || entry.contentItemId === requestedId,
          )
        : undefined;
      if (requestNumber !== listRequestRef.current) return;
      const next = requested
        ? [requested, ...loaded.filter((entry) => entry.id !== requested.id)]
        : loaded;
      initialSelectionRef.current = undefined;
      if (requestedId && requested && requested.state !== lane) {
        setLane(requested.state === "kept" ? "pending" : requested.state);
      }
      setItems(next);
      setIndex(0);
    } catch (cause) {
      if (requestNumber !== listRequestRef.current) return;
      setItems([]);
      setUnavailable(true);
      setError(
        cause instanceof Error ? cause.message : "Review list unavailable",
      );
      setIndex(0);
    } finally {
      if (requestNumber === listRequestRef.current) setLoading(false);
    }
  }, [lane]);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadItems(), 0);
    return () => window.clearTimeout(timer);
  }, [loadItems]);

  const item = items[index] ?? null;
  const pendingCount = items.length;
  const currentId = item?.id;
  const currentOriginalUrl = item?.originalUrl;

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
    headingFocusId.current = nextItem.id;
    setIndex(next);
  };

  function requestIdFor(itemId: string, version: number, action: string) {
    const key = `${itemId}:${version}:${action}`;
    const existing = actionRequestIds[key];
    if (existing) return existing;
    const requestId = createBrowserRequestId();
    setActionRequestIds((current) => ({ ...current, [key]: requestId }));
    return requestId;
  }

  async function prepare(action: ReviewAction) {
    if (!item) {
      setPreview({
        action,
        title: `Make ${action}`,
        description:
          "Confirm to create this workspace record from the review item.",
      });
      return;
    }
    setNotice(null);
    setError(null);
    setPreview({
      action,
      title: `Make ${action}: ${item.title}`,
      description: `Confirm to create a ${action} from this review item. The original source remains preserved.`,
    });
  }

  async function apply(
    action: "archive" | "restore" | "delete" | "keep" | "defer" | ReviewAction,
  ) {
    const activeItem =
      action === "restore"
        ? item?.state === "deleted"
          ? item
          : archivedItem
        : item;
    if (!activeItem) return;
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
        setNotice("Restored to the review list.");
        setArchivedItem(null);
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
        const base =
          kind === "note"
            ? "/library/"
            : kind === "project"
              ? "/quests/projects/"
              : "/quests/";
        setConversionTarget({
          href: base + encodeURIComponent(id),
          label: kind === "quest" ? "Open task" : "Open " + kind,
        });
      }
      setNotice(
        action === "archive"
          ? "Moved to the archive; it can be restored before the retention window ends."
          : `Saved as ${action}.`,
      );
      if (action === "archive") setArchivedItem(activeItem);
      setItems((current) =>
        current.filter((entry) => entry.id !== activeItem.id),
      );
      setIndex((current) => Math.max(0, Math.min(current, items.length - 2)));
      setPreview(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Review action failed");
    }
  }

  async function undoArchive() {
    if (archivedItem) await apply("restore");
  }

  const positionLabel = useMemo(
    () => (item ? `${index + 1} of ${pendingCount}` : "0 of 0"),
    [index, item, pendingCount],
  );

  return (
    <div className="movement-review" data-testid="movement-review">
      <nav className="movement-review-lanes" aria-label="Review list status">
        {(Object.keys(laneLabels) as ReviewLane[]).map((value) => (
          <button
            key={value}
            type="button"
            className={value === lane ? "is-active" : undefined}
            aria-current={value === lane ? "page" : undefined}
            onClick={() => {
              setLane(value);
              setIndex(0);
              setNotice(null);
            }}
          >
            {laneLabels[value]}
          </button>
        ))}
      </nav>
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
            No records are in this lane. Your Obsidian source remains unchanged.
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

      {(notice || error) && (
        <div
          className={error ? "movement-review-error" : "movement-review-notice"}
          role={error ? "alert" : "status"}
        >
          <span>{error ?? notice}</span>
          {!error && conversionTarget && (
            <Link href={conversionTarget.href}>{conversionTarget.label}</Link>
          )}
          {!error && archivedItem && (
            <>
              <span className="tiny-note">
                Restore is available before the 30-day retention window.
              </span>
              {!item && (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => void undoArchive()}
                >
                  Undo archive
                </button>
              )}
            </>
          )}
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
                    "/library/" + encodeURIComponent(item.canonicalSourceItemId)
                  }
                >
                  Open Library source
                </Link>
              ) : (
                <span>Review capture</span>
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
              {readerLoading && !reader?.preview?.excerpt
                ? "Loading text preview from the linked page…"
                : reader?.preview?.status === "ready" && reader.preview.excerpt
                  ? reader.preview.excerpt
                  : item.body}
            </p>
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
                    onClick={() => void apply(preview.action)}
                  >
                    Confirm {preview.action}
                  </button>
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => setPreview(null)}
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  {lane === "pending" && (
                    <>
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => void apply("defer")}
                      >
                        Defer
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => void prepare("note")}
                      >
                        Make note
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => void prepare("task")}
                      >
                        Make task
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => void prepare("project")}
                      >
                        Make project
                      </button>
                    </>
                  )}
                  {lane !== "deleted" && (
                    <button
                      type="button"
                      className="quiet-button"
                      onClick={() => void apply("archive")}
                    >
                      Delete
                    </button>
                  )}
                  {lane === "deleted" && (
                    <button
                      type="button"
                      className="primary-button"
                      onClick={() => void apply("restore")}
                    >
                      Restore
                    </button>
                  )}
                  {archivedItem && (
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => void undoArchive()}
                    >
                      Undo archive
                    </button>
                  )}
                </>
              )}
            </div>
            <div className="movement-review-pagination-rail">
              <div className="movement-review-progress" aria-live="polite">
                <span id="review-item-position">{positionLabel}</span>
                <span>
                  {pendingCount} {lane === "pending" ? "waiting" : "records"}
                </span>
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
                  disabled={pendingCount < 2 || index === 0}
                >
                  ← Previous
                </button>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => goTo(index + 1)}
                  disabled={pendingCount < 2 || index === pendingCount - 1}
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
