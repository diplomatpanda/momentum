"use client";

import Link from "next/link";
import { useLayoutEffect, useRef, useState } from "react";
import { notifyLibraryCardsChanged } from "../../lib/library-cards";
import styles from "./scratch.module.css";

type ScratchItem = {
  id: string;
  title: string;
  context: string | null;
  version: number;
};

const actions = {
  task: "Task",
  note: "Note",
  review: "Review",
  delete: "Delete",
} as const;
type Action = keyof typeof actions;
type Receipt = {
  action: Action;
  id: string;
  archivedVersion?: number;
};

function destination({ action, id }: Receipt) {
  const key = encodeURIComponent(id);
  if (action === "task") return `/tasks/${key}`;
  if (action === "review") return `/movement/review?item=${key}`;
  return `/library/${key}`;
}

export function ScratchItems({ items }: { items: ScratchItem[] }) {
  const busy = useRef(new Set<string>());
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [removed, setRemoved] = useState<Record<string, number>>({});
  const [versions, setVersions] = useState<Record<string, number>>({});
  const [latest, setLatest] = useState<Receipt | null>(null);
  const [query, setQuery] = useState("");
  const link = useRef<HTMLAnchorElement>(null);
  const removedFocus = useRef<HTMLElement | null>(null);

  const currentItems = items.map((item) => ({
    ...item,
    version: versions[item.id] ?? item.version,
  }));
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visible = currentItems.filter((item) => {
    if (removed[item.id] === item.version) return false;
    if (!normalizedQuery) return true;
    return `${item.title}\n${item.context ?? ""}`
      .toLocaleLowerCase()
      .includes(normalizedQuery);
  });

  useLayoutEffect(() => {
    if (removedFocus.current && document.activeElement === document.body)
      link.current?.focus();
    removedFocus.current = null;
  }, [removed]);

  async function update(
    item: ScratchItem,
    action: Action,
    control: HTMLButtonElement,
  ) {
    if (busy.current.has(item.id)) return;
    busy.current.add(item.id);
    setPending((current) => ({ ...current, [item.id]: true }));
    setErrors((current) => ({ ...current, [item.id]: "" }));
    try {
      const deleting = action === "delete";
      const response = await fetch(
        `/api/library/${item.id}${deleting ? "" : "/scratch"}`,
        {
          method: deleting ? "DELETE" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            deleting
              ? { version: item.version }
              : { target: action, version: item.version },
          ),
        },
      );
      const result = await response.json().catch(() => null);
      const id = deleting
        ? result?.item?.id
        : result?.target === action && result.id;
      if (!response.ok || typeof id !== "string")
        throw new Error(result?.error || "Could not update this Scratch item.");

      if (control.closest("li")?.contains(document.activeElement))
        removedFocus.current = control;
      const archivedVersion = deleting ? result?.item?.version : undefined;
      if (typeof archivedVersion === "number")
        setVersions((current) => ({ ...current, [item.id]: archivedVersion }));
      setRemoved((current) => ({
        ...current,
        [item.id]: archivedVersion ?? item.version,
      }));
      setLatest({ action, id, archivedVersion });
      notifyLibraryCardsChanged();
    } catch (failure) {
      setErrors((current) => ({
        ...current,
        [item.id]:
          failure instanceof Error
            ? failure.message
            : "Could not update this Scratch item. Try again.",
      }));
    } finally {
      busy.current.delete(item.id);
      setPending((current) => {
        const next = { ...current };
        delete next[item.id];
        return next;
      });
    }
  }

  async function undoDelete() {
    if (
      !latest ||
      latest.action !== "delete" ||
      latest.archivedVersion === undefined
    )
      return;
    try {
      const response = await fetch(`/api/library/${latest.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          version: latest.archivedVersion,
          status: "active",
        }),
      });
      const result = await response.json().catch(() => null);
      const restored = result?.item;
      if (!response.ok || typeof restored?.id !== "string")
        throw new Error(
          result?.error || "Could not restore this Scratch item.",
        );
      setVersions((current) => ({
        ...current,
        [restored.id]: restored.version,
      }));
      setRemoved((current) => {
        const next = { ...current };
        delete next[restored.id];
        return next;
      });
      setLatest(null);
      notifyLibraryCardsChanged();
    } catch (failure) {
      setErrors((current) => ({
        ...current,
        [latest.id]:
          failure instanceof Error
            ? failure.message
            : "Could not restore this Scratch item. Try again.",
      }));
    }
  }

  return (
    <section className={styles.scratch} aria-label="Scratch items">
      <label className={styles.search}>
        <span>Search Scratch</span>
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          placeholder="Search titles and context"
        />
      </label>
      <p className={styles.count} aria-live="polite">
        {visible.length} {visible.length === 1 ? "item" : "items"}
        {normalizedQuery ? ` matching “${query.trim()}”` : ""}
      </p>
      <div role="status" className={latest ? styles.receipt : undefined}>
        {latest && (
          <>
            <span>
              Moved to{" "}
              {latest.action === "delete" ? "Archived" : actions[latest.action]}
              .
            </span>{" "}
            <Link ref={link} href={destination(latest)}>
              Open{" "}
              {latest.action === "delete" ? "archived item" : latest.action}
            </Link>
            {latest.action === "delete" && (
              <button
                type="button"
                className="toast-undo"
                onClick={() => void undoDelete()}
              >
                Undo
              </button>
            )}
          </>
        )}
      </div>
      {visible.length ? (
        <ul className={styles.list} role="list">
          {visible.map((item) => (
            <li key={item.id} id={`scratch-${item.id}`} className={styles.item}>
              <Link
                id={`scratch-title-${item.id}`}
                href={`/library/${item.id}`}
              >
                {item.title}
              </Link>
              {item.context && <p>{item.context}</p>}
              <div
                className={styles.actions}
                role="group"
                aria-labelledby={`scratch-title-${item.id}`}
                aria-busy={Boolean(pending[item.id])}
              >
                {(Object.keys(actions) as Action[]).map((action) => (
                  <button
                    key={action}
                    type="button"
                    className="secondary-button"
                    aria-disabled={Boolean(pending[item.id])}
                    onClick={(event) =>
                      void update(item, action, event.currentTarget)
                    }
                  >
                    {actions[action]}
                  </button>
                ))}
              </div>
              {errors[item.id] && <p role="alert">{errors[item.id]}</p>}
            </li>
          ))}
        </ul>
      ) : (
        <p>No items yet. Use Capture to add one.</p>
      )}
    </section>
  );
}
