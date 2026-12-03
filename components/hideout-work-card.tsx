"use client";

import { Bot, Check, ChevronDown } from "lucide-react";
import Link from "next/link";
import { LinkifiedText } from "./linkified-text";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import type {
  HideoutWorkAgentCard,
  HideoutWorkItem,
  HideoutWorkProject,
  HideoutWorkReview,
  HideoutWorkTask,
} from "../lib/hideout-work";
import {
  currentWeeklyUrl,
  weeklyChangeEvent,
  type WeeklyWeek,
} from "../lib/weekly-shortlist";
import { workspaceLabel } from "../lib/workspace";
import { QuestSimulationAssignment, SimulationRun } from "./simulation-run";
import { WeeklyContext } from "./weekly-work-context";

function RemoveWeeklyEntry({
  kind,
  id,
  weekStart,
  expectedVersion,
  refresh,
}: {
  kind: HideoutWorkItem["kind"];
  id: string;
  weekStart?: string;
  expectedVersion?: number;
  refresh: () => Promise<void>;
}) {
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  if (!weekStart || expectedVersion == null) return null;

  async function remove() {
    if (pending.current) return;
    pending.current = true;
    setRemoving(true);
    setError("");
    try {
      const response = await fetch(currentWeeklyUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "remove",
          weekStart,
          expectedVersion,
          item: { kind, id },
        }),
      });
      const result = (await response.json().catch(() => null)) as {
        error?: string;
        week?: WeeklyWeek;
      } | null;
      if (result?.week) {
        window.dispatchEvent(
          new CustomEvent(weeklyChangeEvent, { detail: result.week }),
        );
      }
      if (response.ok || response.status === 409) await refresh();
      if (!response.ok)
        throw new Error(
          result?.error ?? "Could not remove this item from the week.",
        );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not remove this item from the week.",
      );
    } finally {
      pending.current = false;
      setRemoving(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="secondary-button"
        aria-disabled={removing}
        onClick={() => void remove()}
      >
        {removing ? "Removing…" : "Remove from this week"}
      </button>
      {error && (
        <p className="workspace-notice hideout-card-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

const dueDate = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

function Card({
  title,
  meta,
  kind,
  taskId,
  highlight,
  action,
  children,
}: {
  title: string;
  meta: string;
  kind: "task" | "quest" | "review" | "agent";
  taskId?: string;
  highlight?: boolean;
  action?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);

  return (
    <article
      className={`hideout-card hideout-card-${kind}${highlight ? " hideout-card-highlight" : ""}`}
      data-hideout-task-id={taskId}
    >
      <div className="hideout-card-heading">
        <button
          type="button"
          className="hideout-card-disclosure"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((value) => !value)}
        >
          {kind === "agent" && <Bot size={19} aria-hidden="true" />}
          <span className="hideout-card-title">
            <strong>{title}</strong>
            <small aria-live={kind === "agent" ? "polite" : undefined}>
              {meta}
            </small>
          </span>
          <ChevronDown size={16} aria-hidden="true" />
        </button>
        {action}
      </div>
      <div id={id} className="hideout-card-details" hidden={!open}>
        {open && children}
      </div>
    </article>
  );
}

function ProjectLink({ project }: { project: HideoutWorkProject | null }) {
  return project ? (
    <Link href={`/quests/projects/${project.id}`}>{project.name}</Link>
  ) : null;
}

export function HideoutAgentCard({
  agent,
  onChange,
}: {
  agent: HideoutWorkAgentCard;
  onChange: () => void;
}) {
  const status =
    agent.action === "approve"
      ? "Needs approval"
      : agent.action === "review"
        ? "Ready to review"
        : agent.status === "queued"
          ? "Queued"
          : agent.status === "running"
            ? "Running"
            : `${agent.status[0].toUpperCase()}${agent.status.slice(1)}`;
  return (
    <Card
      kind="agent"
      title={agent.agentName}
      meta={`${status} · ${agent.taskTitle} · Updated ${new Date(agent.updatedAt).toLocaleTimeString()}`}
    >
      {agent.action === "approve" || agent.action === "review" ? (
        <SimulationRun runId={agent.runId} onReviewed={onChange} />
      ) : (
        <div className="hideout-agent-progress">
          {agent.error && <p>{agent.error}</p>}
          <div className="hideout-card-links">
            <Link href={`/runs/${encodeURIComponent(agent.runId)}`}>
              Open run
            </Link>
          </div>
        </div>
      )}
    </Card>
  );
}

function ReviewCard({
  review,
  refresh,
  weekStart,
  expectedVersion,
}: {
  review: HideoutWorkReview;
  refresh: () => Promise<void>;
  weekStart?: string;
  expectedVersion?: number;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function complete() {
    if (saving || review.status === "completed" || review.status === "skipped")
      return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch(currentWeeklyUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "outcome",
          reviewItemId: review.id,
          weekStart: review.weekStart,
          position: review.weekPosition,
          reviewEnrollmentId: review.reviewEnrollmentId,
          outcome: "complete",
          requestId: crypto.randomUUID(),
        }),
      });
      const result = (await response.json().catch(() => null)) as {
        error?: string;
      } | null;
      if (!response.ok)
        throw new Error(result?.error ?? "Could not complete this review.");
      await refresh();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not complete this review.",
      );
    } finally {
      setSaving(false);
    }
  }
  const meta = [
    review.status === "pending"
      ? "Needs review"
      : workspaceLabel(review.status),
    review.dueOn ? `Due ${review.dueOn}` : null,
    review.outcome
      ? review.outcome === "requeue"
        ? "Ready to review"
        : review.outcome === "defer"
          ? "Deferred previously"
          : workspaceLabel(review.outcome)
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      <Card
        kind="review"
        title={review.title}
        meta={meta}
        action={
          review.status === "completed" ? (
            <span className="hideout-done">
              <Check size={17} aria-hidden="true" />
              <span className="sr-only">Done</span>
            </span>
          ) : review.status !== "skipped" ? (
            <button
              className="secondary-button hideout-done"
              type="button"
              aria-label={
                saving ? `Saving… ${review.title}` : `Mark ${review.title} done`
              }
              aria-disabled={saving}
              disabled={!review.reviewEnrollmentId}
              onClick={() => void complete()}
            >
              <Check size={17} aria-hidden="true" />
            </button>
          ) : null
        }
      >
        <p>This note is in your weekly review list.</p>
        {review.history.length > 0 && (
          <details>
            <summary>Review history ({review.history.length})</summary>
            <ul>
              {review.history.map((entry, index) => (
                <li key={`${entry.occurredAt}:${entry.outcome}:${index}`}>
                  {entry.outcome}
                  {entry.reason ? ` · ${entry.reason}` : ""}
                </li>
              ))}
            </ul>
          </details>
        )}
        <div className="hideout-card-links">
          <Link href={`/library/${review.id}`}>Open note</Link>
          <Link href={`/movement/review?item=${review.id}`}>Review note</Link>
        </div>
        <RemoveWeeklyEntry
          kind="review"
          id={review.id}
          weekStart={weekStart}
          expectedVersion={expectedVersion}
          refresh={refresh}
        />
      </Card>
      {error && (
        <p className="workspace-notice hideout-card-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

function TaskCard({
  task,
  refresh,
  weekStart,
  expectedVersion,
  onCompleted,
  highlightTaskId,
}: {
  task: HideoutWorkTask;
  refresh: () => Promise<void>;
  weekStart?: string;
  expectedVersion?: number;
  onCompleted?: (task: {
    id: string;
    version: number;
    previousStatus: string;
    title: string;
  }) => void;
  highlightTaskId?: string | null;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const operation = useRef(false);
  const blocker = task.prerequisiteBlocked
    ? "Waiting on prerequisites"
    : task.openRunId
      ? "Resolve the open run"
      : task.project?.state === "archived"
        ? "Project archived"
        : null;
  const meta = [
    task.project?.name,
    blocker ??
      (task.blockedReason && task.status !== "done"
        ? "Blocked"
        : workspaceLabel(task.status)),
    task.estimateMinutes && `${task.estimateMinutes} min`,
    task.targetEndDate &&
      `Due ${dueDate.format(new Date(`${task.targetEndDate}T00:00:00Z`))}`,
  ]
    .filter(Boolean)
    .join(" · ");

  async function complete() {
    if (operation.current || blocker) return;
    operation.current = true;
    setSaving(true);
    setError("");
    try {
      const response = await fetch(`/api/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: task.version, status: "done" }),
      });
      const result = (await response.json().catch(() => null)) as {
        error?: string;
        task?: { status: string; version?: number };
      } | null;
      if (!response.ok || result?.task?.status !== "done") {
        throw new Error(
          response.status === 409
            ? "This task changed. Review the current state and try again."
            : (result?.error ?? "Could not confirm task completion."),
        );
      }
      if (result.task && typeof result.task.version === "number") {
        onCompleted?.({
          id: task.id,
          version: result.task.version,
          previousStatus: task.status,
          title: task.title,
        });
      }
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not complete this task.",
      );
    } finally {
      await refresh();
      operation.current = false;
      setSaving(false);
    }
  }

  return (
    <>
      <Card
        kind="task"
        title={task.title}
        meta={meta}
        taskId={task.id}
        highlight={highlightTaskId === task.id}
        action={
          <div className="hideout-card-actions">
            {task.status === "done" ? (
              <span className="hideout-done">
                <Check size={17} aria-hidden="true" />
                <span className="sr-only">Done</span>
              </span>
            ) : (
              <button
                className="secondary-button hideout-done"
                type="button"
                aria-label={
                  saving ? `Saving… ${task.title}` : `Mark ${task.title} done`
                }
                aria-disabled={saving}
                disabled={Boolean(blocker)}
                onClick={() => void complete()}
              >
                <Check size={17} aria-hidden="true" />
              </button>
            )}
            <QuestSimulationAssignment
              questId={task.id}
              disabledReason={
                task.status === "done" ? "Task completed" : undefined
              }
              iconOnly
              label={`Assign ${task.title} to Generalist`}
              onSaved={() => void refresh()}
            />
          </div>
        }
      >
        {task.notes && (
          <p className="hideout-work-notes">
            <LinkifiedText text={task.notes} />
          </p>
        )}
        <WeeklyContext kind="task" id={task.id} />
        {task.blockedReason && <p>{task.blockedReason}</p>}
        {task.prerequisites.length > 0 && (
          <div>
            <strong>Prerequisites</strong>
            <ul>
              {task.prerequisites.map((prerequisite) => (
                <li key={prerequisite.id}>
                  <Link href={`/tasks/${prerequisite.id}`}>
                    {prerequisite.title}
                  </Link>{" "}
                  · {workspaceLabel(prerequisite.status)}
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="hideout-card-links">
          {task.openRunId && (
            <Link href={`/runs/${task.openRunId}`}>Open run</Link>
          )}
          <Link href={`/tasks/${task.id}`}>View task</Link>
          <ProjectLink project={task.project} />
        </div>
        <RemoveWeeklyEntry
          kind="task"
          id={task.id}
          weekStart={weekStart}
          expectedVersion={expectedVersion}
          refresh={refresh}
        />
      </Card>
      {error && (
        <p className="workspace-notice hideout-card-error" role="alert">
          {error}
        </p>
      )}
      {task.agents.map((agent) => (
        <HideoutAgentCard key={agent.runId} agent={agent} onChange={refresh} />
      ))}
    </>
  );
}

export function HideoutWorkCard({
  item,
  refresh,
  weekStart,
  expectedVersion,
  onCompleted,
  highlightTaskId,
}: {
  item: HideoutWorkItem;
  refresh: () => Promise<void>;
  weekStart?: string;
  expectedVersion?: number;
  onCompleted?: (task: {
    id: string;
    version: number;
    previousStatus: string;
    title: string;
  }) => void;
  highlightTaskId?: string | null;
}) {
  if (item.kind === "review")
    return (
      <ReviewCard
        review={item}
        refresh={refresh}
        weekStart={weekStart}
        expectedVersion={expectedVersion}
      />
    );
  if (item.kind === "task")
    return (
      <TaskCard
        task={item}
        refresh={refresh}
        weekStart={weekStart}
        expectedVersion={expectedVersion}
        onCompleted={onCompleted}
        highlightTaskId={highlightTaskId}
      />
    );

  return (
    <QuestCard
      item={item}
      refresh={refresh}
      weekStart={weekStart}
      expectedVersion={expectedVersion}
      onCompleted={onCompleted}
    />
  );
}

function QuestCard({
  item,
  refresh,
  weekStart,
  expectedVersion,
  onCompleted,
  highlightTaskId,
}: {
  item: Extract<HideoutWorkItem, { kind: "quest" }>;
  refresh: () => Promise<void>;
  weekStart?: string;
  expectedVersion?: number;
  onCompleted?: (task: {
    id: string;
    version: number;
    previousStatus: string;
    title: string;
  }) => void;
  highlightTaskId?: string | null;
}) {
  const meta = [
    item.project?.name,
    `${item.progress.completed} of ${item.progress.total} tasks done`,
    item.agentCount > 0 &&
      `${item.agentCount} agent ${item.agentCount === 1 ? "run" : "runs"}`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Card kind="quest" title={item.title} meta={meta}>
      {item.notes && <p className="hideout-work-notes">{item.notes}</p>}
      <WeeklyContext kind="quest" id={item.id} />
      {item.tasks.length > 0 ? (
        <ul className="hideout-card-list">
          {item.tasks.map((task) => (
            <li key={task.id}>
              <TaskCard
                task={task}
                refresh={refresh}
                onCompleted={onCompleted}
                highlightTaskId={highlightTaskId}
              />
            </li>
          ))}
        </ul>
      ) : (
        <p>No tasks in this quest.</p>
      )}
      <div className="hideout-card-links">
        <Link href={`/quests/${item.id}`}>View quest</Link>
        <ProjectLink project={item.project} />
      </div>
      <RemoveWeeklyEntry
        kind="quest"
        id={item.id}
        weekStart={weekStart}
        expectedVersion={expectedVersion}
        refresh={refresh}
      />
    </Card>
  );
}
