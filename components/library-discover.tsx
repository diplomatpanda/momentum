"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

type DiscoverItem = {
  id: string;
  title: string;
  kind: string;
  body: string;
  originalUrl: string | null;
  userComment: string | null;
  previewExcerpt: string | null;
  reason: "linked" | "recent";
};

export function LibraryDiscover() {
  const router = useRouter();
  const [item, setItem] = useState<DiscoverItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setMessage(null);
    try {
      const response = await fetch("/api/library/discover", {
        cache: "no-store",
      });
      if (!response.ok) throw new Error();
      setItem(((await response.json()) as { item: DiscoverItem | null }).item);
    } catch {
      setMessage("Discover is unavailable. Try again in a moment.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, []);

  async function action(name: "archive" | "quest" | "kept" | "skipped") {
    if (!item || pending) return;
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch("/api/library/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ itemId: item.id, action: name }),
      });
      const result = (await response.json()) as {
        item: DiscoverItem | null;
        quest?: { id: string };
        error?: string;
      };
      if (!response.ok)
        throw new Error(result.error ?? "That action could not be saved.");
      setItem(result.item);
      if (result.quest)
        router.push(`/quests/${encodeURIComponent(result.quest.id)}`);
      else router.refresh();
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "That action could not be saved.",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="discover-card" aria-labelledby="discover-title">
      <div>
        <h2 id="discover-title">Suggested item</h2>
        {loading ? (
          <p role="status">Finding a saved source…</p>
        ) : item ? (
          <>
            <p className="item-kind">
              {item.reason === "linked"
                ? "Linked to your current project"
                : "Recently captured"}
            </p>
            <h3>{item.title}</h3>
            <p>
              {(item.userComment || item.previewExcerpt || item.body).slice(
                0,
                800,
              )}
            </p>
            <div className="discover-actions">
              <Link
                className="secondary-button"
                href={`/library/${encodeURIComponent(item.id)}`}
              >
                Explore
              </Link>
              <button
                className="secondary-button"
                type="button"
                onClick={() => void action("kept")}
                disabled={pending}
              >
                Keep
              </button>
              <button
                className="secondary-button"
                type="button"
                onClick={() => void action("skipped")}
                disabled={pending}
              >
                Skip 7 days
              </button>
              <button
                className="secondary-button"
                type="button"
                onClick={() => void action("archive")}
                disabled={pending}
              >
                Archive
              </button>
              <button
                className="secondary-button"
                type="button"
                onClick={() => void action("quest")}
                disabled={pending}
              >
                Make quest
              </button>
            </div>
          </>
        ) : (
          <p>
            No suggestions yet. Capture a note or link to give Discover a
            thread.
          </p>
        )}
        {message && (
          <p role="alert" className="form-note">
            {message}
          </p>
        )}
      </div>
    </section>
  );
}
