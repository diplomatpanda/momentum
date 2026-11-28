"use client";

import { Bot, Check, ChevronDown } from "lucide-react";
import Link from "next/link";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import type {
  HideoutWorkAgentCard,
  HideoutWorkItem,
  HideoutWorkProject,
  HideoutWorkReview,
  HideoutWorkTask,
} from "../lib/hideout-work";
import { workspaceLabel } from "../lib/workspace";
import { SimulationRun } from "./simulation-run";
import { WeeklyContext } from "./weekly-work-context";

const dueDate = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

function Card({
  title,
  meta,
  kind,
  action,
  children,
}: {
  title: string;
  meta: string;
  kind: "task" | "quest" | "review" | "agent";
  action?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);

  return (
    <article className={`hideout-card hideout-card-${kind}`}>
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
            <small>{meta}</small>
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
  const approval = agent.action === "approve";
  const status = approval ? "Needs approval" : "Ready to review";
  return (
    <Card
      kind="agent"
      title={agent.agentName}
      meta={`${status} · ${agent.taskTitle}`}
    >
      <SimulationRun runId={agent.runId} onReviewed={onChange} />
    </Card>
  );
}

function ReviewCard({
  review,
  refresh,
}: {
  review: HideoutWorkReview;
  refresh: () => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function complete() {
    if (saving || review.status === "completed") return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch(
        `/api/weekly-shortlist?date=${encodeURIComponent(new Date().toISOString().slice(0, 10))}`,
        {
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
        },
      );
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
    review.status === "completed" ? "Completed" : "Needs review",
    review.dueOn ? `Due ${review.dueOn}` : null,
    review.outcome ? `Last outcome: ${review.outcome}` : null,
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
              <Check size={17} aria-hidden="true" /> Done
            </span>
          ) : (
            <button
              className="secondary-button hideout-done"
              type="button"
              disabled={saving}
              onClick={() => void complete()}
            >
              <Check size={17} aria-hidden="true" />{" "}
              {saving ? "Saving…" : "Done"}
            </button>
          )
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
}: {
  task: HideoutWorkTask;
  refresh: () => Promise<void>;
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
        task?: { status: string };
      } | null;
      if (!response.ok || result?.task?.status !== "done") {
        throw new Error(
          response.status === 409
            ? "This task changed. Review the current state and try again."
            : (result?.error ?? "Could not confirm task completion."),
        );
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
        action={
          task.status === "done" ? (
            <span className="hideout-done">
              <Check size={17} aria-hidden="true" /> Done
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
              <Check size={17} aria-hidden="true" />{" "}
              {saving ? "Saving…" : "Done"}
            </button>
          )
        }
      >
        {task.notes && <p className="hideout-work-notes">{task.notes}</p>}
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
}: {
  item: HideoutWorkItem;
  refresh: () => Promise<void>;
}) {
  if (item.kind === "review")
    return <ReviewCard review={item} refresh={refresh} />;
  if (item.kind === "task") return <TaskCard task={item} refresh={refresh} />;

  const meta = [
    item.project?.name,
    `${item.progress.completed} of ${item.progress.total} tasks done`,
    item.agentCount > 0 &&
      `${item.agentCount} ${item.agentCount === 1 ? "run needs" : "runs need"} attention`,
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
              <TaskCard task={task} refresh={refresh} />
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
    </Card>
  );
}
