"use client";

import { useState } from "react";

export type LibraryItemPreviewData = {
  itemId: string;
  sourceUrl: string;
  finalUrl: string | null;
  title: string | null;
  excerpt: string | null;
  status: "pending" | "ready" | "failed";
  errorCode: string | null;
  fetchedAt: string | Date | null;
};

export function LibraryItemPreview({
  itemId,
  sourceUrl,
  initialPreview,
  editable,
}: {
  itemId: string;
  sourceUrl: string;
  initialPreview: LibraryItemPreviewData | null;
  editable: boolean;
}) {
  const [preview, setPreview] = useState(initialPreview);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function change(method: "POST" | "DELETE") {
    setLoading(true);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/library/${encodeURIComponent(itemId)}/preview`,
        {
          method,
          headers: { "Content-Type": "application/json" },
          body: "{}",
        },
      );
      const body = (await response.json()) as {
        preview?: LibraryItemPreviewData | null;
        error?: string;
      };
      if (body.preview !== undefined) setPreview(body.preview);
      if (!response.ok)
        setMessage(body.error ?? "Preview could not be refreshed.");
    } catch {
      setMessage("Preview could not be refreshed.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section
      className="panel library-preview"
      aria-labelledby="library-preview-title"
    >
      <div className="section-title">
        <h2 id="library-preview-title">Source preview</h2>
        {editable && (
          <div className="preview-actions">
            <button
              className="secondary-button"
              type="button"
              onClick={() => void change("POST")}
              disabled={loading}
            >
              {preview?.fetchedAt ? "Refresh preview" : "Fetch preview"}
            </button>
            {preview && (
              <button
                className="secondary-button"
                type="button"
                onClick={() => void change("DELETE")}
                disabled={loading}
              >
                Remove preview
              </button>
            )}
          </div>
        )}
      </div>
      {loading && <p role="status">Updating preview…</p>}
      {preview?.fetchedAt ? (
        <div className="library-preview-content">
          {preview.title && <h3>{preview.title}</h3>}
          <p>
            {preview.excerpt ??
              "The source did not provide a readable excerpt."}
          </p>
          <a
            href={preview.finalUrl ?? sourceUrl}
            target="_blank"
            rel="noreferrer"
          >
            Open the original source
          </a>
          <p className="form-note">
            Last fetched{" "}
            <time dateTime={new Date(preview.fetchedAt).toISOString()}>
              {new Date(preview.fetchedAt).toISOString().slice(0, 10)}
            </time>
          </p>
        </div>
      ) : (
        <p className="form-note">
          No preview is stored yet. Momentum only fetches approved HTTPS
          sources.
        </p>
      )}
      {preview?.status === "failed" && !message && (
        <p className="form-note" role="alert">
          {preview.fetchedAt
            ? "The preview could not be refreshed. Showing the last saved excerpt."
            : "The source preview is unavailable."}
        </p>
      )}
      {message && (
        <p className="form-note" role="alert">
          {message}
        </p>
      )}
    </section>
  );
}
