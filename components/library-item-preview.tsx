"use client";

import { useState } from "react";
import { LinkifiedText } from "./linkified-text";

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
  const [previousPreview, setPreviousPreview] =
    useState<LibraryItemPreviewData | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(() => {
    if (typeof window === "undefined") return true;
    try {
      return (
        window.localStorage.getItem(`momentum:preview-expanded:${itemId}`) !==
        "false"
      );
    } catch {
      return true;
    }
  });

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
      if (body.preview !== undefined) {
        setPreviousPreview(preview);
        setPreview(body.preview);
      }
      if (!response.ok)
        setMessage(body.error ?? "Preview could not be refreshed.");
    } catch {
      setMessage("Preview could not be refreshed.");
    } finally {
      setLoading(false);
    }
  }

  function setExpandedPreference(value: boolean) {
    setExpanded(value);
    try {
      window.localStorage.setItem(
        `momentum:preview-expanded:${itemId}`,
        String(value),
      );
    } catch {
      /* optional preference */
    }
  }

  async function copySource() {
    try {
      await navigator.clipboard.writeText(sourceUrl);
      setMessage("Original URL copied.");
    } catch {
      setMessage("Copy is unavailable. Select the original URL manually.");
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
      <div className="library-preview-meta">
        <button
          type="button"
          className="link-button"
          onClick={() => setExpandedPreference(!expanded)}
          aria-expanded={expanded}
        >
          {expanded ? "Collapse preview" : "Expand preview"}
        </button>
        <button
          type="button"
          className="link-button"
          onClick={() => void copySource()}
        >
          Copy original URL
        </button>
      </div>
      {loading && <p role="status">Updating preview…</p>}
      {expanded && preview?.fetchedAt ? (
        <div className="library-preview-content">
          {preview.title && <h3>{preview.title}</h3>}
          <p>
            <LinkifiedText
              text={
                preview.excerpt ??
                "The source did not provide a readable excerpt."
              }
            />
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
          {preview.finalUrl && preview.finalUrl !== sourceUrl && (
            <p className="form-note">
              Redirected to the final destination shown above.
            </p>
          )}
          {previousPreview &&
            previousPreview.fetchedAt &&
            (previousPreview.title !== preview.title ||
              previousPreview.excerpt !== preview.excerpt) && (
              <details className="library-preview-diff">
                <summary>Compare with previous preview</summary>
                <p>
                  <strong>Previous title:</strong>{" "}
                  {previousPreview.title || "(none)"}
                </p>
                <p>
                  <LinkifiedText
                    text={previousPreview.excerpt || "No previous excerpt."}
                  />
                </p>
              </details>
            )}
        </div>
      ) : preview?.fetchedAt && !expanded ? (
        <p className="form-note">
          Preview collapsed. Expand preview to read the saved excerpt.
        </p>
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
            : preview.errorCode === "unsupported"
              ? "This source is not supported for previews. Open the original URL or copy it for another browser."
              : "The source preview could not be fetched. Retry when the source is available."}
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
