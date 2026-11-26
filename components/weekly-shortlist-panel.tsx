"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Quest, Workspace } from "../lib/workspace";
import { SuccessToast, useSuccessToast } from "./success-toast";
import {
  localCivilDate,
  type WeeklySuggestion,
  type WeeklyQuest,
  type WeeklyWeek,
} from "../lib/weekly-shortlist";

function titleFor(id: string, quests: Quest[]) {
  return quests.find((quest) => quest.id === id)?.title ?? "Unknown quest";
}

function sameIds(left: string[], right: string[]) {
  return (
    left.length === right.length &&
    left.every((id, index) => id === right[index])
  );
}

export function WeeklyShortlistPanel({ workspace }: { workspace: Workspace }) {
  const [week, setWeek] = useState<WeeklyWeek | null>(null);
  const [previousWeek, setPreviousWeek] = useState<WeeklyWeek | null>(null);
  const [suggestions, setSuggestions] = useState<WeeklySuggestion[]>([]);
  const [draft, setDraft] = useState<string[]>([]);
  const [pristine, setPristine] = useState<string[]>([]);
  const draftRef = useRef<string[]>([]);
  const pristineRef = useRef<string[]>([]);
  const [selected, setSelected] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [success, showSuccess] = useSuccessToast();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const operation = useRef<"loading" | "saving" | null>(null);
  const date = useMemo(() => localCivilDate(), []);
  const load = useCallback(async () => {
    if (operation.current) return;
    operation.current = "loading";
    setLoading(true);
    try {
      const response = await fetch(
        `/api/weekly-shortlist?date=${encodeURIComponent(date)}`,
        { cache: "no-store" },
      );
      if (!response.ok) throw new Error("Weekly list could not be loaded.");
      const body = (await response.json()) as {
        week: WeeklyWeek;
        previousWeek?: WeeklyWeek;
        suggestions?: WeeklySuggestion[];
      };
      const nextPristine = body.week.quests.map((q) => q.id);
      const dirty = !sameIds(draftRef.current, pristineRef.current);
      setWeek(body.week);
      setPreviousWeek(body.previousWeek ?? null);
      setSuggestions(body.suggestions ?? []);
      pristineRef.current = nextPristine;
      setPristine(nextPristine);
      if (!dirty) {
        draftRef.current = nextPristine;
        setDraft(nextPristine);
        setNotice(null);
      } else {
        setNotice(
          `Saved list refreshed to version ${body.week.version}. Your draft is preserved below.`,
        );
      }
    } catch (error) {
      setNotice(
        error instanceof Error ? error.message : "Weekly list unavailable.",
      );
    } finally {
      operation.current = null;
      setLoading(false);
    }
  }, [date]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const addable = workspace.quests.filter((quest) => !draft.includes(quest.id));
  const dirty = !sameIds(draft, pristine);
  const canonicalById = new Map(
    [...(previousWeek?.quests ?? []), ...(week?.quests ?? [])].map((quest) => [
      quest.id,
      quest,
    ]),
  );
  const suggestionById = new Map(
    suggestions.map((suggestion) => [suggestion.id, suggestion]),
  );
  const questFor = (id: string): WeeklyQuest =>
    canonicalById.get(id) ??
    suggestionById.get(id) ?? {
      id,
      title: titleFor(id, workspace.quests),
      status:
        workspace.quests.find((quest) => quest.id === id)?.status ?? "ready",
      project: (() => {
        const projectId = workspace.quests.find(
          (quest) => quest.id === id,
        )?.projectId;
        const project = workspace.projects.find(
          (item) => item.id === projectId,
        );
        return project
          ? { id: project.id, name: project.name, state: project.state }
          : null;
      })(),
      source: null,
      followThrough: "remaining",
      blocker: null,
    };

  function move(id: string, direction: -1 | 1) {
    setDraft((current) => {
      const index = current.indexOf(id);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      draftRef.current = next;
      return next;
    });
  }

  function addQuest(id: string) {
    setDraft((current) => {
      if (current.includes(id)) return current;
      const next = [...current, id];
      draftRef.current = next;
      return next;
    });
  }

  async function save() {
    if (!week || operation.current) return;
    operation.current = "saving";
    setSaving(true);
    setNotice(null);
    try {
      const response = await fetch(
        `/api/weekly-shortlist?date=${encodeURIComponent(date)}`,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            expectedVersion: week.version,
            questIds: draft,
          }),
        },
      );
      const body = (await response.json()) as {
        week?: WeeklyWeek;
        previousWeek?: WeeklyWeek;
        suggestions?: WeeklySuggestion[];
        error?: string;
      };
      if (response.status === 409 && body.week) {
        setWeek(body.week);
        if (body.previousWeek) setPreviousWeek(body.previousWeek);
        setSuggestions(body.suggestions ?? []);
        const nextPristine = body.week.quests.map((quest) => quest.id);
        pristineRef.current = nextPristine;
        setPristine(nextPristine);
        setNotice(
          "This week changed elsewhere. Your draft is preserved; review the saved list and retry.",
        );
        return;
      }
      if (!response.ok || !body.week)
        throw new Error(body.error ?? "Weekly list could not be saved.");
      setWeek(body.week);
      if (body.previousWeek) setPreviousWeek(body.previousWeek);
      setSuggestions(body.suggestions ?? []);
      const nextPristine = body.week.quests.map((quest) => quest.id);
      pristineRef.current = nextPristine;
      setPristine(nextPristine);
      draftRef.current = nextPristine;
      setDraft(nextPristine);
      showSuccess("Weekly list saved.");
    } catch (error) {
      setNotice(
        error instanceof Error
          ? error.message
          : "Weekly list could not be saved.",
      );
    } finally {
      operation.current = null;
      setSaving(false);
    }
  }

  return (
    <section
      id="weekly-shortlist"
      className="workspace-panel weekly-shortlist"
      aria-labelledby="weekly-shortlist-heading"
    >
      <div className="workspace-heading">
        <div>
          <p className="eyebrow">This week</p>
          <h2 id="weekly-shortlist-heading">Weekly quests</h2>
          <p className="workspace-subtitle">
            A small ordered list for the week of {week?.weekStart ?? "…"}.
          </p>
        </div>
      </div>
      <SuccessToast message={success} />
      <div className="workspace-actions sticky-decision-bar weekly-save-bar">
        <button
          className="secondary-button"
          type="button"
          onClick={() => void load()}
          disabled={loading || saving}
        >
          Refresh
        </button>
        <button
          className="primary-button"
          type="button"
          onClick={() => void save()}
          disabled={!week || loading || saving}
        >
          {saving ? "Saving…" : "Save list"}
        </button>
      </div>
      {notice && (
        <p className="workspace-notice" role="alert">
          {notice}
        </p>
      )}
      {loading && <p role="status">Loading weekly list…</p>}
      {!loading && week && (
        <>
          {dirty && (
            <div className="weekly-shortlist-remote" role="status">
              <strong>Saved version {week.version}</strong>
              <span>
                {week.quests.length
                  ? `Saved order: ${week.quests.map((quest) => quest.title).join(" → ")}`
                  : "Saved list is empty."}
              </span>
            </div>
          )}
          {previousWeek && previousWeek.quests.length > 0 && (
            <div className="weekly-shortlist-carry">
              <div>
                <strong>Last week’s list</strong>
                <span>
                  {previousWeek.quests.map((quest) => quest.title).join(" → ")}
                </span>
              </div>
              <button
                className="secondary-button"
                type="button"
                disabled={loading || saving}
                onClick={() => {
                  const carried = previousWeek.quests.map((quest) => quest.id);
                  setDraft((current) => {
                    const next = [
                      ...current,
                      ...carried.filter((id) => !current.includes(id)),
                    ];
                    draftRef.current = next;
                    return next;
                  });
                  setNotice(
                    "Last week’s quests were added to this draft. Save when ready.",
                  );
                }}
              >
                Carry forward last week
              </button>
            </div>
          )}
          {suggestions.filter((suggestion) => !draft.includes(suggestion.id))
            .length > 0 && (
            <div
              className="weekly-shortlist-suggestions"
              aria-labelledby="weekly-suggestions-heading"
            >
              <div>
                <h3 id="weekly-suggestions-heading">Suggested quests</h3>
                <p className="workspace-subtitle">
                  Unblocked work from active projects.
                </p>
              </div>
              <ul>
                {suggestions
                  .filter((suggestion) => !draft.includes(suggestion.id))
                  .map((suggestion) => (
                    <li key={suggestion.id}>
                      <div>
                        <Link href={`/quests/${suggestion.id}`}>
                          <strong>{suggestion.title}</strong>
                        </Link>
                        <span>{suggestion.reason}</span>
                        <span>
                          {suggestion.project ? (
                            <Link
                              href={`/quests/projects/${suggestion.project.id}`}
                            >
                              {suggestion.project.name}
                            </Link>
                          ) : (
                            "No project"
                          )}
                          {suggestion.source && (
                            <>
                              {" · "}
                              <Link href={`/library/${suggestion.source.id}`}>
                                {suggestion.source.title}
                              </Link>
                            </>
                          )}
                        </span>
                      </div>
                      <button
                        className="secondary-button"
                        type="button"
                        disabled={saving}
                        onClick={() => addQuest(suggestion.id)}
                      >
                        Add {suggestion.title}
                      </button>
                    </li>
                  ))}
              </ul>
            </div>
          )}
          <div className="weekly-shortlist-add">
            <label htmlFor="weekly-quest-add">Add quest</label>
            <select
              id="weekly-quest-add"
              value={selected}
              disabled={loading || saving}
              onChange={(event) => setSelected(event.target.value)}
            >
              <option value="">Choose a quest</option>
              {addable.map((quest) => (
                <option key={quest.id} value={quest.id}>
                  {quest.title}
                </option>
              ))}
            </select>
            <button
              className="secondary-button"
              type="button"
              disabled={!selected || saving}
              onClick={() => {
                addQuest(selected);
                setSelected("");
              }}
            >
              Add
            </button>
          </div>
          {!draft.length ? (
            <p>No quests selected yet.</p>
          ) : (
            <ol className="weekly-shortlist-list">
              {draft.map((id, index) => {
                const quest = questFor(id);
                const knownWorkspaceQuest = workspace.quests.find(
                  (item) => item.id === id,
                );
                const knownSourceId =
                  quest.source?.id ?? knownWorkspaceQuest?.sourceItemId;
                return (
                  <li key={id} className="weekly-shortlist-item">
                    <div className="weekly-shortlist-copy">
                      <Link href={`/quests/${id}`}>
                        <strong>{quest.title}</strong>
                      </Link>
                      <span>{quest.status.replaceAll("_", " ")}</span>
                      <span
                        className={`weekly-follow-through weekly-follow-through-${quest.followThrough}`}
                      >
                        {quest.followThrough === "completed"
                          ? "Completed"
                          : quest.followThrough === "newly_blocked"
                            ? `Newly blocked${quest.blocker ? ` · ${quest.blocker}` : ""}`
                            : "Remaining"}
                      </span>
                      <span>
                        {quest.project ? (
                          <>
                            <Link href={`/quests/projects/${quest.project.id}`}>
                              {quest.project.name}
                            </Link>
                            {quest.project.state === "archived" &&
                              " · archived"}
                          </>
                        ) : (
                          "No project"
                        )}
                      </span>
                      <span>
                        {quest.source ? (
                          <>
                            <Link href={`/library/${quest.source.id}`}>
                              {quest.source.title}
                            </Link>
                            {quest.source.status === "archived" &&
                              " · archived"}
                          </>
                        ) : knownSourceId ? (
                          <Link href={`/library/${knownSourceId}`}>
                            Source (details loading)
                          </Link>
                        ) : (
                          "No source linked"
                        )}
                      </span>
                    </div>
                    <div
                      className="weekly-shortlist-controls"
                      aria-label={`Controls for ${quest.title}`}
                    >
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => move(id, -1)}
                        disabled={index === 0 || saving}
                      >
                        Move up
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => move(id, 1)}
                        disabled={index === draft.length - 1 || saving}
                      >
                        Move down
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={saving}
                        onClick={() =>
                          setDraft((current) => {
                            const next = current.filter(
                              (questId) => questId !== id,
                            );
                            draftRef.current = next;
                            return next;
                          })
                        }
                      >
                        Remove
                      </button>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </>
      )}
    </section>
  );
}
