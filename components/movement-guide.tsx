"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { createBrowserRequestId } from "../lib/browser-request-id";

type RequestRow = {
  id: string;
  requestId: string;
  question: string;
  createdAt: string;
  runId: string | null;
  status: string | null;
  reviewState: string | null;
};
type Source = {
  kind: "library" | "project_checkpoint";
  id: string;
  version: number;
  title: string;
  body: string;
  checksum: string;
};
type Preflight = {
  fingerprint: string;
  question: string;
  destination: { name: string; available: boolean; reason?: string };
  sources: Source[];
  unresolved: unknown[];
  limits: { estimatedBytes: number; maxBytes: number };
  scope: unknown;
};

export function MovementGuide({
  initialRequests,
  selectedRequestId,
}: {
  initialRequests: RequestRow[];
  selectedRequestId?: string;
}) {
  const [question, setQuestion] = useState("");
  const [sourceText, setSourceText] = useState("");
  const [preflight, setPreflight] = useState<Preflight | null>(null);
  const [requests, setRequests] = useState(initialRequests);
  const [notice, setNotice] = useState<string | null>(null);
  const router = useRouter();
  const [requestId] = useState(createBrowserRequestId);
  const selectedRequest = selectedRequestId
    ? requests.find(
        (entry) =>
          entry.id === selectedRequestId ||
          entry.requestId === selectedRequestId,
      )
    : undefined;
  async function preview() {
    const sources = sourceText.trim()
      ? sourceText.split(",").map((value) => {
          const id = value.trim();
          return id.startsWith("project:")
            ? {
                kind: "project_checkpoint" as const,
                id: id.slice("project:".length),
              }
            : { kind: "library" as const, id };
        })
      : [];
    const response = await fetch("/api/movement/guide/preflight", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestId, question, sources }),
    });
    const body = await response.json();
    if (!response.ok) {
      setNotice(body.error ?? "Movement is unavailable.");
      return;
    }
    setPreflight(body.preflight);
    setNotice(null);
  }
  async function submit() {
    if (!preflight) return;
    const response = await fetch("/api/movement/guide", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        requestId,
        question,
        sources: preflight.sources.map((source) => ({
          kind: source.kind,
          id: source.id,
          version: source.version,
          checksum: source.checksum,
        })),
        preflightFingerprint: preflight.fingerprint,
      }),
    });
    const body = await response.json();
    if (!response.ok) {
      setNotice(body.error ?? "Movement could not start.");
      return;
    }
    setRequests((current) => [
      {
        id: body.request.id,
        requestId,
        question,
        createdAt: new Date().toISOString(),
        runId: body.run.id,
        status: "queued",
        reviewState: null,
      },
      ...current.filter((entry) => entry.requestId !== requestId),
    ]);
    router.push(`/runs/${body.run.id}`);
  }
  return (
    <div className="movement-layout">
      <section className="panel movement-form">
        <label htmlFor="movement-question">Question</label>
        <textarea
          id="movement-question"
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          placeholder="Where did the garden plan stop?"
        />
        <label htmlFor="movement-sources">
          Selected Library IDs (optional)
        </label>
        <input
          id="movement-sources"
          value={sourceText}
          onChange={(event) => setSourceText(event.target.value)}
          placeholder="Paste saved item IDs separated by commas"
        />
        <p className="form-note">
          Only selected, active records are sent. Project checkpoints can be
          selected from the API in this first slice.
        </p>
        <button
          className="primary-button"
          type="button"
          onClick={preview}
          disabled={!question.trim()}
        >
          Review scope
        </button>
        {notice && (
          <p className="empty-note" role="alert">
            {notice}
          </p>
        )}
        {preflight && (
          <div className="movement-preflight" aria-live="polite">
            <h2>Scope preview</h2>
            <p>
              <strong>Destination:</strong> {preflight.destination.name} ·{" "}
              {preflight.destination.available
                ? "Available"
                : preflight.destination.reason}
            </p>
            <p>
              <strong>Evidence:</strong> {preflight.sources.length} selected ·{" "}
              {preflight.unresolved.length} unresolved
            </p>
            {preflight.sources.map((source) => (
              <div
                className="movement-source"
                key={`${source.kind}:${source.id}`}
              >
                <strong>
                  {source.title} · v{source.version}
                </strong>
                <span>{source.body}</span>
              </div>
            ))}
            <button
              className="primary-button"
              type="button"
              onClick={submit}
              disabled={
                !preflight.destination.available ||
                preflight.unresolved.length > 0
              }
            >
              Send to MockAdapter
            </button>
          </div>
        )}
      </section>
      <aside className="panel movement-history">
        <h2>Request history</h2>
        {selectedRequest && (
          <div className="movement-selected" aria-live="polite">
            <strong>Selected request</strong>
            <span>{selectedRequest.question}</span>
            <span>{selectedRequest.status ?? "Saved"}</span>
            {selectedRequest.runId && (
              <Link
                className="secondary-button"
                href={`/runs/${selectedRequest.runId}`}
              >
                Open result
              </Link>
            )}
          </div>
        )}
        {requests.length ? (
          <ul>
            {requests.map((entry) => (
              <li key={entry.id}>
                <Link href={entry.runId ? `/runs/${entry.runId}` : "/movement"}>
                  {entry.question}
                </Link>
                <span>{entry.status ?? "Saved"}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p>No Movement questions yet.</p>
        )}
      </aside>
    </div>
  );
}
