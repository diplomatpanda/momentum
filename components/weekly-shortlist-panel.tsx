"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Quest, Workspace } from "../lib/workspace";
import {
  localCivilDate,
  type WeeklyQuest,
  type WeeklyWeek,
} from "../lib/weekly-shortlist";

function titleFor(id: string, quests: Quest[]) {
  return quests.find((quest) => quest.id === id)?.title ?? "Unknown quest";
}

export function WeeklyShortlistPanel({ workspace }: { workspace: Workspace }) {
  const [week, setWeek] = useState<WeeklyWeek | null>(null);
  const [draft, setDraft] = useState<string[]>([]);
  const [selected, setSelected] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const date = useMemo(() => localCivilDate(), []);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(
        `/api/weekly-shortlist?date=${encodeURIComponent(date)}`,
        { cache: "no-store" },
      );
      if (!response.ok) throw new Error("Weekly list could not be loaded.");
      const body = (await response.json()) as { week: WeeklyWeek };
      setWeek(body.week);
      setDraft((current) =>
        current.length ? current : body.week.quests.map((q) => q.id),
      );
      setNotice(null);
    } catch (error) {
      setNotice(
        error instanceof Error ? error.message : "Weekly list unavailable.",
      );
    } finally {
      setLoading(false);
    }
  }, [date]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load, refreshToken]);

  const addable = workspace.quests.filter((quest) => !draft.includes(quest.id));
  const canonicalById = new Map(
    (week?.quests ?? []).map((quest) => [quest.id, quest]),
  );
  const questFor = (id: string): WeeklyQuest =>
    canonicalById.get(id) ?? {
      id,
      title: titleFor(id, workspace.quests),
      status:
        workspace.quests.find((quest) => quest.id === id)?.status ?? "ready",
      project: null,
      source: null,
    };

  function move(id: string, direction: -1 | 1) {
    setDraft((current) => {
      const index = current.indexOf(id);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  async function save() {
    if (!week || saving) return;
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
        error?: string;
      };
      if (response.status === 409 && body.week) {
        setWeek(body.week);
        setNotice(
          "This week changed elsewhere. Your draft is preserved; review the saved list and retry.",
        );
        return;
      }
      if (!response.ok || !body.week)
        throw new Error(body.error ?? "Weekly list could not be saved.");
      setWeek(body.week);
      setDraft(body.week.quests.map((quest) => quest.id));
      setNotice("Weekly list saved.");
    } catch (error) {
      setNotice(
        error instanceof Error
          ? error.message
          : "Weekly list could not be saved.",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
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
        <div className="workspace-actions">
          <button
            className="secondary-button"
            type="button"
            onClick={() => setRefreshToken((value) => value + 1)}
            disabled={loading}
          >
            Refresh
          </button>
          <button
            className="primary-button"
            type="button"
            onClick={() => void save()}
            disabled={!week || saving}
          >
            {saving ? "Saving…" : "Save list"}
          </button>
        </div>
      </div>
      {notice && (
        <p className="workspace-notice" role="alert">
          {notice}
        </p>
      )}
      {loading && <p role="status">Loading weekly list…</p>}
      {!loading && week && (
        <>
          <div className="weekly-shortlist-add">
            <label htmlFor="weekly-quest-add">Add quest</label>
            <select
              id="weekly-quest-add"
              value={selected}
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
              disabled={!selected}
              onClick={() => {
                setDraft((current) => [...current, selected]);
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
                return (
                  <li key={id} className="weekly-shortlist-item">
                    <div className="weekly-shortlist-copy">
                      <Link href={`/quests/${id}`}>
                        <strong>{quest.title}</strong>
                      </Link>
                      <span>{quest.status.replaceAll("_", " ")}</span>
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
                        disabled={index === 0}
                      >
                        Move up
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => move(id, 1)}
                        disabled={index === draft.length - 1}
                      >
                        Move down
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() =>
                          setDraft((current) =>
                            current.filter((questId) => questId !== id),
                          )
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
