"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { EnrichmentRunDetail } from "../lib/db/enrichment-runs";
import { runStatusLabel } from "../lib/runs";

function formatDate(value: string) {
  return new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

export function LibraryEnrichmentRun({ runId }: { runId: string }) {
  const [detail, setDetail] = useState<EnrichmentRunDetail | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/runs/${encodeURIComponent(runId)}`, {
        cache: "no-store",
      });
      const body = (await response.json()) as
        EnrichmentRunDetail | { error?: string };
      if (!response.ok || !("run" in body))
        throw new Error(
          (body as { error?: string }).error ?? "Could not load the run.",
        );
      setDetail(body);
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Could not load the run.",
      );
    }
  }, [runId]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);
  if (error)
    return (
      <section className="simulation-run-panel">
        <p className="simulation-error" role="alert">
          {error}
        </p>
      </section>
    );
  if (!detail)
    return (
      <section className="simulation-run-panel">
        <p className="simulation-muted" role="status">
          Loading run…
        </p>
      </section>
    );
  const { run, events, artifact, suggestion } = detail;
  const pendingReview =
    run.status === "completed" &&
    run.reviewState === "pending" &&
    suggestion?.status === "pending";
  return (
    <section
      className="simulation-run-panel"
      aria-labelledby="enrichment-run-title"
    >
      <Link
        className="simulation-previous-link"
        href={`/library/${run.contentItemId}`}
      >
        Back to Library item
      </Link>
      <div className="simulation-run-heading">
        <div>
          <span className="simulation-demo-badge">{run.harnessName}</span>
          <h1 id="enrichment-run-title">{run.contentTitle}</h1>
          <p className="simulation-muted">
            Library enrichment · {run.agentName} ·{" "}
            {run.model ?? "Model not recorded"} · Run {run.id}
          </p>
          {run.previousRunId && (
            <Link
              className="simulation-previous-link"
              href={`/runs/${run.previousRunId}`}
            >
              Previous attempt
            </Link>
          )}
        </div>
        <span
          className={`simulation-status simulation-status-${run.status}`}
          role="status"
        >
          {runStatusLabel(run.status, run.reviewState)}
        </span>
      </div>
      <div className="simulation-run-card">
        <h2>Goal</h2>
        <p>{run.goal}</p>
        <p className="simulation-muted">
          Started {run.startedAt ? formatDate(run.startedAt) : "Not started"} ·
          Created {formatDate(run.createdAt)}
        </p>
      </div>
      {run.error && (
        <p className="simulation-notice" role="status">
          {run.error}
        </p>
      )}
      {suggestion && (
        <div
          className="simulation-run-card"
          aria-labelledby="enrichment-proposal-title"
        >
          <h2 id="enrichment-proposal-title">Proposed metadata changes</h2>
          <p className="simulation-muted">
            Status: <strong>{suggestion.status}</strong> · version{" "}
            {suggestion.version}
          </p>
          {suggestion.structured?.tags?.length ? (
            <p>
              New tag suggestions:{" "}
              {suggestion.structured.tags.map((tag) => tag.label).join(", ")}
            </p>
          ) : (
            <p className="simulation-muted">No new tags proposed.</p>
          )}
          {suggestion.structured?.projects?.length ? (
            <p>
              Suggested project links: {suggestion.structured.projects.length}
            </p>
          ) : (
            <p className="simulation-muted">No new project links proposed.</p>
          )}
          <p className="simulation-muted">
            Existing metadata remains unchanged until the Library reviewer
            applies the suggestion.
          </p>
        </div>
      )}
      {run.error && (
        <div className="simulation-run-card">
          <h2>Recovery</h2>
          <p>
            Retry the enrichment from the original Library item after checking
            the worker and source version.
          </p>
          <Link
            className="secondary-button"
            href={`/library/${run.contentItemId}#suggestions`}
          >
            Retry from Library item
          </Link>
        </div>
      )}
      {pendingReview && (
        <div className="simulation-run-card">
          <h2>Library suggestion review</h2>
          <p>This enrichment is ready for a human decision in the Library.</p>
          <Link
            className="primary-button"
            href={`/library/${run.contentItemId}#suggestions`}
          >
            Review suggestion
          </Link>
        </div>
      )}
      <div className="simulation-run-card">
        <h2>Execution events</h2>
        {events.length ? (
          <ol className="simulation-events" aria-live="polite">
            {events.map((event) => (
              <li key={event.sequence}>
                <span>{event.type.replaceAll("_", " ")}</span>
                <time dateTime={event.createdAt}>
                  {formatDate(event.createdAt)}
                </time>
              </li>
            ))}
          </ol>
        ) : (
          <p className="simulation-muted">No events recorded yet.</p>
        )}
      </div>
      <div className="simulation-run-card">
        <h2>Generated result</h2>
        {artifact ? (
          <>
            <p className="simulation-muted">
              Saved {formatDate(artifact.createdAt)} · checksum{" "}
              <code>{artifact.checksum}</code>
            </p>
            <pre className="simulation-artifact">{artifact.body}</pre>
          </>
        ) : (
          <p className="simulation-muted">No artifact was saved.</p>
        )}
      </div>
      <p className="simulation-muted">
        This view is read-only. Library changes require the explicit review
        action on the linked item.
      </p>
    </section>
  );
}
