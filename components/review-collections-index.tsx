"use client";

import Link from "next/link";
import { useState } from "react";
import type { FormEvent } from "react";
import type { ReviewCollectionSummary } from "../lib/collections";

export function ReviewCollectionsIndex({
  initial,
}: {
  initial: ReviewCollectionSummary[];
}) {
  const [collections, setCollections] = useState(initial);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/collections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: crypto.randomUUID(), name }),
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.error ?? "Collection could not be created.");
      setCollections((current) => [result.collection, ...current]);
      setName("");
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Collection could not be created.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="collection-index" aria-labelledby="collections-title">
      <div className="screen-heading">
        <div>
          <span className="eyebrow">Manual review</span>
          <h1 id="collections-title">Collections</h1>
          <p className="screen-description">
            Curate canonical Library items without copying their content.
          </p>
        </div>
      </div>
      <form className="collection-create" onSubmit={create}>
        <label htmlFor="collection-name">New collection</label>
        <div>
          <input
            id="collection-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={200}
            placeholder="e.g. Read this week"
          />
          <button
            type="submit"
            className="button button-primary"
            disabled={busy || !name.trim()}
          >
            Create collection
          </button>
        </div>
      </form>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {collections.length ? (
        <ul className="collection-index-list">
          {collections.map((collection) => (
            <li key={collection.id}>
              <Link href={`/collections/${collection.id}`}>
                <strong>{collection.name}</strong>
                <span>
                  {collection.status} · updated{" "}
                  {new Date(collection.updatedAt).toLocaleString()}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className="empty-note">
          <strong>No collections yet</strong>
          <span>
            Create one to review saved Library items in a deliberate order.
          </span>
        </div>
      )}
    </section>
  );
}
