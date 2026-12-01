"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { createBrowserRequestId } from "../lib/browser-request-id";

type Detail = {
  run: {
    id: string;
    requestId: string;
    goal: string;
    status: string;
    reviewState: string | null;
    version: number;
    error: string | null;
    runKind?: string;
    previousRunId?: string | null;
    simulated?: boolean;
  };
  request: {
    question: string;
    sources: {
      id: string;
      title: string;
      version: number;
      body: string;
      kind: string;
      href?: string;
      currentVersion?: number | null;
      currentStatus?: "current" | "changed" | "archived" | "missing";
    }[];
    peopleContext?: {
      person: {
        id: string;
        version: number;
        checksum: string;
        displayName: string;
        organization: string | null;
      };
      interactions: {
        id: string;
        version: number;
        checksum: string;
        occurredAt: string;
        body: string;
      }[];
      followUps: {
        id: string;
        version: number;
        checksum: string;
        occurredAt: string;
        body: string;
      }[];
    } | null;
  };
  artifact: { body: string; checksum: string } | null;
  provenance?: {
    sources: {
      index: number;
      id: string;
      version: number;
      title: string;
      body: string;
      checksum: string;
      currentVersion?: number | null;
      currentStatus?: "current" | "changed" | "archived" | "missing";
    }[];
    citations: {
      marker: string;
      offset: number;
      sourceIndex: number;
      sourceId: string;
      sourceVersion: number;
      sourceChecksum: string;
    }[];
    unknownMarkers: string[];
  } | null;
  workerAvailable: boolean;
  mode?: "guide" | "briefing" | "coordinator";
  stale?: boolean;
};

const TERMINAL_RUN_STATUSES = new Set([
  "completed",
  "failed",
  "cancelled",
  "blocked",
]);

function runWaitingCopy(detail: Detail) {
  switch (detail.run.status) {
    case "queued":
      return "Queued · waiting for a worker.";
    case "running":
      return "Running · updates will appear here.";
    case "awaiting_approval":
      return "Waiting for approval before continuing.";
    case "failed":
      return "The run failed before it produced an artifact.";
    case "cancelled":
      return "The run was cancelled before it produced an artifact.";
    case "blocked":
      return "The run is blocked and needs attention before it can continue.";
    default:
      return "No artifact was produced for this run.";
  }
}

function evidenceStatusLabel(
  status: "current" | "changed" | "archived" | "missing" | undefined,
) {
  switch (status) {
    case "archived":
      return "Archived evidence";
    case "missing":
      return "Missing evidence";
    case "changed":
      return "Source changed since execution";
    default:
      return "Current source matches execution snapshot";
  }
}

export function MovementRun({ runId }: { runId: string }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshAttempt, setRefreshAttempt] = useState(0);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const refresh = async () => {
      try {
        const response = await fetch(`/api/runs/${runId}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Movement run unavailable.");
        const next = (await response.json()) as Detail;
        if (active) {
          setDetail(next);
          setError(null);
        }
        return next;
      } catch (reason) {
        if (active)
          setError(
            reason instanceof Error
              ? reason.message
              : "Movement run unavailable.",
          );
        return null;
      }
    };
    let timer: number | undefined;
    const poll = async () => {
      const next = await refresh();
      if (!active) return;
      // Poll until the server reports a terminal run. Review state is separate
      // from execution state, so completed runs remain actionable without
      // keeping a network timer alive forever.
      if (next && !TERMINAL_RUN_STATUSES.has(next.run.status))
        timer = window.setTimeout(() => void poll(), 2000);
    };
    void poll();
    return () => {
      active = false;
      controller.abort();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [runId, refreshAttempt]);
  function retryRefresh() {
    setError(null);
    setRefreshAttempt((attempt) => attempt + 1);
  }
  if (error && !detail)
    return (
      <section className="library-detail">
        <Link className="back-link" href="/movement">
          ← Back to Movement
        </Link>
        <h1>Movement unavailable</h1>
        <p role="alert">{error}</p>
        <button
          className="secondary-button"
          type="button"
          onClick={retryRefresh}
        >
          Retry
        </button>
      </section>
    );
  if (!detail)
    return (
      <section className="library-detail">
        <p role="status">Loading Movement result…</p>
      </section>
    );
  return (
    <section
      className="library-detail movement-run"
      aria-labelledby="movement-run-title"
    >
      <Link className="back-link" href="/movement">
        ← Back to Movement
      </Link>
      <p className="eyebrow">
        Movement{" "}
        {detail.mode ??
          (detail.run.runKind === "assistant_briefing"
            ? "briefing"
            : detail.run.runKind === "assistant_coordinator"
              ? "coordinator"
              : "guide")}{" "}
        · {detail.run.status}
      </p>
      <h1 id="movement-run-title">{detail.request.question}</h1>
      <div className="dialog-actions movement-reading-controls">
        <button
          className="secondary-button"
          type="button"
          aria-pressed={compact}
          onClick={() => setCompact((value) => !value)}
        >
          {compact ? "Show request mechanics" : "Compact reading view"}
        </button>
        <Link
          className="secondary-button"
          href={`/movement?mode=guide&previousRunId=${runId}`}
        >
          Ask a follow-up from this evidence
        </Link>
      </div>
      {error && (
        <div className="empty-note">
          <p role="alert">{error} Showing the last loaded result.</p>
          <button
            className="secondary-button"
            type="button"
            onClick={retryRefresh}
          >
            Retry
          </button>
        </div>
      )}
      {!detail.workerAvailable && (
        <p className="empty-note" role="status">
          <strong>Worker disconnected</strong>
          <span>The result will remain in history.</span>
        </p>
      )}
      {detail.run.error && (
        <p className="empty-note" role="alert">
          <strong>Movement stopped</strong>
          <span>{detail.run.error}</span>
        </p>
      )}
      {detail.stale && (
        <p className="empty-note" role="alert">
          <strong>Sources changed</strong>
          <span>
            Review the current bounded context before accepting this result.
          </span>
        </p>
      )}
      {!compact && detail.run.simulated === false && (
        <p className="form-note">
          OpenCode result · provider execution is recorded separately from
          workspace changes.
        </p>
      )}
      {!compact &&
        detail.run.status === "completed" &&
        detail.run.reviewState === "pending" &&
        (detail.mode === "coordinator" ||
        detail.run.runKind === "assistant_coordinator" ? (
          <div className="dialog-actions sticky-decision-bar">
            <Link
              className="primary-button"
              href={`/movement?mode=coordinator&runId=${runId}`}
            >
              Review coordinator proposal
            </Link>
          </div>
        ) : (
          <div className="dialog-actions sticky-decision-bar">
            <button className="primary-button" onClick={() => decide("accept")}>
              Save review
            </button>
            <button
              className="secondary-button"
              onClick={() => decide("discard")}
            >
              Dismiss
            </button>
          </div>
        ))}
      {detail.artifact ? (
        <article className="panel movement-artifact">
          <pre>{detail.artifact.body}</pre>
          <small>Checksum · {detail.artifact.checksum}</small>
        </article>
      ) : (
        <p role="status">{runWaitingCopy(detail)}</p>
      )}
      {detail.provenance &&
        (detail.provenance.citations.length > 0 ||
          detail.provenance.unknownMarkers.length > 0) && (
          <section
            className="panel movement-sources"
            aria-labelledby="movement-claims-title"
          >
            <h2 id="movement-claims-title">Claims and citations</h2>
            {detail.provenance.citations.map((citation, index) => {
              const source = detail.provenance?.sources.find(
                (candidate) => candidate.id === citation.sourceId,
              );
              const start = Math.max(0, citation.offset - 90);
              const excerpt = detail.artifact?.body.slice(
                start,
                citation.offset + 160,
              );
              return (
                <article
                  id={`movement-claim-${index + 1}`}
                  key={`${citation.sourceId}:${citation.offset}`}
                >
                  <strong>
                    {citation.marker} · {source?.title ?? "Unknown source"}
                  </strong>
                  <p>{excerpt ?? "Citation marker in the saved result."}</p>
                  <div className="dialog-actions">
                    {source ? (
                      <a href={`#movement-source-${source.id}`}>
                        Open cited source excerpt
                      </a>
                    ) : (
                      <span className="empty-note" role="alert">
                        Cited source is unavailable.
                      </span>
                    )}
                    <a href="#movement-run-title">Back to result</a>
                  </div>
                </article>
              );
            })}
            {detail.provenance.unknownMarkers.map((marker) => (
              <p className="empty-note" role="alert" key={marker}>
                Missing citation source for {marker}.
              </p>
            ))}
          </section>
        )}
      {!!detail.request.sources.length && (
        <section
          className="panel movement-sources"
          aria-labelledby="movement-sources-title"
        >
          <h2 id="movement-sources-title">Selected evidence</h2>
          {detail.request.sources.map((source) =>
            (() => {
              const provenanceSource = detail.provenance?.sources.find(
                (candidate) => candidate.id === source.id,
              );
              const currentStatus =
                provenanceSource?.currentStatus ?? source.currentStatus;
              const currentVersion =
                provenanceSource?.currentVersion ?? source.currentVersion;
              return (
                <article
                  id={`movement-source-${source.id}`}
                  key={`${source.kind}:${source.id}`}
                >
                  <strong>
                    <a href={`#movement-source-${source.id}`}>{source.title}</a>{" "}
                    · execution snapshot v{source.version}
                  </strong>
                  <small>
                    Snapshot used at execution; current source may have a newer
                    version.
                  </small>
                  <span
                    className={
                      currentStatus && currentStatus !== "current"
                        ? "empty-note"
                        : "form-note"
                    }
                    role={
                      currentStatus && currentStatus !== "current"
                        ? "alert"
                        : undefined
                    }
                  >
                    {evidenceStatusLabel(currentStatus)}
                    {currentVersion &&
                      currentVersion !== source.version &&
                      ` · current v${currentVersion}`}
                  </span>
                  {!source.body && (
                    <span className="empty-note" role="alert">
                      Evidence unavailable in this retained snapshot.
                    </span>
                  )}
                  <p>{source.body}</p>
                  <div className="dialog-actions">
                    {source.href && (
                      <Link href={source.href}>Open current source</Link>
                    )}
                    <a href="#movement-run-title">Back to result</a>
                  </div>
                </article>
              );
            })(),
          )}
        </section>
      )}
      {detail.request.peopleContext && (
        <section
          className="panel movement-sources"
          aria-labelledby="movement-people-title"
        >
          <h2 id="movement-people-title">Selected People context</h2>
          <article>
            <strong>
              {detail.request.peopleContext.person.displayName} · v
              {detail.request.peopleContext.person.version}
            </strong>
            <p>
              {detail.request.peopleContext.person.organization ??
                "No organization recorded."}
            </p>
            <small>
              Person checksum · {detail.request.peopleContext.person.checksum}
            </small>
          </article>
          {[
            ...detail.request.peopleContext.interactions,
            ...detail.request.peopleContext.followUps,
          ].map((summary) => (
            <article key={`people:${summary.id}`}>
              <strong>Approved summary · v{summary.version}</strong>
              <p>{summary.body}</p>
              <small>Evidence checksum · {summary.checksum}</small>
            </article>
          ))}
        </section>
      )}
      {detail.run.previousRunId && (
        <div className="dialog-actions">
          <Link
            className="secondary-button"
            href={`/movement?mode=${detail.mode ?? "guide"}&previousRunId=${detail.run.previousRunId}`}
          >
            Revise from this request
          </Link>
        </div>
      )}
      {["queued", "running", "awaiting_approval"].includes(
        detail.run.status,
      ) && (
        <div className="dialog-actions">
          <button className="secondary-button" onClick={() => cancel()}>
            Cancel request
          </button>
        </div>
      )}
    </section>
  );
  async function decide(action: "accept" | "discard") {
    if (!detail) return;
    const response = await fetch(`/api/runs/${runId}/commands`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action,
        requestId: createBrowserRequestId(),
        version: detail.run.version,
      }),
    });
    if (response.ok)
      setDetail({
        ...detail,
        run: {
          ...detail.run,
          reviewState: action === "accept" ? "accepted" : "discarded",
          version: detail.run.version + 1,
        },
      });
  }
  async function cancel() {
    if (!detail) return;
    const response = await fetch(`/api/runs/${runId}/commands`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "cancel",
        requestId: createBrowserRequestId(),
        version: detail.run.version,
      }),
    });
    if (response.ok)
      setDetail({
        ...detail,
        run: {
          ...detail.run,
          status: "cancelled",
          version: detail.run.version + 1,
        },
      });
  }
}
