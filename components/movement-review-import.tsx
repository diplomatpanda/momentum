"use client";

import Link from "next/link";
import { createBrowserRequestId } from "../lib/browser-request-id";
import { useState, type FormEvent } from "react";

type Original = { id: string; path: string };

type Preview = {
  source: Original & { checksum: string; version: number };
  entries: {
    occurrenceKey: string;
    rawText: string;
    checked: boolean;
    unresolvedReference: boolean;
  }[];
};

async function readResponse<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => null);
  if (!response.ok || !data)
    throw new Error(
      data?.error ?? "The review request could not be completed.",
    );
  return data as T;
}

export function MovementReviewImport({
  onImported,
}: {
  onImported: () => void | Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<{
    items: Original[];
    page: number;
    hasNext: boolean;
  } | null>(null);
  const [searched, setSearched] = useState("");
  const [reviewed, setReviewed] = useState<{
    preview: Preview;
    requestId: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function search(name: string, page = 1) {
    setBusy(true);
    setMessage("");
    setError("");
    setReviewed(null);
    try {
      const params = new URLSearchParams({ q: name, page: String(page) });
      const data = await readResponse<{
        available: boolean;
        items: Original[];
        page: number;
        hasNext: boolean;
      }>(await fetch("/api/library/vault?" + params));
      if (!data.available)
        throw new Error("Obsidian originals are unavailable.");
      setSearched(name);
      setResults({
        ...data,
        items: data.items.filter(({ path }) => /\.(md|markdown)$/i.test(path)),
      });
    } catch (failure) {
      setResults(null);
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function previewSource(id: string) {
    setBusy(true);
    setMessage("");
    setError("");
    setReviewed(null);
    try {
      const params = new URLSearchParams({ sourceId: id });
      const preview = await readResponse<Preview>(
        await fetch("/api/movement/review/source/preview?" + params),
      );
      setReviewed({ preview, requestId: createBrowserRequestId() });
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function copyList() {
    if (!reviewed) return;
    setBusy(true);
    setError("");
    const { source, entries } = reviewed.preview;
    try {
      await readResponse(
        await fetch("/api/movement/review", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            requestId: reviewed.requestId,
            sourceId: source.id,
            sourceChecksum: source.checksum,
            sourceVersion: source.version,
          }),
        }),
      );
      setReviewed(null);
      setMessage(
        entries.length === 1
          ? "The list is in Movement Review with one entry."
          : `The list is in Movement Review with ${entries.length} entries.`,
      );
      await onImported();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = query.trim();
    if (name && !busy) void search(name);
  }

  const preview = reviewed?.preview;
  const resolved =
    preview?.entries.filter(({ checked }) => checked).length ?? 0;

  return (
    <details className="panel movement-review-import">
      <summary>Copy an Obsidian list</summary>
      <p>
        Search for the note by name, then preview the entries in their original
        order.
      </p>
      <form className="movement-review-import-search" onSubmit={submitSearch}>
        <label htmlFor="movement-review-source-name">Obsidian note name</label>
        <input
          id="movement-review-source-name"
          type="search"
          maxLength={200}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          required
        />
        <button className="secondary-button" type="submit" disabled={busy}>
          Find note
        </button>
      </form>
      {results && (
        <>
          {results.items.length ? (
            <ul className="movement-review-import-results">
              {results.items.map((item) => (
                <li key={item.id}>
                  <button
                    className="secondary-button"
                    type="button"
                    disabled={busy}
                    onClick={() => void previewSource(item.id)}
                  >
                    {item.path}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p>No Markdown notes on this results page.</p>
          )}
          {(results.page > 1 || results.hasNext) && (
            <div className="movement-review-actions">
              <button
                className="secondary-button"
                type="button"
                disabled={busy || results.page === 1}
                onClick={() => void search(searched, results.page - 1)}
              >
                Previous results
              </button>
              <button
                className="secondary-button"
                type="button"
                disabled={busy || !results.hasNext}
                onClick={() => void search(searched, results.page + 1)}
              >
                More results
              </button>
            </div>
          )}
        </>
      )}
      {preview && (
        <section
          className="movement-review-import-preview"
          aria-labelledby="movement-review-import-title"
        >
          <h2 id="movement-review-import-title">List preview</h2>
          <p className="movement-review-body">{preview.source.path}</p>
          {preview.entries.length > 0 ? (
            <>
              <p>
                {preview.entries.length - resolved} pending · {resolved} already
                checked
              </p>
              <ol
                aria-label="Entries in original order"
                className="movement-review-import-results"
              >
                {preview.entries.map((entry) => (
                  <li key={entry.occurrenceKey}>
                    <div>{entry.rawText}</div>
                    <small>
                      {entry.checked ? "Resolved" : "Pending"}
                      {entry.unresolvedReference
                        ? " · Reference needs review"
                        : ""}
                    </small>
                  </li>
                ))}
              </ol>
              <p>The original note stays in Obsidian.</p>
              <button
                className="primary-button"
                type="button"
                disabled={busy}
                onClick={() => void copyList()}
              >
                Copy this list
              </button>
            </>
          ) : (
            <p>This note has no written list entries to copy.</p>
          )}
        </section>
      )}
      {busy && <p role="status">Working…</p>}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
      <Link href="/library/vault">Browse Obsidian originals</Link>
    </details>
  );
}
