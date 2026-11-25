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

type AssistantHistoryEntry = {
  id: string;
  question: string;
  answer?: string | null;
  status:
    | "queued"
    | "running"
    | "awaiting_review"
    | "accepted"
    | "failed"
    | "cancelled"
    | "blocked";
  createdAt: string;
  runId?: string;
};

type AssistantTurn = {
  run: { id: string; status: string };
  request: { question: string };
  artifact?: { body?: string | null };
  createdAt: string;
};

const summaryQuestion =
  "Summarize this Review item in three bullets and suggest one next step.";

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

function safeSummaryUrl(value: string) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    const privateIpv4 = ipv4
      ? Number(ipv4[1]) === 10 ||
        Number(ipv4[1]) === 127 ||
        (Number(ipv4[1]) === 169 && Number(ipv4[2]) === 254) ||
        (Number(ipv4[1]) === 192 && Number(ipv4[2]) === 168) ||
        (Number(ipv4[1]) === 172 &&
          Number(ipv4[2]) >= 16 &&
          Number(ipv4[2]) <= 31)
      : false;
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      host === "localhost" ||
      host.endsWith(".local") ||
      host.startsWith("[") ||
      privateIpv4 ||
      /^[0-9.]+$/.test(host) ||
      [...url.searchParams.keys()].some((key) =>
        /token|key|secret|password|auth|credential|signature/i.test(key),
      )
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}

function summaryContent(value: string) {
  const pieces: React.ReactNode[] = [];
  const links =
    /\[([^\]]{1,120})\]\((https:\/\/[^)\s]+)\)|(https:\/\/[^\s<>\]]+)/g;
  let cursor = 0;
  for (const match of value.matchAll(links)) {
    const index = match.index ?? 0;
    if (index > cursor) pieces.push(value.slice(cursor, index));
    const label = match[1] ?? match[3];
    const rawUrl = match[2] ?? match[3];
    const cleaned = rawUrl.replace(/[),.;:!?]+$/, "");
    const trailing = rawUrl.slice(cleaned.length);
    const href = safeSummaryUrl(cleaned);
    pieces.push(
      href ? (
        <span key={`link-${index}`}>
          <a href={href} target="_blank" rel="noreferrer">
            {label}
          </a>
          {trailing}
        </span>
      ) : (
        match[0]
      ),
    );
    cursor = index + match[0].length;
  }
  if (cursor < value.length) pieces.push(value.slice(cursor));
  return pieces;
}

function assistantStatus(value: string): AssistantHistoryEntry["status"] {
  if (value === "running") return "running";
  if (value === "completed") return "awaiting_review";
  if (value === "accepted") return "accepted";
  if (value === "failed") return "failed";
  if (value === "cancelled") return "cancelled";
  if (value === "blocked") return "blocked";
  return "queued";
}

function assistantStatusLabel(value: AssistantHistoryEntry["status"]) {
  return value === "awaiting_review"
    ? "Completed · awaiting review"
    : value === "queued"
      ? "Queued"
      : value
          .replaceAll("_", " ")
          .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function assistantEntries(turns: AssistantTurn[]): AssistantHistoryEntry[] {
  return turns.map((turn) => ({
    id: turn.run.id,
    runId: turn.run.id,
    question: turn.request.question,
    answer: turn.artifact?.body,
    status: assistantStatus(turn.run.status),
    createdAt: turn.createdAt,
  }));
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
  const [assistantState, setAssistantState] = useState<
    "idle" | "checking" | "sending"
  >("idle");
  const [assistantMessage, setAssistantMessage] = useState<string | null>(null);
  const [summaryRunId, setSummaryRunId] = useState<string | null>(null);
  const pendingSummaryRequest = useRef<{
    itemId: string;
    requestId: string;
    reviewReaderPreview?: { contentSha256: string };
  } | null>(null);
  const [assistantHistory, setAssistantHistory] = useState<
    AssistantHistoryEntry[]
  >([]);
  const [archivedItem, setArchivedItem] = useState<MovementReviewItem | null>(
    null,
  );
  const [actionRequestIds, setActionRequestIds] = useState<
    Record<string, string>
  >({});
  const [reader, setReader] = useState<ReaderPayload | null>(null);
  const [readerLoading, setReaderLoading] = useState(false);
  const reviewItemHeadingRef = useRef<HTMLHeadingElement>(null);
  const reviewProgressRef = useRef<HTMLDivElement>(null);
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
    (reviewProgressRef.current ?? heading).scrollIntoView({
      block: "start",
      behavior: "instant",
    });
  }, [currentId]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setPreview(null);
      setAssistantMessage(null);
      setAssistantState("idle");
      setSummaryRunId(null);
      pendingSummaryRequest.current = null;
      setReader(null);
      if (!currentId) {
        setAssistantHistory([]);
        return;
      }
      void api<{
        history?: AssistantHistoryEntry[];
        turns?: AssistantTurn[];
      }>(`/api/movement/review/${encodeURIComponent(currentId)}/assistant`, {
        signal: controller.signal,
      })
        .then((body) => {
          if (!active || currentItemRef.current !== currentId) return;
          const entries = assistantEntries(body.turns ?? []);
          setAssistantHistory(entries);
          setSummaryRunId(
            entries.find((entry) => entry.question === summaryQuestion)
              ?.runId ?? null,
          );
        })
        .catch(() => {
          if (active && currentItemRef.current === currentId)
            setAssistantHistory([]);
        });
    }, 0);
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [currentId]);

  useEffect(() => {
    if (!currentId) return;
    let active = true;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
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

  useEffect(() => {
    if (
      !currentId ||
      !assistantHistory.some(
        (entry) => entry.status === "queued" || entry.status === "running",
      )
    )
      return;
    let active = true;
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      void api<{
        turns?: AssistantTurn[];
      }>(`/api/movement/review/${encodeURIComponent(currentId)}/assistant`, {
        signal: controller.signal,
      })
        .then((body) => {
          if (!active || currentItemRef.current !== currentId) return;
          const entries = assistantEntries(body.turns ?? []);
          setAssistantHistory(entries);
          setSummaryRunId(
            entries.find((entry) => entry.question === summaryQuestion)
              ?.runId ?? null,
          );
        })
        .catch(() => undefined);
    }, 2500);
    return () => {
      active = false;
      controller.abort();
      window.clearInterval(timer);
    };
  }, [assistantHistory, currentId]);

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

  const readyExcerpt =
    reader?.preview?.status === "ready" && reader.preview.excerpt
      ? reader.preview
      : null;
  const summary =
    assistantHistory.find(
      (entry) => entry.runId === summaryRunId || entry.id === summaryRunId,
    ) ?? null;
  const summaryRunning =
    summary?.status === "queued" || summary?.status === "running";

  async function generateSummary() {
    if (!item || assistantState !== "idle") return;
    const itemId = item.id;
    const existing = pendingSummaryRequest.current;
    const request =
      existing?.itemId === itemId
        ? existing
        : {
            itemId,
            requestId: createBrowserRequestId(),
            ...(readyExcerpt?.contentSha256
              ? {
                  reviewReaderPreview: {
                    contentSha256: readyExcerpt.contentSha256,
                  },
                }
              : {}),
          };
    pendingSummaryRequest.current = request;
    setAssistantState("checking");
    setAssistantMessage(null);
    try {
      const preflight = await api<{
        preflight: {
          fingerprint: string;
          destination: { available: boolean; reason?: string };
        };
      }>(
        `/api/movement/review/${encodeURIComponent(itemId)}/assistant/preflight`,
        {
          method: "POST",
          body: JSON.stringify({
            destination: "opencode",
            question: summaryQuestion,
            sources: [],
            target: null,
            previousRunId: null,
            revisionNote: null,
            requestId: request.requestId,
            ...(request.reviewReaderPreview
              ? { reviewReaderPreview: request.reviewReaderPreview }
              : {}),
          }),
        },
      );
      if (currentItemRef.current !== itemId) return;
      if (!preflight.preflight.destination.available) {
        setAssistantState("idle");
        setAssistantMessage(
          preflight.preflight.destination.reason ?? "Movement is unavailable.",
        );
        return;
      }
      setAssistantState("sending");
      const body = await api<{
        request?: { id?: string; question?: string };
        run?: { id: string; status: string };
      }>(`/api/movement/review/${encodeURIComponent(itemId)}/assistant`, {
        method: "POST",
        body: JSON.stringify({
          destination: "opencode",
          question: summaryQuestion,
          sources: [],
          target: null,
          previousRunId: null,
          revisionNote: null,
          requestId: request.requestId,
          ...(request.reviewReaderPreview
            ? { reviewReaderPreview: request.reviewReaderPreview }
            : {}),
          preflightFingerprint: preflight.preflight.fingerprint,
        }),
      });
      if (currentItemRef.current !== itemId) return;
      if (!body.run)
        throw new Error("The assistant did not return a summary run.");
      setSummaryRunId(body.run.id);
      setAssistantHistory((current) => [
        {
          id: body.run!.id,
          runId: body.run!.id,
          question: body.request?.question ?? summaryQuestion,
          status: assistantStatus(body.run!.status),
          createdAt: new Date().toISOString(),
        },
        ...current.filter((entry) => entry.id !== body.run!.id),
      ]);
      pendingSummaryRequest.current = null;
      setAssistantState("idle");
      setAssistantMessage(null);
    } catch (cause) {
      if (currentItemRef.current !== itemId) return;
      setAssistantState("idle");
      setAssistantMessage(
        cause instanceof Error
          ? cause.message
          : "Summary could not be generated.",
      );
    }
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

      {item && !loading && (
        <>
          <div
            ref={reviewProgressRef}
            className="movement-review-progress"
            aria-live="polite"
          >
            <span id="review-item-position">{positionLabel}</span>
            <span>
              {pendingCount} {lane === "pending" ? "waiting" : "records"}
            </span>
            <div className="movement-review-progress-bar" aria-hidden="true">
              <span
                style={{ width: `${((index + 1) / pendingCount) * 100}%` }}
              />
            </div>
          </div>

          <article
            className="movement-review-card panel"
            aria-labelledby="review-item-title"
          >
            <div className="movement-review-card-heading">
              <div>
                <span className="item-kind">{item.kind}</span>
                <h2
                  ref={reviewItemHeadingRef}
                  id="review-item-title"
                  tabIndex={-1}
                  aria-describedby="review-item-position"
                >
                  {item.title}
                </h2>
              </div>
              <span className="status-pill">
                {item.state === "kept" ? "Kept" : laneLabels[item.state]}
              </span>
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

            <div
              className="movement-review-actions"
              aria-label="Review actions"
            >
              {lane === "pending" && (
                <>
                  <button
                    type="button"
                    className="primary-button"
                    onClick={() => void apply("keep")}
                  >
                    Keep
                  </button>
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
            </div>

            <div className="movement-review-secondary-actions">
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
            </div>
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
              <div className="dialog-actions">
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
              </div>
            </section>
          )}

          <section
            className="movement-review-assistant panel"
            aria-labelledby="review-assistant-title"
          >
            <div>
              <p className="eyebrow">Movement assistant</p>
              <h2 id="review-assistant-title">Get a summary</h2>
              <p className="tiny-note">
                Sends this Review item and its saved text preview to the
                configured assistant. When Field Glass is enabled, Movement
                searches the public web using the item title and includes linked
                results in the draft. Search text and links are external
                material; review them before relying on or opening them.
              </p>
            </div>
            <button
              type="button"
              className="primary-button movement-review-generate-summary"
              onClick={() => void generateSummary()}
              disabled={assistantState !== "idle" || !item || summaryRunning}
            >
              {assistantState === "checking"
                ? "Checking assistant…"
                : assistantState === "sending"
                  ? "Starting summary…"
                  : summaryRunning
                    ? "Generating summary…"
                    : "Generate summary"}
            </button>
            {assistantMessage && (
              <p className="movement-review-assistant-message" role="alert">
                {assistantMessage}
              </p>
            )}
            <div
              className="movement-review-summary-box"
              role="region"
              aria-label="Summary response"
              aria-live="polite"
            >
              {summary?.answer ? (
                <p>{summaryContent(summary.answer)}</p>
              ) : summary ? (
                <p role="status">{assistantStatusLabel(summary.status)}</p>
              ) : (
                <p role="status">Your summary will appear here.</p>
              )}
            </div>
          </section>
        </>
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
              <button
                type="button"
                className="link-button"
                onClick={() => void undoArchive()}
              >
                Undo archive
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
