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

const targets = { task: "Task", note: "Note", review: "Review" } as const;
type Target = keyof typeof targets;
type Conversion = { target: Target; id: string };

function destination({ target, id }: Conversion) {
  const key = encodeURIComponent(id);
  if (target === "task") return `/tasks/${key}`;
  if (target === "review") return `/movement/review?item=${key}`;
  return `/library/${key}`;
}

export function ScratchItems({ items }: { items: ScratchItem[] }) {
  const busy = useRef(new Set<string>());
  const [pending, setPending] = useState<Record<string, Target>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [converted, setConverted] = useState<Record<string, number>>({});
  const [latest, setLatest] = useState<Conversion | null>(null);
  const link = useRef<HTMLAnchorElement>(null);
  const removedFocus = useRef<HTMLElement | null>(null);

  const visible = items.filter((item) => converted[item.id] !== item.version);

  useLayoutEffect(() => {
    if (removedFocus.current && document.activeElement === document.body)
      link.current?.focus();
    removedFocus.current = null;
  }, [converted]);

  async function convert(
    item: ScratchItem,
    target: Target,
    control: HTMLButtonElement,
  ) {
    if (busy.current.has(item.id)) return;
    busy.current.add(item.id);
    setPending((current) => ({ ...current, [item.id]: target }));
    setErrors((current) => ({ ...current, [item.id]: "" }));
    try {
      const response = await fetch(`/api/library/${item.id}/scratch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target, version: item.version }),
      });
      const result = await response.json().catch(() => null);
      if (
        !response.ok ||
        !result ||
        result.target !== target ||
        typeof result.id !== "string"
      )
        throw new Error(
          result?.error || "Could not convert this Scratch item.",
        );

      const conversion = { target, id: result.id } satisfies Conversion;
      if (control.closest("li")?.contains(document.activeElement))
        removedFocus.current = control;
      setConverted((current) => ({ ...current, [item.id]: item.version }));
      setLatest(conversion);
      notifyLibraryCardsChanged();
    } catch (failure) {
      setErrors((current) => ({
        ...current,
        [item.id]:
          failure instanceof Error
            ? failure.message
            : "Conversion failed. Try again.",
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

  return (
    <section className={styles.scratch} aria-label="Scratch items">
      <div role="status" className={latest ? styles.receipt : undefined}>
        {latest && (
          <>
            <span>Moved to {targets[latest.target]}.</span>{" "}
            <Link ref={link} href={destination(latest)}>
              Open {latest.target}
            </Link>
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
              >
                {(Object.keys(targets) as Target[]).map((target) => (
                  <button
                    key={target}
                    type="button"
                    className="secondary-button"
                    aria-disabled={Boolean(pending[item.id])}
                    onClick={(event) =>
                      void convert(item, target, event.currentTarget)
                    }
                  >
                    {pending[item.id] === target ? "Moving…" : targets[target]}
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
