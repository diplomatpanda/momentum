"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { createBrowserRequestId } from "../lib/browser-request-id";
import type { HideoutConnectionSuggestion } from "../lib/hideout";

export function ConnectionSuggestion({
  suggestion,
}: {
  suggestion: HideoutConnectionSuggestion;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const openEvidence =
    suggestion.evidence.find((evidence) => evidence.kind === "library") ??
    suggestion.evidence[0];

  async function decide(decision: "kept" | "snoozed" | "dismissed") {
    if (pending) return;
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch("/api/hideout/relevance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          signalId: suggestion.id,
          decision,
          evidenceFingerprint: suggestion.evidenceFingerprint,
          sourceItemId: suggestion.sourceItemId,
          sourceItemVersion: suggestion.sourceItemVersion,
          requestId: createBrowserRequestId(),
        }),
      });
      const result = (await response.json()) as { error?: string };
      if (!response.ok)
        throw new Error(result.error ?? "Decision could not be saved.");
      setPending(false);
      router.refresh();
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Decision could not be saved.",
      );
      setPending(false);
    }
  }

  return (
    <section
      className="panel connection-suggestion"
      aria-labelledby="connection-suggestion-title"
    >
      <p className="eyebrow">Timely connection</p>
      <h2 id="connection-suggestion-title">A saved source may help</h2>
      <h3>{suggestion.title}</h3>
      <p>{suggestion.explanation}</p>
      <p className="tiny-note">Based on these saved records:</p>
      <ul className="connection-evidence">
        {suggestion.evidence.map((evidence) => (
          <li key={`${evidence.kind}:${evidence.id}`}>
            <Link href={evidence.href}>{evidence.label}</Link>
          </li>
        ))}
      </ul>
      <div className="connection-actions">
        <Link className="primary-button" href={openEvidence.href}>
          Open
        </Link>
        <button
          className="secondary-button"
          type="button"
          disabled={pending}
          onClick={() => void decide("kept")}
        >
          Keep
        </button>
        <button
          className="secondary-button"
          type="button"
          disabled={pending}
          onClick={() => void decide("snoozed")}
        >
          Snooze
        </button>
        <button
          className="secondary-button"
          type="button"
          disabled={pending}
          onClick={() => void decide("dismissed")}
        >
          Dismiss
        </button>
      </div>
      {message && (
        <p className="form-note" role="alert">
          {message}
        </p>
      )}
    </section>
  );
}
