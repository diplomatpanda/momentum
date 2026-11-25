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
import { MovementReviewImport } from "./movement-review-import";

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
  sourceId?: string;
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

type ReviewLane = MovementReviewState;
const laneLabels: Record<ReviewLane, string> = {
  pending: "Pending",
  kept: "Kept",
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

type AssistantDestination = {
  available: boolean;
  name: string;
  model?: string | null;
  external?: boolean;
  reason?: string;
};

type AssistantDisclosure = {
  destination: AssistantDestination;
  data?: {
    excerptBytes?: number;
    followUp?: { previousQuestion: string; previousAnswer: string } | null;
    readerExcerpt?: { excerpt: string } | null;
  };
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

function safeExternalUrl(value?: string | null) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? value : null;
  } catch {
    return null;
  }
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
  const [assistantQuestion, setAssistantQuestion] = useState("");
  const [assistantState, setAssistantState] = useState<
    "idle" | "checking" | "ready" | "sending"
  >("idle");
  const [assistantMessage, setAssistantMessage] = useState<string | null>(null);
  const [checkedQuestion, setCheckedQuestion] = useState<{
    key: string;
    requestId: string;
    fingerprint: string;
    disclosure: AssistantDisclosure;
  } | null>(null);
  const [assistantPreviousRunId, setAssistantPreviousRunId] = useState<
    string | null
  >(null);
  const [shareReaderExcerpt, setShareReaderExcerpt] = useState(false);
  const [assistantHistory, setAssistantHistory] = useState<
    AssistantHistoryEntry[]
  >([]);
  const [archivedItem, setArchivedItem] = useState<MovementReviewItem | null>(
    null,
  );
  const [actionRequestIds, setActionRequestIds] = useState<
    Record<string, string>
  >({});
  const [embedLoaded, setEmbedLoaded] = useState(false);
  const [reader, setReader] = useState<ReaderPayload | null>(null);
  const [readerLoading, setReaderLoading] = useState(false);
  const [readerRefreshing, setReaderRefreshing] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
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
        setLane(requested.state);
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
  const readerEmbedUrl = safeExternalUrl(reader?.reader.url);
  const originalUrl = safeExternalUrl(reader?.reader.openUrl);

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
      setCheckedQuestion(null);
      setAssistantQuestion("");
      setAssistantPreviousRunId(null);
      setShareReaderExcerpt(false);
      setEmbedLoaded(false);
      setReader(null);
      if (!currentId) {
        setAssistantHistory([]);
        return;
      }
      void api<{
        history?: AssistantHistoryEntry[];
        turns?: {
          run: { id: string; status: string };
          request: { question: string };
          artifact?: { body?: string | null };
          createdAt: string;
        }[];
      }>(`/api/movement/review/${encodeURIComponent(currentId)}/assistant`, {
        signal: controller.signal,
      })
        .then((body) => {
          if (!active || currentItemRef.current !== currentId) return;
          setAssistantHistory(
            body.history ??
              (body.turns ?? []).map((turn) => ({
                id: turn.run.id,
                runId: turn.run.id,
                question: turn.request.question,
                answer: turn.artifact?.body,
                status: assistantStatus(turn.run.status),
                createdAt: turn.createdAt,
              })),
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
      setReaderLoading(true);
      void api<ReaderPayload>(
        `/api/movement/review/${encodeURIComponent(currentId)}/reader`,
        { signal: controller.signal },
      )
        .then((value) => {
          if (active && currentItemRef.current === currentId) setReader(value);
        })
        .catch(() => {
          if (active && currentItemRef.current === currentId) setReader(null);
        })
        .finally(() => {
          if (active && currentItemRef.current === currentId)
            setReaderLoading(false);
        });
    }, 0);
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [currentId]);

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
        turns?: {
          run: { id: string; status: string };
          request: { question: string };
          artifact?: { body?: string | null };
          createdAt: string;
        }[];
      }>(`/api/movement/review/${encodeURIComponent(currentId)}/assistant`, {
        signal: controller.signal,
      })
        .then((body) => {
          if (!active || currentItemRef.current !== currentId) return;
          setAssistantHistory(
            (body.turns ?? []).map((turn) => ({
              id: turn.run.id,
              runId: turn.run.id,
              question: turn.request.question,
              answer: turn.artifact?.body,
              status: assistantStatus(turn.run.status),
              createdAt: turn.createdAt,
            })),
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

  useEffect(() => {
    if (embedLoaded && iframeRef.current) {
      // credentialless is not present in every React DOM type version. Set it
      // as a boolean content attribute so older browsers simply ignore it.
      iframeRef.current.setAttribute("credentialless", "");
    }
  }, [embedLoaded]);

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

  async function refreshReader() {
    if (!item) return;
    const itemId = item.id;
    setReaderRefreshing(true);
    setError(null);
    try {
      const next = await api<ReaderPayload>(
        `/api/movement/review/${encodeURIComponent(itemId)}/reader`,
        {
          method: "POST",
          body: JSON.stringify({ requestId: createBrowserRequestId() }),
        },
      );
      if (currentItemRef.current !== itemId) return;
      setReader(next);
      setShareReaderExcerpt(false);
      setEmbedLoaded(false);
    } catch (cause) {
      if (currentItemRef.current === itemId)
        setError(
          cause instanceof Error ? cause.message : "Reader refresh unavailable",
        );
    } finally {
      if (currentItemRef.current === itemId) setReaderRefreshing(false);
    }
  }

  const readyExcerpt =
    reader?.preview?.status === "ready" && reader.preview.excerpt
      ? reader.preview
      : null;
  const assistantDraft = {
    destination: "opencode",
    question: assistantQuestion.trim(),
    sources: [],
    target: null,
    previousRunId: assistantPreviousRunId,
    revisionNote: null,
    ...(shareReaderExcerpt && readyExcerpt?.contentSha256
      ? { reviewReaderPreview: { contentSha256: readyExcerpt.contentSha256 } }
      : {}),
  };
  const assistantKey = JSON.stringify([
    currentId,
    item?.version,
    item?.itemVersion,
    assistantDraft,
  ]);
  const reviewedQuestion =
    checkedQuestion?.key === assistantKey ? checkedQuestion : null;

  async function checkAssistant() {
    if (!item || !assistantDraft.question) return;
    const itemId = item.id;
    const requestId = createBrowserRequestId();
    setAssistantState("checking");
    setAssistantMessage(null);
    setCheckedQuestion(null);
    try {
      const result = await api<{
        preflight: { fingerprint: string; destination: AssistantDestination };
        disclosure: AssistantDisclosure;
      }>(
        `/api/movement/review/${encodeURIComponent(itemId)}/assistant/preflight`,
        {
          method: "POST",
          body: JSON.stringify({ ...assistantDraft, requestId }),
        },
      );
      if (currentItemRef.current !== itemId) return;
      if (!result.preflight.destination.available) {
        setAssistantState("idle");
        setAssistantMessage(
          result.preflight.destination.reason ?? "Movement is unavailable.",
        );
        return;
      }
      setCheckedQuestion({
        key: assistantKey,
        requestId,
        fingerprint: result.preflight.fingerprint,
        disclosure: result.disclosure,
      });
      setAssistantState("ready");
      setAssistantMessage("Ready to send the reviewed context.");
    } catch (cause) {
      if (currentItemRef.current !== itemId) return;
      setAssistantState("idle");
      setAssistantMessage(
        cause instanceof Error ? cause.message : "Assistant unavailable",
      );
    }
  }

  async function askAssistant() {
    if (!item || !reviewedQuestion || assistantState !== "ready") return;
    const itemId = item.id;
    setAssistantState("sending");
    try {
      const body = await api<{
        request?: { id?: string; question?: string };
        run?: { id: string; status: string };
      }>(`/api/movement/review/${encodeURIComponent(itemId)}/assistant`, {
        method: "POST",
        body: JSON.stringify({
          ...assistantDraft,
          requestId: reviewedQuestion.requestId,
          preflightFingerprint: reviewedQuestion.fingerprint,
        }),
      });
      if (currentItemRef.current !== itemId) return;
      if (body.run) {
        setAssistantHistory((current) => [
          {
            id: body.run!.id,
            runId: body.run!.id,
            question: body.request?.question ?? assistantQuestion.trim(),
            status: assistantStatus(body.run!.status),
            createdAt: new Date().toISOString(),
          },
          ...current,
        ]);
      }
      setAssistantQuestion("");
      setCheckedQuestion(null);
      setAssistantState("idle");
      setAssistantMessage("Question queued for the assistant.");
    } catch (cause) {
      if (currentItemRef.current !== itemId) return;
      setAssistantState("ready");
      setAssistantMessage(
        cause instanceof Error ? cause.message : "Question could not be sent",
      );
    }
  }

  const positionLabel = useMemo(
    () => (item ? `${index + 1} of ${pendingCount}` : "0 of 0"),
    [index, item, pendingCount],
  );

  return (
    <div className="movement-review" data-testid="movement-review">
      <div className="movement-review-toolbar">
        <div>
          <p className="eyebrow">One item at a time</p>
          <h2 id="movement-review-list-title">Review list</h2>
          <p className="screen-description">
            Decide what each imported record should become. Nothing changes
            until you confirm.
          </p>
        </div>
        <Link className="secondary-button" href="/library">
          Back to Library
        </Link>
      </div>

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
      <MovementReviewImport onImported={loadItems} />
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
          <h3 id="review-unavailable-title">Review list unavailable</h3>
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
          <h3 id="review-empty-title">{laneLabels[lane]} is clear</h3>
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
                <h3
                  ref={reviewItemHeadingRef}
                  id="review-item-title"
                  tabIndex={-1}
                  aria-describedby="review-item-position"
                >
                  {item.title}
                </h3>
              </div>
              <span className="status-pill">{laneLabels[item.state]}</span>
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
              ) : item.sourceId && /^[a-f0-9]{64}$/.test(item.sourceId) ? (
                <Link href={"/library/vault/" + item.sourceId}>
                  Open Obsidian source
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

            <div className="movement-review-reader">
              <p className="eyebrow">Reader</p>
              <p className="movement-review-body">{item.body}</p>
              {readerLoading && (
                <p className="tiny-note" role="status">
                  Checking the approved reader preview…
                </p>
              )}
              {reader?.preview?.excerpt && (
                <p className="tiny-note">{reader.preview.excerpt}</p>
              )}
              {reader?.reader.mode === "iframe" && readerEmbedUrl ? (
                embedLoaded ? (
                  <iframe
                    ref={iframeRef}
                    title={`Reader preview for ${item.title}`}
                    src={readerEmbedUrl}
                    loading="lazy"
                    sandbox=""
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => setEmbedLoaded(true)}
                  >
                    Load embedded page
                  </button>
                )
              ) : originalUrl ? (
                <p className="tiny-note">
                  Inline preview is unavailable for this source.{" "}
                  <a href={originalUrl} target="_blank" rel="noreferrer">
                    Open original in a new tab
                  </a>
                  .
                </p>
              ) : (
                <p className="tiny-note">No external source attached.</p>
              )}
              {reader?.reader.fallbackUrl && (
                <Link className="link-button" href={reader.reader.fallbackUrl}>
                  Open saved Library record
                </Link>
              )}
              {originalUrl && (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => void refreshReader()}
                  disabled={readerRefreshing}
                >
                  {readerRefreshing
                    ? "Refreshing reader…"
                    : "Refresh approved reader"}
                </button>
              )}
            </div>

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
                <h3 id="review-preview-title">{preview.title}</h3>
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
              <p className="eyebrow">Optional, on demand</p>
              <h3 id="review-assistant-title">
                Ask Movement for a short summary
              </h3>
              <p className="tiny-note">
                Check what Movement will share before sending your question.
              </p>
            </div>
            <label htmlFor="review-assistant-question">Question</label>
            <textarea
              id="review-assistant-question"
              rows={2}
              value={assistantQuestion}
              onChange={(event) => setAssistantQuestion(event.target.value)}
              placeholder="What is the useful next step?"
            />
            {readyExcerpt?.contentSha256 && (
              <label className="movement-review-reader-excerpt">
                <input
                  type="checkbox"
                  checked={shareReaderExcerpt}
                  onChange={(event) => {
                    setShareReaderExcerpt(event.target.checked);
                    setAssistantMessage(null);
                  }}
                />
                Include the Reader excerpt
              </label>
            )}
            <div className="dialog-actions">
              <button
                type="button"
                className="secondary-button"
                onClick={() => {
                  setAssistantQuestion(
                    assistantDraft.reviewReaderPreview
                      ? "Summarize the Reader excerpt in three bullets and suggest one next step."
                      : "Summarize this item in three bullets and suggest one next step.",
                  );
                  setAssistantPreviousRunId(null);
                }}
              >
                Suggest a summary
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => void checkAssistant()}
                disabled={
                  !assistantQuestion.trim() || assistantState === "checking"
                }
              >
                Check question
              </button>
              <button
                type="button"
                className="primary-button"
                onClick={() => void askAssistant()}
                disabled={assistantState !== "ready" || !reviewedQuestion}
              >
                Ask assistant
              </button>
            </div>
            {assistantMessage && (
              <p className="movement-review-assistant-message" role="status">
                {assistantMessage}
              </p>
            )}
            {reviewedQuestion && (
              <details className="movement-review-history" open>
                <summary>What will be shared</summary>
                <p>
                  {reviewedQuestion.disclosure.destination.name}
                  {reviewedQuestion.disclosure.destination.model
                    ? " · " + reviewedQuestion.disclosure.destination.model
                    : ""}
                  {reviewedQuestion.disclosure.destination.external
                    ? " · hosted provider"
                    : ""}
                </p>
                <ul>
                  <li>Your question and this Review item’s text</li>
                  {assistantDraft.reviewReaderPreview && (
                    <li>The Reader excerpt shown above</li>
                  )}
                  {reviewedQuestion.disclosure.data?.followUp && (
                    <li>The earlier question and answer selected below</li>
                  )}
                </ul>
              </details>
            )}
            {assistantHistory.length > 0 && (
              <details className="movement-review-history">
                <summary>Assistant history ({assistantHistory.length})</summary>
                <ol>
                  {assistantHistory.map((entry) => (
                    <li key={entry.id}>
                      <strong>{entry.question}</strong>
                      <span>
                        {entry.answer ?? assistantStatusLabel(entry.status)}
                      </span>
                      {entry.answer && (
                        <span>{assistantStatusLabel(entry.status)}</span>
                      )}
                      {entry.runId && entry.answer && (
                        <button
                          type="button"
                          className="link-button"
                          onClick={() => {
                            setAssistantPreviousRunId(entry.runId ?? null);
                            setAssistantQuestion("Follow up on this answer: ");
                          }}
                        >
                          Ask a follow-up
                        </button>
                      )}
                    </li>
                  ))}
                </ol>
              </details>
            )}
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
