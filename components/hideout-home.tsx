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
import type {
  HideoutWork,
  HideoutWorkAgentCard,
  HideoutWorkItem,
} from "../lib/hideout-work";
import {
  refreshCurrentWeeklySelection,
  weeklyChangeEvent,
} from "../lib/weekly-shortlist";
import type { Task } from "../lib/workspace";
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

export function HideoutHome({
  taskChoices,
}: {
  taskChoices: Pick<Task, "id" | "title" | "status">[] | null;
}) {
  const router = useRouter();
  const [work, setWork] = useState<HideoutWork | null>(null);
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
  const list = useRef<HTMLDivElement>(null);
  const weekHeading = useRef<HTMLHeadingElement>(null);
  const focusedCardControl = useRef<HTMLElement | null>(null);

  const refresh = useCallback(async () => {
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
    const interval = window.setInterval(
      () => {
        if (!document.hidden && !request.current) void refresh();
      },
      hasActiveAgent ? 5_000 : 15_000,
    );
    return () => window.clearInterval(interval);
  }, [hasActiveAgent, refresh]);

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
              onClick={(event) => setTaskOpener(event.currentTarget)}
            >
              <Plus size={20} aria-hidden="true" />
            </button>
          </div>
        </div>
        <div id="weekly-shortlist">
          {editor && (
            <div hidden={editor !== "open"}>
              {taskChoices ? (
                <WeeklyShortlistPanel
                  tasks={taskChoices}
                  onSaved={refresh}
                  currentWeekStart={work?.weekStart}
                />
              ) : (
                <div className="hideout-work-message">
                  <p role="alert">The list editor could not be loaded.</p>
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => router.refresh()}
                  >
                    Try editor again
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
        {error && (
          <div className="hideout-work-message">
            <p role="alert">{error}</p>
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
        <div className="hideout-work-items" ref={list}>
          {(unmatched.length > 0 || remaining.length > 0) && (
            <ol className="hideout-card-list">
              {remaining.map((item) => (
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
            const result = await workspaceWrite("/api/tasks", "POST", {
              requestId,
              title: field(fields, "title"),
              notes: field(fields, "notes"),
              addToThisWeek: true,
              expectedWeekStart: work?.weekStart,
            });
            if (result?.task?.id) setHighlightTaskId(result.task.id);
            showTaskNotice("Task added to this week");
            router.refresh();
            void refreshCurrentWeeklySelection().catch(refresh);
            return { message: "Task added to this week." };
          }}
        >
          {work && (
            <p className="modal-lede">Adds to {formatWeek(work.weekStart)}.</p>
          )}
          <label>
            Task title
            <input name="title" required />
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
