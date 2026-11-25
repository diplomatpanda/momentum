"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { createBrowserRequestId } from "../lib/browser-request-id";

export function LibraryReviewEntry({
  itemId,
  review,
  archived,
}: {
  itemId: string;
  review: boolean;
  archived: boolean;
}) {
  const requestId = useRef<string | null>(null);
  const [reviewId, setReviewId] = useState(review ? itemId : null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    setSending(true);
    setError(null);
    requestId.current ??= createBrowserRequestId();
    try {
      const response = await fetch(`/api/library/${itemId}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: requestId.current }),
      });
      const result = (await response.json()) as {
        reviewId?: string;
        error?: string;
      };
      if (!response.ok || !result.reviewId)
        throw new Error(result.error ?? "Could not add this item to Review.");
      setReviewId(result.reviewId);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Review is unavailable.",
      );
    } finally {
      setSending(false);
    }
  }

  if (archived && !review) return null;
  return (
    <div className="library-source-link">
      {reviewId ? (
        <Link
          className="secondary-button"
          href={`/movement/review?item=${reviewId}`}
        >
          Open in Movement Review
        </Link>
      ) : (
        <button
          type="button"
          className="secondary-button"
          disabled={sending}
          onClick={() => void send()}
        >
          {sending ? "Sending…" : "Send to Review"}
        </button>
      )}
      {error && (
        <p role="alert" className="form-note">
          {error}
        </p>
      )}
    </div>
  );
}
