"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { notifyLibraryCardsChanged } from "../lib/library-cards";
import { readableLibraryExcerpt } from "../lib/library-text";
import { LinkifiedText } from "./linkified-text";
import { SourceQuestForm, type SourceQuestProject } from "./source-quest-form";
import { SuccessToast, useSuccessToast } from "./success-toast";

type DiscoverItem = {
  id: string;
  version: number;
  title: string;
  kind: string;
  body: string;
  originalUrl: string | null;
  previewExcerpt: string | null;
  reason: "linked" | "recent";
};

type SkippedItem = {
  item: DiscoverItem;
  version: number;
  skippedUntil: string | null;
};

type DiscoverHistoryEntry = Pick<DiscoverItem, "id" | "title" | "reason">;
type DiscoverScope = `project:${string}` | `area:${string}` | "";

export function LibraryDiscover() {
  const [item, setItem] = useState<DiscoverItem | null>(null);
  const [projects, setProjects] = useState<SourceQuestProject[]>([]);
  const [areas, setAreas] = useState<SourceQuestProject[]>([]);
  const [questOpener, setQuestOpener] = useState<HTMLElement | null>(null);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<SkippedItem | null>(null);
  const [success, showSuccess] = useSuccessToast();
  const [scope, setScope] = useState<DiscoverScope>("");
  const [history, setHistory] = useState<DiscoverHistoryEntry[]>([]);

  async function load(nextScope: DiscoverScope = scope) {
    setLoading(true);
    setMessage(null);
    try {
      const [scopeKind, scopeId] = nextScope.split(":");
      const query = scopeId
        ? `?${scopeKind === "area" ? "areaId" : "projectId"}=${encodeURIComponent(scopeId)}`
        : "";
      const response = await fetch(`/api/library/discover${query}`, {
        cache: "no-store",
      });
      if (!response.ok) throw new Error();
      const result = (await response.json()) as {
        item: DiscoverItem | null;
        projects?: SourceQuestProject[];
        areas?: SourceQuestProject[];
      };
      setSkipped(null);
      setItem(result.item);
      setProjects(result.projects ?? []);
      setAreas(result.areas ?? []);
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
    // The loader intentionally reads the selected target from current state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function action(name: "archive" | "kept" | "skipped") {
    if (!item || pending) return;
    setPending(true);
    setMessage(null);
    showSuccess(null);
    try {
      setHistory((current) =>
        [
          { id: item.id, title: item.title, reason: item.reason },
          ...current.filter((entry) => entry.id !== item.id),
        ].slice(0, 8),
      );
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
      notifyLibraryCardsChanged();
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
        <div className="discover-target-picker">
          <label htmlFor="discover-project">
            Guide Discover by area or project
          </label>
          <select
            id="discover-project"
            value={scope}
            onChange={(event) => {
              const value = event.target.value as DiscoverScope;
              setScope(value);
              void load(value);
            }}
            disabled={loading || pending}
          >
            <option value="">Current workspace</option>
            <optgroup label="Areas">
              {areas.map((area) => (
                <option key={area.id} value={`area:${area.id}`}>
                  {area.title}
                </option>
              ))}
            </optgroup>
            <optgroup label="Projects">
              {projects.map((project) => (
                <option key={project.id} value={`project:${project.id}`}>
                  {project.title}
                </option>
              ))}
            </optgroup>
          </select>
        </div>
        {loading ? (
          <p role="status">Finding a saved source…</p>
        ) : item ? (
          <>
            <p className="item-kind">
              {item.reason === "linked"
                ? "Signal: linked to the selected area or project"
                : "Signal: recently captured and not filed"}
            </p>
            <h3>{item.title}</h3>
            <p>
              <LinkifiedText
                text={readableLibraryExcerpt(item.previewExcerpt || item.body)}
              />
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
                onClick={() => void action("kept")}
                disabled={pending || needsRefresh}
              >
                Already used this
              </button>
              <button
                className="secondary-button"
                type="button"
                onClick={() => void action("skipped")}
                disabled={pending || needsRefresh}
              >
                Show again next week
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
        {history.length > 0 && (
          <details className="discover-history">
            <summary>Recently reviewed ({history.length})</summary>
            <ul>
              {history.map((entry) => (
                <li key={entry.id}>
                  <span>{entry.title}</span>
                  <small>
                    {entry.reason === "linked"
                      ? "Project signal"
                      : "Recent capture"}
                  </small>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </section>
  );
}
