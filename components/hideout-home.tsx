"use client";

import { ChevronDown, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { updateHideoutAgents } from "../lib/hideout-work";
import type {
  HideoutWork,
  HideoutWorkAgentCard,
  HideoutWorkItem,
} from "../lib/hideout-work";
import {
  refreshCurrentWeeklySelection,
  weeklyChangeEvent,
} from "../lib/weekly-shortlist";
import Link from "next/link";
import { HideoutAgentCard, HideoutWorkCard } from "./hideout-work-card";
import { SuccessToast, useSuccessToast } from "./success-toast";
import { WeeklyShortlistPanel } from "./weekly-shortlist-panel";
import { field, WorkspaceForm, workspaceWrite } from "./workspace-form";

const dateRange = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

function formatWeek(weekStart: string) {
  const start = new Date(`${weekStart}T00:00:00Z`);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 6);
  return dateRange.formatRange(start, end);
}

function isComplete(item: HideoutWorkItem) {
  return item.kind === "review"
    ? item.status === "completed" || item.status === "skipped"
    : item.kind === "task"
      ? item.status === "done" && item.agents.length === 0
      : item.progress.total > 0 &&
        item.progress.completed === item.progress.total &&
        item.agentCount === 0;
}

function isActiveAgent(agent: HideoutWorkAgentCard) {
  return agent.status === "queued" || agent.status === "running";
}

export function HideoutHome() {
  const router = useRouter();
  const [work, setWork] = useState<HideoutWork | null>(null);
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);
  const [longList, setLongList] = useState(false);
  const [batchTitles, setBatchTitles] = useState<string[]>([]);
  const [openedWeek, setOpenedWeek] = useState("");
  const [targetWeek, setTargetWeek] = useState("");
  const [parentChoice, setParentChoice] = useState("");
  const [recentParents, setRecentParents] = useState<
    { value: string; label: string }[]
  >([]);
  const [taskTitle, setTaskTitle] = useState("");
  const [openAfterCreate, setOpenAfterCreate] = useState(false);
  const [error, setError] = useState("");
  const [editor, setEditor] = useState<"open" | "closed" | null>(null);
  const [taskOpener, setTaskOpener] = useState<HTMLButtonElement | null>(null);
  const [taskNotice, showTaskNotice] = useSuccessToast();
  const [completedTask, setCompletedTask] = useState<{
    id: string;
    version: number;
    previousStatus: string;
    title: string;
  } | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [highlightTaskId, setHighlightTaskId] = useState<string | null>(null);
  const closeTaskForm = useCallback(() => setTaskOpener(null), []);
  const request = useRef<AbortController | null>(null);
  const progressRequest = useRef<AbortController | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const weekHeading = useRef<HTMLHeadingElement>(null);
  const focusedCardControl = useRef<HTMLElement | null>(null);

  const refresh = useCallback(async () => {
    progressRequest.current?.abort();
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const response = await fetch("/api/hideout/work?week=current", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("This week could not be loaded.");
      const next = (await response.json()) as HideoutWork;
      if (controller.signal.aborted) return;
      const active = document.activeElement;
      if (active instanceof HTMLElement && list.current?.contains(active))
        focusedCardControl.current = active;
      setWork(next);
      setLastRefresh(new Date());
      setError("");
    } catch {
      if (!controller.signal.aborted)
        setError("This week could not be loaded. Try again.");
    } finally {
      if (request.current === controller) request.current = null;
    }
  }, []);

  const hasActiveAgent =
    work?.agents.some(isActiveAgent) ||
    work?.items.some((item) =>
      item.kind === "task"
        ? item.agents.some(isActiveAgent)
        : item.kind === "quest" &&
          item.tasks.some((task) => task.agents.some(isActiveAgent)),
    );

  useEffect(() => {
    const refreshVisible = () => {
      if (!document.hidden) void refresh();
    };
    const initial = window.setTimeout(refreshVisible, 0);
    window.addEventListener("focus", refreshVisible);
    window.addEventListener("online", refreshVisible);
    window.addEventListener(weeklyChangeEvent, refreshVisible);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      request.current?.abort();
      window.clearTimeout(initial);
      window.removeEventListener("focus", refreshVisible);
      window.removeEventListener("online", refreshVisible);
      window.removeEventListener(weeklyChangeEvent, refreshVisible);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [refresh]);

  useEffect(() => {
    const interval = window.setInterval(() => {
      if (!document.hidden && !request.current) void refresh();
    }, 15_000);
    return () => window.clearInterval(interval);
  }, [refresh]);

  useEffect(() => {
    if (!hasActiveAgent) return;
    async function refreshProgress() {
      if (document.hidden || request.current || progressRequest.current) return;
      const controller = new AbortController();
      progressRequest.current = controller;
      try {
        const response = await fetch("/api/hideout/agents", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok)
          throw new Error("Agent progress could not be loaded.");
        const next = (await response.json()) as {
          weekStart: string;
          agents: HideoutWorkAgentCard[];
        };
        if (!controller.signal.aborted)
          setWork((previous) =>
            previous && previous.weekStart === next.weekStart
              ? updateHideoutAgents(previous, next.agents)
              : previous,
          );
      } catch {
        if (!controller.signal.aborted)
          setError("Agent progress could not be refreshed.");
      } finally {
        if (controller === progressRequest.current)
          progressRequest.current = null;
      }
    }
    const timer = window.setInterval(() => void refreshProgress(), 5_000);
    return () => {
      window.clearInterval(timer);
      progressRequest.current?.abort();
    };
  }, [hasActiveAgent]);

  useEffect(() => {
    const openWeeklyLink = () => {
      if (window.location.hash === "#weekly-shortlist") setEditor("open");
    };
    const timer = window.setTimeout(openWeeklyLink, 0);
    window.addEventListener("hashchange", openWeeklyLink);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("hashchange", openWeeklyLink);
    };
  }, []);

  useLayoutEffect(() => {
    const previous = focusedCardControl.current;
    if (
      previous &&
      !previous.isConnected &&
      document.activeElement === document.body
    )
      weekHeading.current?.focus();
    focusedCardControl.current = null;
  }, [work]);

  useEffect(() => {
    if (!highlightTaskId || !work || taskOpener) return;
    let clear: number | undefined;
    const timer = window.setTimeout(() => {
      const card = document.querySelector<HTMLElement>(
        `[data-hideout-task-id="${CSS.escape(highlightTaskId)}"]`,
      );
      if (!card) return;
      if (editor !== "open") {
        card.scrollIntoView({
          block: "nearest",
          behavior: window.matchMedia("(prefers-reduced-motion: reduce)")
            .matches
            ? "instant"
            : "smooth",
        });
      }
      clear = window.setTimeout(() => setHighlightTaskId(null), 1_800);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      if (clear !== undefined) window.clearTimeout(clear);
    };
  }, [editor, highlightTaskId, taskOpener, work]);

  const weeklyItems = work?.items ?? [];
  const completed = weeklyItems.filter(isComplete);
  const remaining = weeklyItems.filter((item) => !isComplete(item));
  const unmatched = work?.agents ?? [];

  useEffect(() => {
    const element = list.current;
    if (!element) return;
    const measure = () =>
      setLongList(element.offsetHeight > window.innerHeight);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  const projectTargets = new Map<string, { name: string; target: string }>();
  for (const item of remaining) {
    if (
      item.kind === "review" ||
      !item.project ||
      projectTargets.has(item.project.id)
    )
      continue;
    projectTargets.set(item.project.id, {
      name: item.project.name,
      target: "weekly-" + item.kind + "-" + item.id,
    });
  }
  const parents = new Map(recentParents.map((p) => [p.value, p.label]));
  for (const item of weeklyItems) {
    if (item.kind === "review") continue;
    if (item.project)
      parents.set("project:" + item.project.id, item.project.name);
    if (item.kind === "quest") parents.set("quest:" + item.id, item.title);
    if (item.kind === "task" && item.group)
      parents.set("quest:" + item.group.id, item.group.title);
  }
  const rolled = Boolean(openedWeek && work && openedWeek !== work.weekStart);
  const duplicate = weeklyItems
    .flatMap((item) =>
      item.kind === "task" ? [item] : item.kind === "quest" ? item.tasks : [],
    )
    .find(
      (task) =>
        task.title.trim().toLocaleLowerCase() ===
        taskTitle.trim().toLocaleLowerCase(),
    );
  async function undoCompletion() {
    if (!completedTask || undoing) return;
    setUndoing(true);
    try {
      const response = await fetch(`/api/tasks/${completedTask.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          version: completedTask.version,
          status: completedTask.previousStatus,
        }),
      });
      const result = (await response.json().catch(() => null)) as {
        error?: string;
      } | null;
      if (!response.ok)
        throw new Error(result?.error ?? "Could not undo completion.");
      setCompletedTask(null);
      showTaskNotice(`Restored “${completedTask.title}”.`);
      await refresh();
    } catch (cause) {
      showTaskNotice(
        cause instanceof Error ? cause.message : "Could not undo completion.",
      );
    } finally {
      setUndoing(false);
    }
  }

  return (
    <>
      <section className="hideout-work" aria-labelledby="this-week-heading">
        <div className="hideout-week-heading">
          <div>
            <h2 ref={weekHeading} id="this-week-heading" tabIndex={-1}>
              This week
            </h2>
            {work && (
              <p>
                <span className="hideout-week-date">
                  {formatWeek(work.weekStart)}
                </span>
                <span className="hideout-week-progress">
                  {work.taskProgress.completed} of {work.taskProgress.total}{" "}
                  {work.taskProgress.total === 1 ? "task" : "tasks"} complete
                </span>
              </p>
            )}
          </div>
          <div className="hideout-week-actions">
            <button
              type="button"
              className="secondary-button"
              aria-expanded={editor === "open"}
              aria-controls="weekly-shortlist"
              onClick={() => setEditor(editor === "open" ? "closed" : "open")}
            >
              {editor === "open" ? "Close editor" : "Edit week"}
            </button>
            <button
              type="button"
              className="secondary-button hideout-add-task"
              aria-label="Add task to this week"
              aria-haspopup="dialog"
              onClick={(event) => {
                setTaskTitle("");
                setBatchTitles([]);
                setOpenedWeek(work?.weekStart ?? "");
                setTargetWeek("");
                setParentChoice("");
                try {
                  const saved: unknown = JSON.parse(
                    localStorage.getItem("momentum.weekly.parents") ?? "[]",
                  );
                  setRecentParents(
                    Array.isArray(saved)
                      ? saved
                          .filter(
                            (p) =>
                              p &&
                              typeof p.value === "string" &&
                              typeof p.label === "string",
                          )
                          .slice(0, 8)
                      : [],
                  );
                } catch {
                  setRecentParents([]);
                }
                setOpenAfterCreate(false);
                setTaskOpener(event.currentTarget);
              }}
            >
              <Plus size={20} aria-hidden="true" />
            </button>
          </div>
        </div>
        <div id="weekly-shortlist">
          {editor && (
            <div hidden={editor !== "open"}>
              <WeeklyShortlistPanel
                onSaved={refresh}
                currentWeekStart={work?.weekStart}
              />
            </div>
          )}
        </div>
        {error && (
          <div className="hideout-work-message">
            <p role="alert">
              {error}{" "}
              {lastRefresh && (
                <>
                  Last updated{" "}
                  <time dateTime={lastRefresh.toISOString()}>
                    {lastRefresh.toLocaleTimeString()}
                  </time>
                  .
                </>
              )}
            </p>
            <button
              className="secondary-button"
              type="button"
              onClick={() => void refresh()}
            >
              Retry
            </button>
          </div>
        )}
        {completedTask && (
          <div className="hideout-work-message" role="status">
            <span>Marked “{completedTask.title}” complete.</span>
            <button
              className="secondary-button"
              type="button"
              onClick={() => void undoCompletion()}
              disabled={undoing}
            >
              {undoing ? "Restoring…" : "Undo"}
            </button>
          </div>
        )}
        {!work && !error && <p role="status">Loading this week…</p>}
        {longList && projectTargets.size > 0 && (
          <label>
            Jump to project
            <select
              defaultValue=""
              onChange={(event) => {
                document.getElementById(event.currentTarget.value)?.focus();
                event.currentTarget.value = "";
              }}
            >
              <option value="">Choose project</option>
              {[...projectTargets.entries()].map(([id, project]) => (
                <option key={id} value={project.target}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="hideout-work-items" ref={list}>
          {(unmatched.length > 0 || remaining.length > 0) && (
            <ol className="hideout-card-list">
              {remaining.map((item) => (
                <li
                  id={"weekly-" + item.kind + "-" + item.id}
                  tabIndex={-1}
                  key={`${item.kind}:${item.id}`}
                >
                  <HideoutWorkCard
                    item={item}
                    refresh={refresh}
                    weekStart={work?.weekStart}
                    expectedVersion={work?.weekVersion}
                    onCompleted={setCompletedTask}
                    highlightTaskId={highlightTaskId}
                  />
                </li>
              ))}
            </ol>
          )}
          {unmatched.length > 0 && (
            <section
              className="hideout-off-week"
              aria-labelledby="off-week-heading"
            >
              <h3 id="off-week-heading">Agent work outside this week</h3>
              <ol className="hideout-card-list">
                {unmatched.map((agent) => (
                  <li key={agent.runId}>
                    <HideoutAgentCard agent={agent} onChange={refresh} />
                  </li>
                ))}
              </ol>
            </section>
          )}
          {work && weeklyItems.length === 0 && (
            <p className="hideout-work-message">
              No tasks, quests, or reviews planned this week.
            </p>
          )}
          {completed.length > 0 && (
            <details className="hideout-completed">
              <summary>
                Completed ({completed.length})
                <ChevronDown size={16} aria-hidden="true" />
              </summary>
              <ul className="hideout-card-list">
                {completed.map((item) => (
                  <li key={`${item.kind}:${item.id}`}>
                    <HideoutWorkCard
                      item={item}
                      refresh={refresh}
                      weekStart={work?.weekStart}
                      expectedVersion={work?.weekVersion}
                      onCompleted={setCompletedTask}
                      highlightTaskId={highlightTaskId}
                    />
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      </section>
      {taskOpener && (
        <WorkspaceForm
          title="New task for this week"
          opener={taskOpener}
          onClose={closeTaskForm}
          submitLabel="Create task"
          repeatable
          onSubmit={async (fields, requestId) => {
            if (rolled && !targetWeek)
              throw new Error(
                "Choose a destination week before creating the task.",
              );
            const [kind, parentId] = parentChoice.split(":");
            const result = await workspaceWrite("/api/tasks", "POST", {
              ...(kind === "project"
                ? { projectId: parentId }
                : kind === "quest"
                  ? { questGroupId: parentId }
                  : {}),
              requestId,
              title: field(fields, "title"),
              notes: field(fields, "notes"),
              addToThisWeek: true,
              expectedWeekStart: rolled
                ? targetWeek
                : openedWeek || work?.weekStart,
              previousWeekConfirmed: rolled && targetWeek === openedWeek,
            });
            if (result?.task?.id) {
              if (parentChoice) {
                const next = [
                  {
                    value: parentChoice,
                    label: parents.get(parentChoice) ?? "Parent",
                  },
                  ...recentParents.filter((p) => p.value !== parentChoice),
                ].slice(0, 8);
                setRecentParents(next);
                try {
                  localStorage.setItem(
                    "momentum.weekly.parents",
                    JSON.stringify(next),
                  );
                } catch {}
              }
              setHighlightTaskId(result.task.id);
              setBatchTitles((titles) => [...titles, field(fields, "title")]);
              setTaskTitle("");
              if (openAfterCreate) {
                closeTaskForm();
                router.push("/tasks/" + encodeURIComponent(result.task.id));
              }
            }
            showTaskNotice("Task added to this week");
            router.refresh();
            void refreshCurrentWeeklySelection().catch(refresh);
            return { message: "Task added to this week." };
          }}
        >
          {rolled && work && (
            <label>
              The week changed. Choose the task’s destination
              <select
                name="destinationWeek"
                required
                value={targetWeek}
                onChange={(event) => setTargetWeek(event.target.value)}
              >
                <option value="">Choose week</option>
                <option value={work.weekStart}>
                  {formatWeek(work.weekStart)} (current)
                </option>
                <option value={openedWeek}>
                  {formatWeek(openedWeek)} (original)
                </option>
              </select>
            </label>
          )}
          {parents.size > 0 && (
            <label>
              Parent
              <select
                name="parent"
                value={parentChoice}
                onChange={(event) => setParentChoice(event.target.value)}
              >
                <option value="">No parent</option>
                {[...parents].map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                    {recentParents.some((p) => p.value === id)
                      ? " (recent)"
                      : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
          {work && !rolled && (
            <p className="modal-lede">Adds to {formatWeek(work.weekStart)}.</p>
          )}
          <label>
            Task title
            <input
              name="title"
              required
              value={taskTitle}
              onChange={(event) => setTaskTitle(event.target.value)}
            />
          </label>
          {duplicate && (
            <p role="status">
              Already in this week:{" "}
              <Link href={"/tasks/" + duplicate.id}>{duplicate.title}</Link>
            </p>
          )}
          {batchTitles.length > 0 && (
            <details>
              <summary>Added this session ({batchTitles.length})</summary>
              <ul>
                {batchTitles.map((title, index) => (
                  <li key={index}>{title}</li>
                ))}
              </ul>
            </details>
          )}
          <label>
            <input
              type="checkbox"
              checked={openAfterCreate}
              onChange={(event) => setOpenAfterCreate(event.target.checked)}
            />
            Open task after creating
          </label>
          <label>
            Notes (optional)
            <textarea name="notes" rows={3} />
          </label>
        </WorkspaceForm>
      )}
      <SuccessToast message={taskNotice} />
    </>
  );
}
