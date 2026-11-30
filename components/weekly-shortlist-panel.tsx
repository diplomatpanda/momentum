"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Task } from "../lib/workspace";
import { SuccessToast, useSuccessToast } from "./success-toast";
import {
  currentWeeklyUrl,
  weeklyChangeEvent,
  type WeeklyQuestGroup,
  type WeeklyWorkItem,
  type WeeklyWorkSuggestion,
  type WeeklyWeek,
} from "../lib/weekly-shortlist";

type WorkRef = Pick<WeeklyWorkItem, "kind" | "id">;

function refKey(item: WorkRef) {
  return item.kind + ":" + item.id;
}

function sameRefs(left: WorkRef[], right: WorkRef[]) {
  return (
    left.length === right.length &&
    left.every((item, index) => refKey(item) === refKey(right[index]))
  );
}

function itemHref(item: WeeklyWorkItem | WorkRef) {
  if (item.kind === "task") return `/tasks/${item.id}?from=weekly`;
  if (item.kind === "quest") return `/quests/${item.id}`;
  // Movement Review resolves both the canonical Note id and any historical
  // Review wrapper, so the weekly card always opens the real queue item.
  return `/movement/review?item=${encodeURIComponent(item.id)}`;
}

function rememberWeeklyOrigin() {
  if (typeof window === "undefined") return;
  window.sessionStorage.setItem(
    "momentum:task-origin-url",
    window.location.pathname + window.location.search,
  );
}

function itemLabel(item: WeeklyWorkItem) {
  if (item.kind === "task") return "Task";
  if (item.kind === "quest") return "Quest";
  return "Review";
}

const weekDate = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

function formatWeekLabel(weekStart: string | undefined) {
  if (!weekStart) return "…";
  const start = new Date(`${weekStart}T00:00:00Z`);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 6);
  return `${weekDate.format(start)}–${weekDate.format(end)}`;
}

export function WeeklyShortlistPanel({
  onSaved,
  currentWeekStart,
}: {
  onSaved: () => void;
  currentWeekStart?: string;
}) {
  const [tasks, setTasks] = useState<
    (Pick<Task, "id" | "title" | "status"> & { questGroupId?: string | null })[]
  >([]);
  const [selectedCarry, setSelectedCarry] = useState<string[]>([]);
  const [week, setWeek] = useState<WeeklyWeek | null>(null);
  const [previousWeek, setPreviousWeek] = useState<WeeklyWeek | null>(null);
  const [suggestions, setSuggestions] = useState<WeeklyWorkSuggestion[]>([]);
  const [groups, setGroups] = useState<WeeklyQuestGroup[]>([]);
  const [draft, setDraft] = useState<WorkRef[]>([]);
  const [pristine, setPristine] = useState<WorkRef[]>([]);
  const draftRef = useRef<WorkRef[]>([]);
  const pristineRef = useRef<WorkRef[]>([]);
  const [selected, setSelected] = useState("");
  const [search, setSearch] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [success, showSuccess] = useSuccessToast();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const operation = useRef<"loading" | "saving" | null>(null);
  const loadedWeekStart = useRef<string | null>(null);
  const [reapply, setReapply] = useState<
    { item: WorkRef; before: number; after: number; server: number }[]
  >([]);
  const [reviewDraft, setReviewDraft] = useState(false);
  const [draggedKey, setDraggedKey] = useState<string | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);

  const applySaved = useCallback(
    (
      saved: WeeklyWeek,
      nextSuggestions: WeeklyWorkSuggestion[],
      resetDraft = false,
    ) => {
      const nextPristine = saved.items ?? saved.quests;
      const dirty =
        !resetDraft && !sameRefs(draftRef.current, pristineRef.current);
      const changedWeek =
        loadedWeekStart.current !== null &&
        loadedWeekStart.current !== saved.weekStart;
      loadedWeekStart.current = saved.weekStart;
      if (changedWeek || resetDraft) setReviewDraft(changedWeek && dirty);
      setWeek(saved);
      setSuggestions(nextSuggestions);
      pristineRef.current = nextPristine;
      setPristine(nextPristine);
      if (!dirty) {
        draftRef.current = nextPristine;
        setDraft(nextPristine);
        setNotice(null);
      } else {
        setNotice(
          changedWeek
            ? "A new week has started. Review your draft before using it this week."
            : `Saved list refreshed to version ${saved.version}. Your draft is preserved below.`,
        );
      }
    },
    [],
  );

  const load = useCallback(async () => {
    if (operation.current) return;
    operation.current = "loading";
    setLoading(true);
    try {
      const [response, choices] = await Promise.all([
        fetch(currentWeeklyUrl, { cache: "no-store" }),
        fetch("/api/hideout/task-choices", { cache: "no-store" }),
      ]);
      if (!choices.ok)
        throw new Error(
          "Weekly task choices could not be loaded. Use Refresh to retry.",
        );
      setTasks((await choices.json()).tasks);
      if (!response.ok) throw new Error("Weekly list could not be loaded.");
      const body = (await response.json()) as {
        week: WeeklyWeek;
        previousWeek?: WeeklyWeek;
        suggestions?: WeeklyWorkSuggestion[];
        reviewSuggestions?: WeeklyWorkSuggestion[];
      };
      const groupResponse = await fetch("/api/quest-groups", {
        cache: "no-store",
      });
      const groupBody = groupResponse.ok
        ? ((await groupResponse.json()) as {
            quests?: Array<{
              id: string;
              title: string;
              projectId: string | null;
              projectName: string | null;
              progress: { total: number; completed: number };
            }>;
          })
        : {};
      setGroups(
        (groupBody.quests ?? []).map((group) => {
          const status =
            group.progress.total > 0 &&
            group.progress.completed === group.progress.total
              ? "done"
              : "ready";
          return {
            kind: "quest" as const,
            id: group.id,
            title: group.title,
            status,
            project: group.projectId
              ? {
                  id: group.projectId,
                  name: group.projectName ?? "Project",
                  state: "active",
                }
              : null,
            source: null,
            followThrough: status === "done" ? "completed" : "remaining",
            blocker: null,
            progress: group.progress,
          };
        }),
      );
      setPreviousWeek(body.previousWeek ?? null);
      applySaved(body.week, [
        ...(body.suggestions ?? []),
        ...(body.reviewSuggestions ?? []),
      ]);
    } catch (error) {
      setNotice(
        error instanceof Error ? error.message : "Weekly list unavailable.",
      );
    } finally {
      operation.current = null;
      setLoading(false);
    }
  }, [applySaved]);

  useEffect(() => {
    if (!currentWeekStart || loadedWeekStart.current !== currentWeekStart) {
      const timer = window.setTimeout(() => void load(), 0);
      return () => window.clearTimeout(timer);
    }
  }, [currentWeekStart, load]);

  useEffect(() => {
    const refresh = () => void load();
    window.addEventListener(weeklyChangeEvent, refresh);
    return () => window.removeEventListener(weeklyChangeEvent, refresh);
  }, [load]);

  const addable = tasks.filter(
    (task) =>
      !draft.some((item) => item.kind === "task" && item.id === task.id),
  );
  const addableGroups = groups.filter(
    (group) =>
      !draft.some((item) => item.kind === "quest" && item.id === group.id),
  );
  const dirty = !sameRefs(draft, pristine);
  const beforeKeys = new Set(pristine.map(refKey));
  const afterKeys = new Set(draft.map(refKey));
  const keptBefore = pristine.map(refKey).filter((key) => afterKeys.has(key));
  const keptAfter = draft.map(refKey).filter((key) => beforeKeys.has(key));
  const reordered = keptBefore.filter(
    (key, index) => key !== keptAfter[index],
  ).length;
  const selectedGroups = new Set(
    draft.filter((item) => item.kind === "quest").map((item) => item.id),
  );
  const canonical = new Map<string, WeeklyWorkItem>(
    [
      ...(previousWeek?.items ?? previousWeek?.quests ?? []),
      ...(week?.items ?? week?.quests ?? []),
    ].map((item) => [refKey(item), item]),
  );
  const suggestionByKey = new Map(
    suggestions.map((suggestion) => [refKey(suggestion), suggestion]),
  );

  function itemFor(ref: WorkRef): WeeklyWorkItem {
    return (
      canonical.get(refKey(ref)) ??
      suggestionByKey.get(refKey(ref)) ?? {
        ...(ref.kind === "review"
          ? {
              kind: "review" as const,
              id: ref.id,
              title: "Review note",
              status: "pending" as const,
              project: null,
              source: null,
              followThrough: "remaining" as const,
              blocker: null,
              outcome: null,
              dueOn: null,
              history: [],
              reviewEnrollmentId: null,
              weekPosition: 0,
            }
          : (groups.find(
              (group) => ref.kind === "quest" && group.id === ref.id,
            ) ?? {
              kind: "task",
              id: ref.id,
              title:
                tasks.find((task) => task.id === ref.id)?.title ??
                "Unknown task",
              status:
                tasks.find((task) => task.id === ref.id)?.status ?? "ready",
              project: null,
              source: null,
              followThrough: "remaining",
              blocker: null,
            })),
      }
    );
  }

  function updateDraft(update: (items: WorkRef[]) => WorkRef[]) {
    setDraft((current) => {
      const next = update(current);
      draftRef.current = next;
      return next;
    });
  }

  function add(item: WorkRef) {
    updateDraft((current) =>
      current.some((existing) => refKey(existing) === refKey(item))
        ? current
        : [...current, item],
    );
  }

  function move(item: WorkRef, direction: -1 | 1) {
    updateDraft((current) => {
      const index = current.findIndex(
        (existing) => refKey(existing) === refKey(item),
      );
      const target = index + direction;
      if (index < 0 || target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  function moveTo(item: WorkRef, target: WorkRef) {
    updateDraft((current) => {
      const fromIndex = current.findIndex(
        (entry) => refKey(entry) === refKey(item),
      );
      const targetIndex = current.findIndex(
        (entry) => refKey(entry) === refKey(target),
      );
      if (fromIndex < 0 || targetIndex < 0 || fromIndex === targetIndex)
        return current;
      const next = [...current];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(targetIndex, 0, moved);
      return next;
    });
  }

  async function save() {
    if (!week || operation.current || reviewDraft) return;
    operation.current = "saving";
    setSaving(true);
    setNotice(null);
    try {
      const response = await fetch(currentWeeklyUrl, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          weekStart: week.weekStart,
          expectedVersion: week.version,
          items: draft,
        }),
      });
      const body = (await response.json()) as {
        week?: WeeklyWeek;
        previousWeek?: WeeklyWeek;
        suggestions?: WeeklyWorkSuggestion[];
        reviewSuggestions?: WeeklyWorkSuggestion[];
        error?: string;
      };
      if (response.status === 409 && body.week) {
        const savedItems = body.week.items ?? body.week.quests;
        const sameWeek = body.week.weekStart === week.weekStart;
        if (sameWeek) {
          const byKey = new Map(
            [...pristine, ...draft].map((item) => [refKey(item), item]),
          );
          const position = (list: WorkRef[], key: string) =>
            list.findIndex((item) => refKey(item) === key);
          setReapply(
            [...byKey]
              .map(([key, item]) => ({
                item,
                before: position(pristine, key),
                after: position(draft, key),
                server: position(savedItems, key),
              }))
              .filter(
                (edit) =>
                  edit.before !== edit.after && edit.server !== edit.after,
              ),
          );
        }
        setPreviousWeek(body.previousWeek ?? previousWeek);
        applySaved(body.week, [
          ...(body.suggestions ?? []),
          ...(body.reviewSuggestions ?? []),
        ]);
        if (sameWeek) updateDraft(() => savedItems);
        setNotice(
          body.week.weekStart !== week.weekStart
            ? "A new week has started. Review your draft before using it this week."
            : "This week changed elsewhere. Review your edits against the latest saved list before saving.",
        );
        return;
      }
      if (!response.ok || !body.week)
        throw new Error(body.error ?? "Weekly list could not be saved.");
      setReapply([]);
      setPreviousWeek(body.previousWeek ?? previousWeek);
      applySaved(
        body.week,
        [...(body.suggestions ?? []), ...(body.reviewSuggestions ?? [])],
        true,
      );
      window.dispatchEvent(
        new CustomEvent(weeklyChangeEvent, { detail: body.week }),
      );
      showSuccess("Weekly list saved.");
      onSaved();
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

  const savedItems = week?.items ?? week?.quests ?? [];
  const previousItems = previousWeek?.items ?? previousWeek?.quests ?? [];
  function carryForward(current: WorkRef[]) {
    const currentKeys = new Set(current.map(refKey));
    return previousItems.filter(
      (item) =>
        !currentKeys.has(refKey(item)) &&
        (item.kind !== "task" || !item.archivedAt),
    );
  }
  const canCarry = carryForward(draft).length > 0;
  const visibleSuggestions = suggestions.filter(
    (suggestion) => !draft.some((item) => refKey(item) === refKey(suggestion)),
  );
  const searchTerm = search.trim().toLocaleLowerCase();
  const filteredTasks = addable.filter((task) =>
    task.title.toLocaleLowerCase().includes(searchTerm),
  );
  const filteredGroups = addableGroups.filter((group) =>
    group.title.toLocaleLowerCase().includes(searchTerm),
  );

  return (
    <section
      className="workspace-panel weekly-shortlist"
      aria-labelledby="weekly-shortlist-heading"
    >
      <div className="workspace-heading">
        <div>
          <p className="eyebrow">This week</p>
          <h2 id="weekly-shortlist-heading">Weekly list</h2>
          <p className="workspace-subtitle">
            Your chosen order for the week of {formatWeekLabel(week?.weekStart)}
            .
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
          disabled={!week || loading || saving || reviewDraft}
        >
          {saving ? "Saving…" : "Save list"}
        </button>
        {dirty && (
          <span className="workspace-form-note">
            Unsaved changes · {draft.length - keptAfter.length} added,{" "}
            {pristine.length - keptBefore.length} removed, {reordered} reordered
          </span>
        )}
      </div>
      {notice && (
        <p className="workspace-notice" role="alert">
          {notice}
        </p>
      )}
      {reapply.length > 0 && (
        <section aria-label="Conflicting weekly edits">
          <h3>Review your edits</h3>
          <ul>
            {reapply.map((edit) => (
              <li key={refKey(edit.item)}>
                {itemFor(edit.item).title} ·{" "}
                {edit.server === -1
                  ? "Currently absent"
                  : "Saved position " + (edit.server + 1)}
                <button
                  type="button"
                  onClick={() => {
                    updateDraft((current) => {
                      const next = current.filter(
                        (item) => refKey(item) !== refKey(edit.item),
                      );
                      if (edit.after >= 0)
                        next.splice(edit.after, 0, edit.item);
                      return next;
                    });
                    setReapply((all) => all.filter((x) => x !== edit));
                  }}
                >
                  {edit.after < 0
                    ? "Reapply removal"
                    : "Reapply position " + (edit.after + 1)}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setReapply((all) => all.filter((x) => x !== edit))
                  }
                >
                  Keep saved change
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {loading && <p role="status">Loading weekly list…</p>}
      {!loading && week && (
        <>
          {dirty && (
            <div className="weekly-shortlist-remote" role="status">
              <strong>Saved version {week.version}</strong>
              <span>
                {savedItems.length
                  ? `Saved order: ${savedItems.map((item) => item.title).join(" → ")}`
                  : "Saved list is empty."}
              </span>
            </div>
          )}
          {reviewDraft && (
            <div className="workspace-actions">
              <button
                type="button"
                className="secondary-button"
                onClick={() => {
                  applySaved(week, suggestions, true);
                }}
              >
                Use saved list
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => {
                  setReviewDraft(false);
                  setNotice(null);
                }}
              >
                Keep draft for this week
              </button>
            </div>
          )}
          {previousItems.length > 0 && (
            <div className="weekly-shortlist-carry">
              <div>
                <strong>Last week’s list</strong>
                <span>
                  {previousItems
                    .map((item) =>
                      item.kind === "task" && item.archivedAt
                        ? `${item.title} (archived)`
                        : item.title,
                    )
                    .join(" → ")}
                </span>
              </div>
              <button
                className="secondary-button"
                type="button"
                disabled={saving || !canCarry}
                onClick={() => {
                  updateDraft((current) => [
                    ...current,
                    ...carryForward(current),
                  ]);
                  setNotice(
                    "Last week’s work was added to this draft. Save when ready.",
                  );
                }}
              >
                Carry forward last week
              </button>
              {canCarry && (
                <details>
                  <summary>Choose carryover items</summary>
                  {carryForward(draft).map((item) => (
                    <label key={refKey(item)}>
                      <input
                        type="checkbox"
                        checked={selectedCarry.includes(refKey(item))}
                        onChange={() =>
                          setSelectedCarry((keys) =>
                            keys.includes(refKey(item))
                              ? keys.filter((key) => key !== refKey(item))
                              : [...keys, refKey(item)],
                          )
                        }
                      />
                      {item.title}
                    </label>
                  ))}
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={
                      saving ||
                      !carryForward(draft).some((item) =>
                        selectedCarry.includes(refKey(item)),
                      )
                    }
                    onClick={() => {
                      updateDraft((current) => [
                        ...current,
                        ...carryForward(current).filter((item) =>
                          selectedCarry.includes(refKey(item)),
                        ),
                      ]);
                      setSelectedCarry([]);
                    }}
                  >
                    Add selected to draft
                  </button>
                </details>
              )}
            </div>
          )}
          {visibleSuggestions.length > 0 && (
            <div
              className="weekly-shortlist-suggestions"
              aria-labelledby="weekly-suggestions-heading"
            >
              <div>
                <h3 id="weekly-suggestions-heading">Suggested work</h3>
                <p className="workspace-subtitle">
                  Unblocked work from active projects.
                </p>
              </div>
              <ul>
                {visibleSuggestions.map((suggestion) => (
                  <li key={refKey(suggestion)}>
                    <div>
                      <Link
                        href={itemHref(suggestion)}
                        onClick={rememberWeeklyOrigin}
                      >
                        <strong>{suggestion.title}</strong>
                      </Link>
                      <span>
                        {itemLabel(suggestion)} · {suggestion.reason}
                      </span>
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
                      </span>
                    </div>
                    <button
                      className="secondary-button"
                      type="button"
                      disabled={saving}
                      onClick={() => add(suggestion)}
                    >
                      Add {suggestion.title}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="weekly-shortlist-add">
            <label htmlFor="weekly-work-add">Add work</label>
            <input
              aria-label="Search tasks and quests"
              placeholder="Search tasks and quests"
              value={search}
              disabled={loading || saving}
              onChange={(event) => setSearch(event.target.value)}
            />
            <select
              id="weekly-work-add"
              value={selected}
              disabled={loading || saving}
              onChange={(event) => setSelected(event.target.value)}
            >
              <option value="">Choose a task or quest</option>
              {filteredTasks.map((task) => (
                <option key={"task:" + task.id} value={"task:" + task.id}>
                  {task.title}
                  {task.questGroupId && selectedGroups.has(task.questGroupId)
                    ? " · Included through quest"
                    : ""}
                </option>
              ))}
              {filteredGroups.map((group) => (
                <option key={"quest:" + group.id} value={"quest:" + group.id}>
                  {group.title}
                </option>
              ))}
            </select>
            <button
              className="secondary-button"
              type="button"
              disabled={!selected || saving}
              onClick={() => {
                const [kind, id] = selected.split(":");
                add({ kind: kind === "quest" ? "quest" : "task", id });
                setSelected("");
              }}
            >
              Add
            </button>
            {searchTerm && (
              <span className="workspace-form-note" role="status">
                {filteredTasks.length + filteredGroups.length} matches
              </span>
            )}
          </div>
          {!draft.length ? (
            <p>No work selected yet.</p>
          ) : (
            <ol className="weekly-shortlist-list">
              {draft.map((ref, index) => {
                const item = itemFor(ref);
                return (
                  <li
                    key={refKey(ref)}
                    className={`weekly-shortlist-item${dragOverKey === refKey(ref) ? " weekly-shortlist-drag-over" : ""}`}
                    draggable={!saving}
                    onDragStart={(event) => {
                      setDraggedKey(refKey(ref));
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData("text/plain", refKey(ref));
                    }}
                    onDragOver={(event) => {
                      if (!draggedKey || draggedKey === refKey(ref)) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "move";
                      setDragOverKey(refKey(ref));
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      const source =
                        draggedKey ?? event.dataTransfer.getData("text/plain");
                      if (source) {
                        const sourceRef = draft.find(
                          (entry) => refKey(entry) === source,
                        );
                        if (sourceRef) moveTo(sourceRef, ref);
                      }
                      setDraggedKey(null);
                      setDragOverKey(null);
                    }}
                    onDragEnd={() => {
                      setDraggedKey(null);
                      setDragOverKey(null);
                    }}
                  >
                    <div className="weekly-shortlist-copy">
                      <Link
                        href={itemHref(item)}
                        onClick={rememberWeeklyOrigin}
                      >
                        <strong>{item.title}</strong>
                      </Link>
                      <span>
                        {itemLabel(item)} ·{" "}
                        {item.kind === "task" && item.archivedAt
                          ? "Archived"
                          : item.status.replaceAll("_", " ")}
                      </span>
                      {item.kind === "quest" && (
                        <span>
                          {item.progress.completed} of {item.progress.total}{" "}
                          tasks complete
                        </span>
                      )}
                      <span
                        className={`weekly-follow-through weekly-follow-through-${item.followThrough}`}
                      >
                        {item.followThrough === "completed"
                          ? "Completed"
                          : item.followThrough === "newly_blocked"
                            ? `Newly blocked${item.blocker ? ` · ${item.blocker}` : ""}`
                            : "Remaining"}
                      </span>
                      <span>
                        {item.project ? (
                          <Link href={`/quests/projects/${item.project.id}`}>
                            {item.project.name}
                          </Link>
                        ) : (
                          "No project"
                        )}
                      </span>
                    </div>
                    <div
                      className="weekly-shortlist-controls"
                      aria-label={`Controls for ${item.title}`}
                    >
                      <label>
                        Position
                        <input
                          type="number"
                          aria-label={"Position for " + item.title}
                          min={1}
                          max={draft.length}
                          defaultValue={index + 1}
                          key={index}
                          disabled={saving}
                          onKeyDown={(event) => {
                            if (event.key === "Enter")
                              event.currentTarget.blur();
                          }}
                          onBlur={(event) => {
                            const value = event.currentTarget.valueAsNumber;
                            if (
                              Number.isInteger(value) &&
                              value >= 1 &&
                              value <= draft.length
                            )
                              moveTo(ref, draft[value - 1]);
                            else event.currentTarget.value = String(index + 1);
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => move(ref, -1)}
                        disabled={index === 0 || saving}
                      >
                        Move up
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => move(ref, 1)}
                        disabled={index === draft.length - 1 || saving}
                      >
                        Move down
                      </button>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={saving}
                        onClick={() =>
                          updateDraft((current) =>
                            current.filter(
                              (existing) => refKey(existing) !== refKey(ref),
                            ),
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
