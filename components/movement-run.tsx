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
  workerAvailable: boolean;
  mode?: "guide" | "briefing" | "coordinator";
  stale?: boolean;
};

export function MovementRun({ runId }: { runId: string }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const response = await fetch(`/api/runs/${runId}`, {
          cache: "no-store",
        });
        if (!response.ok) throw new Error("Movement run unavailable.");
        if (active) setDetail(await response.json());
      } catch (reason) {
        if (active)
          setError(
            reason instanceof Error
              ? reason.message
              : "Movement run unavailable.",
          );
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 2000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [runId]);
  if (error)
    return (
      <section className="library-detail">
        <Link className="back-link" href="/movement">
          ← Back to Movement
        </Link>
        <h1>Movement unavailable</h1>
        <p>{error}</p>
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
      {detail.run.simulated === false && (
        <p className="form-note">
          OpenCode result · provider execution is recorded separately from
          workspace changes.
        </p>
      )}
      {detail.artifact ? (
        <article className="panel movement-artifact">
          <pre>{detail.artifact.body}</pre>
          <small>Checksum · {detail.artifact.checksum}</small>
        </article>
      ) : (
        <p role="status">Waiting for the local MockAdapter…</p>
      )}
      {!!detail.request.sources.length && (
        <section
          className="panel movement-sources"
          aria-labelledby="movement-sources-title"
        >
          <h2 id="movement-sources-title">Selected evidence</h2>
          {detail.request.sources.map((source) => (
            <article key={`${source.kind}:${source.id}`}>
              <strong>
                {source.title} · v{source.version}
              </strong>
              <p>{source.body}</p>
              {source.href && <Link href={source.href}>Open source</Link>}
            </article>
          ))}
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
      {detail.run.status === "completed" &&
        detail.run.reviewState === "pending" &&
        (detail.mode === "coordinator" ||
        detail.run.runKind === "assistant_coordinator" ? (
          <div className="dialog-actions">
            <Link
              className="primary-button"
              href={`/movement?mode=coordinator&runId=${runId}`}
            >
              Review coordinator proposal
            </Link>
          </div>
        ) : (
          <div className="dialog-actions">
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
