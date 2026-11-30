"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

type EventRow = {
  id: string;
  eventKind: string;
  href?: string;
  subjectType: string;
  subjectId: string | null;
  summary: string;
  occurredAt: string;
};

export function ActivityLedger() {
  const [events, setEvents] = useState<EventRow[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    void fetch("/api/product-workflows/activity", { cache: "no-store" })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error);
        setEvents(body.events ?? []);
      })
      .catch((cause) =>
        setError(
          cause instanceof Error ? cause.message : "Activity unavailable.",
        ),
      );
  }, []);
  return (
    <main className="product-workflow-shell">
      <div className="product-workflow-heading">
        <div>
          <p className="eyebrow">Momentum workflow</p>
          <h1>Activity ledger</h1>
          <p>
            One chronological, local record of workflow decisions and their
            affected records.
          </p>
        </div>
        <Link className="quiet-link" href="/">
          Back to Hideout
        </Link>
      </div>
      {error && (
        <div className="workflow-alert" role="alert">
          {error}
        </div>
      )}
      <section className="workflow-card">
        <h2>Recent activity</h2>
        {events.length ? (
          <ol className="activity-list">
            {events.map((event) => (
              <li key={event.id}>
                <time dateTime={event.occurredAt}>
                  {new Date(event.occurredAt).toLocaleString()}
                </time>
                <div>
                  <strong>
                    {event.href ? (
                      <Link href={event.href}>{event.summary}</Link>
                    ) : (
                      event.summary
                    )}
                  </strong>
                  <span>
                    {event.eventKind} · {event.subjectType}
                    {event.subjectId ? ` · ${event.subjectId.slice(0, 8)}` : ""}
                  </span>
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <p className="workflow-muted">
            No activity has been recorded yet. Workflow changes will appear
            here.
          </p>
        )}
      </section>
    </main>
  );
}
