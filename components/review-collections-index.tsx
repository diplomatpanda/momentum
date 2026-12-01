"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { FormEvent } from "react";
import type { ReviewCollectionSummary } from "../lib/collections";

export function ReviewCollectionsIndex({
  initial,
}: {
  initial: ReviewCollectionSummary[];
}) {
  const [collections, setCollections] = useState(initial);
  const [name, setName] = useState("");
  const [statusFilter, setStatusFilter] = useState<
    "all" | "active" | "archived"
  >("all");
  const [sort, setSort] = useState<"recent" | "name">("recent");
  const [query, setQuery] = useState("");
  const [pinned, setPinned] = useState<string[]>(() => {
    if (typeof window === "undefined") return [];
    try {
      const saved = JSON.parse(
        window.localStorage.getItem("momentum:pinned-collections") ?? "[]",
      );
      return Array.isArray(saved)
        ? saved.filter((id): id is string => typeof id === "string")
        : [];
    } catch {
      return [];
    }
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function togglePinned(id: string) {
    setPinned((current) => {
      const next = current.includes(id)
        ? current.filter((value) => value !== id)
        : [id, ...current];
      try {
        window.localStorage.setItem(
          "momentum:pinned-collections",
          JSON.stringify(next),
        );
      } catch {
        /* optional preference */
      }
      return next;
    });
  }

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

  const visibleCollections = useMemo(() => {
    const filtered = collections.filter(
      (collection) =>
        (statusFilter === "all" || collection.status === statusFilter) &&
        (!query.trim() ||
          collection.name
            .toLocaleLowerCase()
            .includes(query.trim().toLocaleLowerCase())),
    );
    return [...filtered].sort((left, right) => {
      const pinOrder =
        Number(pinned.includes(right.id)) - Number(pinned.includes(left.id));
      if (pinOrder) return pinOrder;
      return sort === "name"
        ? left.name.localeCompare(right.name)
        : right.updatedAt.localeCompare(left.updatedAt);
    });
  }, [collections, pinned, query, sort, statusFilter]);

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
      <label
        className="collection-title-search"
        htmlFor="collection-title-search"
      >
        Search collections
        <input
          id="collection-title-search"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Title"
        />
      </label>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div
        className="collection-index-controls"
        aria-label="Collection filters"
      >
        <label>
          Status
          <select
            value={statusFilter}
            onChange={(event) =>
              setStatusFilter(
                event.target.value as "all" | "active" | "archived",
              )
            }
          >
            <option value="all">All collections</option>
            <option value="active">Active</option>
            <option value="archived">Archived</option>
          </select>
        </label>
        <label>
          Sort
          <select
            value={sort}
            onChange={(event) =>
              setSort(event.target.value as "recent" | "name")
            }
          >
            <option value="recent">Recent activity</option>
            <option value="name">Name</option>
          </select>
        </label>
      </div>
      {visibleCollections.length ? (
        <ul className="collection-index-list">
          {visibleCollections.map((collection) => (
            <li key={collection.id}>
              <Link href={`/collections/${collection.id}`}>
                <strong>{collection.name}</strong>
                <span>
                  {collection.status} · {collection.itemCount}{" "}
                  {collection.itemCount === 1 ? "item" : "items"}
                  {collection.archivedItemCount > 0
                    ? ` · ${collection.archivedItemCount} archived`
                    : ""}
                  {` · ${collection.pendingCount} awaiting review`}· updated{" "}
                  {new Date(collection.updatedAt).toLocaleString()}
                </span>
              </Link>
              <div className="collection-index-meta">
                <span className="collection-kind">
                  {collection.kind === "managed"
                    ? "Managed review"
                    : collection.kind === "generated"
                      ? "Rule-generated"
                      : "Manual collection"}
                </span>
                <button
                  type="button"
                  className="link-button"
                  aria-pressed={pinned.includes(collection.id)}
                  onClick={() => togglePinned(collection.id)}
                >
                  {pinned.includes(collection.id) ? "Unpin" : "Pin collection"}
                </button>
              </div>
              {collection.status === "active" && collection.itemCount === 0 && (
                <Link
                  className="collection-first-item-link"
                  href={`/collections/${collection.id}`}
                >
                  Add first item
                </Link>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <div className="empty-note">
          <strong>
            {collections.length
              ? "No matching collections"
              : "No collections yet"}
          </strong>
          <span>
            {collections.length
              ? "Try a different status or sort option."
              : "Create one to review saved Library items in a deliberate order."}
          </span>
        </div>
      )}
    </section>
  );
}
