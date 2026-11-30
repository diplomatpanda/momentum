"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { readableLibraryExcerpt } from "../lib/library-text";
import { SourceQuestForm, type SourceQuestProject } from "./source-quest-form";
import { SuccessToast, useSuccessToast } from "./success-toast";

type DiscoverItem = {
  id: string;
  version: number;
  title: string;
  kind: string;
  body: string;
  originalUrl: string | null;
  userComment: string | null;
  previewExcerpt: string | null;
  reason: "linked" | "recent";
};

type SkippedItem = {
  item: DiscoverItem;
  version: number;
  skippedUntil: string | null;
};

export function LibraryDiscover() {
  const router = useRouter();
  const [item, setItem] = useState<DiscoverItem | null>(null);
  const [projects, setProjects] = useState<SourceQuestProject[]>([]);
  const [questOpener, setQuestOpener] = useState<HTMLElement | null>(null);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<SkippedItem | null>(null);
  const [success, showSuccess] = useSuccessToast();

  async function load() {
    setLoading(true);
    setMessage(null);
    try {
      const response = await fetch("/api/library/discover", {
        cache: "no-store",
      });
      if (!response.ok) throw new Error();
      const result = (await response.json()) as {
        item: DiscoverItem | null;
        projects?: SourceQuestProject[];
      };
      setSkipped(null);
      setItem(result.item);
      setProjects(result.projects ?? []);
      setNeedsRefresh(false);
    } catch {
      setMessage("Discover is unavailable. Try again in a moment.");
    } finally {
      setLoading(false);
    }
  }

  async function undoSkip() {
    if (!skipped || pending) return;
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch("/api/library/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          itemId: skipped.item.id,
          version: skipped.version,
          action: "undo-skipped",
        }),
      });
      const result = (await response.json()) as { error?: string };
      if (!response.ok)
        throw new Error(result.error ?? "Skip could not be undone.");
      setItem(skipped.item);
      setSkipped(null);
      showSuccess("Skip undone.");
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Skip could not be undone.",
      );
    } finally {
      setPending(false);
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, []);

  async function action(name: "archive" | "kept" | "skipped") {
    if (!item || pending) return;
    setPending(true);
    setMessage(null);
    showSuccess(null);
    try {
      const response = await fetch("/api/library/discover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          itemId: item.id,
          version: item.version,
          action: name,
        }),
      });
      const result = (await response.json()) as {
        item: DiscoverItem | null;
        skippedUntil?: string;
        error?: string;
      };
      if (!response.ok) {
        if (response.status === 409) setNeedsRefresh(true);
        throw new Error(result.error ?? "That action could not be saved.");
      }
      setItem(result.item);
      if (name === "skipped")
        setSkipped({
          item,
          version: item.version,
          skippedUntil: result.skippedUntil ?? null,
        });
      else setSkipped(null);
      showSuccess(
        name === "archive"
          ? "Archived."
          : name === "kept"
            ? "Kept."
            : "Skipped.",
      );
      router.refresh();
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
      <SuccessToast message={success} />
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
              {readableLibraryExcerpt(
                item.userComment || item.previewExcerpt || item.body,
              )}
            </p>
            <div className="discover-actions">
              <Link
                className="secondary-button"
                href={
                  item.kind === "Review"
                    ? `/movement/review?item=${encodeURIComponent(item.id)}`
                    : `/library/${encodeURIComponent(item.id)}`
                }
              >
                {item.kind === "Review" ? "Open review item" : "Open item"}
              </Link>
              <button
                className="secondary-button"
                type="button"
                onClick={() => void action("kept")}
                disabled={pending || needsRefresh}
              >
                Keep
              </button>
              <button
                className="secondary-button"
                type="button"
                onClick={() => void action("skipped")}
                disabled={pending || needsRefresh}
              >
                Skip 7 days
              </button>
              {skipped && (
                <button
                  className="secondary-button"
                  type="button"
                  onClick={() => void undoSkip()}
                  disabled={pending || needsRefresh}
                >
                  Undo skip
                </button>
              )}
              {item.kind !== "Review" && (
                <details className="discover-more-actions">
                  <summary>More actions</summary>
                  <div>
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={() => void action("archive")}
                      disabled={pending || needsRefresh}
                    >
                      Archive
                    </button>
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={(event) => setQuestOpener(event.currentTarget)}
                      disabled={pending || needsRefresh}
                    >
                      Create task
                    </button>
                  </div>
                </details>
              )}
            </div>
          </>
        ) : (
          <div className="discover-empty">
            {skipped ? (
              <>
                <strong>Skipped “{skipped.item.title}”.</strong>
                <p>
                  Undo this skip to keep it in your Discover queue.
                  {skipped.skippedUntil && (
                    <>
                      {" "}
                      It will return on{" "}
                      <time dateTime={skipped.skippedUntil}>
                        {new Date(skipped.skippedUntil).toLocaleDateString()}
                      </time>
                      .
                    </>
                  )}
                </p>
                <button
                  className="secondary-button"
                  type="button"
                  onClick={() => void undoSkip()}
                  disabled={pending || needsRefresh}
                >
                  Undo skip
                </button>
              </>
            ) : (
              <>
                <strong>You’re caught up</strong>
                <p>Capture a note or link to give Discover a new thread.</p>
                <Link className="secondary-button" href="/library">
                  Browse Library
                </Link>
              </>
            )}
          </div>
        )}
        {item && questOpener && (
          <SourceQuestForm
            sourceItem={item}
            projects={projects}
            discoverVersion={item.version}
            opener={questOpener}
            onClose={() => setQuestOpener(null)}
          />
        )}
        {needsRefresh && (
          <button
            className="secondary-button"
            type="button"
            onClick={() => void load()}
          >
            Refresh suggestion
          </button>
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
