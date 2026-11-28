"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { WeeklyWorkContext } from "../lib/weekly-context";

export function WeeklyContext({
  kind,
  id,
}: {
  kind: "task" | "quest";
  id: string;
}) {
  const [context, setContext] = useState<WeeklyWorkContext | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/hideout/context?kind=${kind}&id=${id}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Context unavailable");
        const result: WeeklyWorkContext = await response.json();
        if (!controller.signal.aborted) setContext(result);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [kind, id, attempt]);
  if (error)
    return (
      <p role="status">
        Couldn’t load linked context.{" "}
        <button
          type="button"
          onClick={() => {
            setError(false);
            setAttempt(attempt + 1);
          }}
        >
          Retry
        </button>
      </p>
    );
  if (!context) return null;
  const ancestors = context.projects.slice(0, -1);
  return (
    <>
      {(context.area || ancestors.length > 0) && (
        <p className="hideout-card-links" aria-label="Project path">
          {context.area && (
            <Link href={`/quests/areas/${context.area.id}`}>
              {context.area.name}
            </Link>
          )}
          {ancestors.map((p) => (
            <Link key={p.id} href={`/quests/projects/${p.id}`}>
              {p.name}
            </Link>
          ))}
        </p>
      )}
      {context.notes.length > 0 && (
        <div>
          <strong>Linked notes</strong>
          <ul>
            {context.notes.map((note) => (
              <li key={note.id}>
                <Link href={`/library/${note.id}`}>{note.title}</Link>
                {note.source && " · Source"}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
