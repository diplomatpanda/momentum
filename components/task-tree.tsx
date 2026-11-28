"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  Flag,
  Plus,
  RotateCcw,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import {
  currentWeeklyUrl,
  WEEKLY_MANUAL_LIMIT,
  weeklyChangeEvent,
  type WeeklyItemRef,
} from "../lib/weekly-shortlist";
import {
  workspaceLabel,
  type Project,
  type Quest,
  type QuestGroup,
} from "../lib/workspace";

type Week = { weekStart: string; version: number; items: WeeklyItemRef[] };

type TaskTreeProps = {
  tasks: Quest[];
  archivedTasks?: Quest[];
  projects: Project[];
  groups: QuestGroup[];
  controls: ReactNode;
  contextLink?: ReactNode;
  showList: boolean;
  children: ReactNode;
};

type TaskTreeNode =
  | {
      kind: "project" | "group";
      isSubproject?: boolean;
      id: string;
      title: string;
      children: TaskTreeNode[];
    }
  | { kind: "task"; id: string; task: Quest };

function taskKey(id: string) {
  return `task:${id}`;
}
function groupKey(id: string) {
  return `group:${id}`;
}
function projectKey(id: string) {
  return `project:${id}`;
}

function treeOrder<T extends { id: string }>(
  items: T[],
  title: (item: T) => string,
) {
  return [...items].sort(
    (a, b) =>
      title(a).localeCompare(title(b), undefined, { sensitivity: "base" }) ||
      a.id.localeCompare(b.id),
  );
}

function useWeeklySelection() {
  const [week, setWeek] = useState<Week | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [message, setMessage] = useState("");

  const acceptWeek = useCallback((next: Week) => {
    setWeek((current) =>
      current &&
      (current.weekStart > next.weekStart ||
        (current.weekStart === next.weekStart &&
          current.version > next.version))
        ? current
        : next,
    );
  }, []);

  const refresh = useCallback(async () => {
    const response = await fetch(currentWeeklyUrl, { cache: "no-store" });
    if (!response.ok) throw new Error("Weekly list unavailable");
    const value = (await response.json()).week as Week;
    acceptWeek(value);
    return value;
  }, [acceptWeek]);

  useEffect(() => {
    let active = true;
    const read = () => {
      if (document.hidden) return;
      void refresh().catch(
        () => active && setMessage("Weekly list unavailable."),
      );
    };
    const changed = (event: Event) => {
      const next = (event as CustomEvent<Week>).detail;
      if (next?.items) acceptWeek(next);
    };
    void read();
    const timer = window.setInterval(read, 60_000);
    window.addEventListener("focus", read);
    window.addEventListener(weeklyChangeEvent, changed);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", read);
      window.removeEventListener(weeklyChangeEvent, changed);
    };
  }, [acceptWeek, refresh]);

  const add = async (task: Quest) => {
    if (
      !week ||
      pending ||
      week.items.some((item) => item.kind === "task" && item.id === task.id)
    )
      return;
    if (week.items.length >= WEEKLY_MANUAL_LIMIT) {
      setMessage("This Week is full. Remove an item before adding another.");
      return;
    }
    setPending(task.id);
    setMessage("");
    try {
      const response = await fetch(currentWeeklyUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "add",
          weekStart: week.weekStart,
          expectedVersion: week.version,
          item: { kind: "task", id: task.id },
        }),
      });
      const body = await response.json();
      if (body.week) acceptWeek(body.week);
      if (!response.ok)
        throw new Error(body.error ?? "This Week changed. Try again.");
      window.dispatchEvent(
        new CustomEvent(weeklyChangeEvent, { detail: body.week }),
      );
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "This Week is unavailable. Try again.",
      );
    } finally {
      setPending(null);
    }
  };

  return { week, pending, message, add, refresh };
}

function buildTree(tasks: Quest[], projects: Project[], groups: QuestGroup[]) {
  const taskByGroup = new Map<string, Quest[]>();
  const ungrouped = new Map<string, Quest[]>();
  for (const task of tasks) {
    if (
      task.questGroupId &&
      groups.some((group) => group.id === task.questGroupId && !group.archived)
    ) {
      const list = taskByGroup.get(task.questGroupId) ?? [];
      list.push(task);
      taskByGroup.set(task.questGroupId, list);
    } else {
      const key = task.projectId ?? "none";
      const list = ungrouped.get(key) ?? [];
      list.push(task);
      ungrouped.set(key, list);
    }
  }
  const activeGroups = groups.filter((group) => !group.archived);
  const groupNode = (group: QuestGroup): TaskTreeNode | null => {
    const children = treeOrder(
      taskByGroup.get(group.id) ?? [],
      (task) => task.title,
    ).map((task) => ({ kind: "task" as const, id: task.id, task }));
    return children.length
      ? { kind: "group", id: group.id, title: group.title, children }
      : null;
  };
  const projectMap = new Map(projects.map((project) => [project.id, project]));
  const groupsForProject = (projectId: string | null) =>
    treeOrder(
      activeGroups.filter((group) => group.projectId === projectId),
      (group) => group.title,
    )
      .map(groupNode)
      .filter((group): group is TaskTreeNode => group !== null);
  const projectChildren = (
    parentId: string | null,
    stack = new Set<string>(),
  ): TaskTreeNode[] =>
    treeOrder(
      projects.filter((project) => {
        const parent =
          project.parentProjectId && projectMap.has(project.parentProjectId)
            ? project.parentProjectId
            : null;
        return parent === parentId && !stack.has(project.id);
      }),
      (project) => project.name,
    )
      .map((project): TaskTreeNode | null => {
        const children = [
          ...projectChildren(project.id, new Set([...stack, project.id])),
          ...groupsForProject(project.id),
          ...treeOrder(
            ungrouped.get(project.id) ?? [],
            (task) => task.title,
          ).map((task) => ({ kind: "task" as const, id: task.id, task })),
        ];
        return children.length
          ? {
              kind: "project" as const,
              isSubproject: project.parentProjectId !== null,
              id: project.id,
              title: project.name,
              children,
            }
          : null;
      })
      .filter((project): project is TaskTreeNode => project !== null);
  const noProjectChildren: TaskTreeNode[] = [
    ...groupsForProject(null),
    ...treeOrder(ungrouped.get("none") ?? [], (task) => task.title).map(
      (task) => ({
        kind: "task" as const,
        id: task.id,
        task,
      }),
    ),
  ];
  return { roots: projectChildren(null), noProjectChildren };
}

function countTasks(node: TaskTreeNode): number {
  return node.kind === "task"
    ? 1
    : node.children.reduce((total, child) => total + countTasks(child), 0);
}

export function TaskTree({
  tasks,
  archivedTasks = [],
  projects,
  groups,
  controls,
  contextLink,
  showList,
  children,
}: TaskTreeProps) {
  const [localMutations, setLocalMutations] = useState<Record<string, Quest>>(
    {},
  );
  const { activeTasks, archived } = useMemo(() => {
    const items = [...tasks, ...archivedTasks].map((task) => {
      const mutation = localMutations[task.id];
      return mutation && mutation.version > task.version ? mutation : task;
    });
    return {
      activeTasks: items.filter((task) => !task.archivedAt),
      archived: items.filter((task) => task.archivedAt),
    };
  }, [tasks, archivedTasks, localMutations]);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [details, setDetails] = useState<Record<string, boolean>>({});
  const [notice, setNotice] = useState("");
  const [lastArchived, setLastArchived] = useState<Quest | null>(null);
  const focusPosition = useRef<number | null>(null);
  const weekly = useWeeklySelection();
  const router = useRouter();
  const tree = useMemo(
    () => buildTree(activeTasks, projects, groups),
    [activeTasks, groups, projects],
  );
  const nodes = useMemo(() => {
    const roots = [...tree.roots];
    if (tree.noProjectChildren.length) {
      roots.push({
        kind: "project",
        id: "none",
        title: "No project",
        children: tree.noProjectChildren,
      });
    }
    return roots;
  }, [tree]);

  useEffect(() => {
    if (focusPosition.current === null) return;
    const buttons = [
      ...document.querySelectorAll<HTMLElement>("[data-task-row]"),
    ];
    const index = focusPosition.current ?? 0;
    focusPosition.current = null;
    (
      buttons[Math.min(index, buttons.length - 1)] ??
      document.querySelector<HTMLElement>("[data-tree-toggle]") ??
      document.querySelector<HTMLElement>(".workspace-task-controls select")
    )?.focus();
  }, [activeTasks]);

  const toggle = (key: string) =>
    setOpen((current) => ({ ...current, [key]: !current[key] }));
  const expandAll = () => {
    const next: Record<string, boolean> = {};
    const visit = (node: TaskTreeNode) => {
      if (node.kind !== "task") {
        next[
          node.kind === "project" ? projectKey(node.id) : groupKey(node.id)
        ] = true;
        node.children.forEach(visit);
      }
    };
    nodes.forEach(visit);
    setOpen(next);
  };
  const collapseAll = () => {
    setOpen({});
    setDetails({});
  };
  const anyExpanded = Object.values(open).some(Boolean);
  const archive = async (task: Quest) => {
    focusPosition.current = [
      ...document.querySelectorAll<HTMLElement>("[data-task-row]"),
    ].findIndex((button) => button.dataset.taskRow === task.id);
    try {
      const response = await fetch(`/api/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "archive",
          version: task.version,
        }),
      });
      const body = await response.json();
      if (!response.ok || !body.task)
        throw new Error(
          body.error ?? body.message ?? "Task could not be archived",
        );
      const updated = {
        ...task,
        ...body.task,
        archivedAt: body.task.archivedAt,
      } as Quest;
      if (!updated.archivedAt)
        throw new Error("Archive response was incomplete.");
      setLocalMutations((current) => ({ ...current, [task.id]: updated }));
      setLastArchived(updated);
      try {
        const updatedWeek = await weekly.refresh();
        window.dispatchEvent(
          new CustomEvent(weeklyChangeEvent, { detail: updatedWeek }),
        );
      } catch {
        // The archive succeeded. The next focus refresh will reconcile the week.
      }
      setNotice(`Archived “${task.title}”.`);
      router.refresh();
    } catch (error) {
      focusPosition.current = null;
      setNotice(
        error instanceof Error ? error.message : "Task could not be archived.",
      );
    }
  };
  const restore = async (task: Quest) => {
    try {
      const response = await fetch(`/api/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "restore", version: task.version }),
      });
      const body = await response.json();
      if (!response.ok || !body.task)
        throw new Error(
          body.error ?? body.message ?? "Task could not be restored",
        );
      const restored: Quest = { ...task, ...body.task, archivedAt: null };
      setLocalMutations((current) => ({ ...current, [task.id]: restored }));
      setLastArchived(null);
      try {
        const updatedWeek = await weekly.refresh();
        window.dispatchEvent(
          new CustomEvent(weeklyChangeEvent, { detail: updatedWeek }),
        );
      } catch {
        // Restore intentionally does not re-add the task; a later read is enough.
      }
      setNotice(`Restored “${task.title}”.`);
      router.refresh();
    } catch (error) {
      setNotice(
        error instanceof Error ? error.message : "Task could not be restored.",
      );
    }
  };

  return (
    <>
      <div
        className="workspace-toolbar workspace-task-controls"
        role="group"
        aria-label="Task controls"
      >
        {controls}
        {showList && (
          <button
            type="button"
            className="secondary-button task-tree-expand"
            disabled={!nodes.length}
            onClick={anyExpanded ? collapseAll : expandAll}
          >
            {anyExpanded ? "Collapse all" : "Expand all"}
          </button>
        )}
      </div>
      {contextLink}
      {showList ? (
        <section className="task-tree" aria-label="Tasks hierarchy">
          {notice && (
            <div className="task-tree-notice" role="status">
              <span>{notice}</span>
              {lastArchived && (
                <button
                  type="button"
                  className="secondary-button"
                  aria-label="Undo"
                  onClick={() => void restore(lastArchived)}
                >
                  Undo
                </button>
              )}
            </div>
          )}
          {(weekly.message ||
            (weekly.week?.items.length ?? 0) >= WEEKLY_MANUAL_LIMIT) && (
            <p className="task-tree-notice" role="status">
              {weekly.message ||
                "This Week is full. Remove an item before adding another."}
            </p>
          )}
          {nodes.length ? (
            <div className="task-tree-list">
              {nodes.map((node) => (
                <TreeNode
                  key={`${node.kind}:${node.id}`}
                  node={node}
                  open={open}
                  details={details}
                  toggle={toggle}
                  setDetails={setDetails}
                  onArchive={archive}
                  weekly={weekly}
                />
              ))}
            </div>
          ) : (
            <div className="workspace-empty">
              <h2>No tasks yet</h2>
              <p>Create a task when you’re ready.</p>
            </div>
          )}
          {archived.length > 0 && (
            <details className="task-tree-archived">
              <summary>
                <Archive size={16} aria-hidden="true" /> Archived tasks (
                {archived.length})
              </summary>
              <ul>
                {archived.map((task) => (
                  <li key={task.id}>
                    <Link href={`/tasks/${task.id}`}>{task.title}</Link>
                    <button
                      type="button"
                      className="secondary-button task-tree-restore"
                      aria-label={`Restore ${task.title}`}
                      onClick={() => restore(task)}
                    >
                      <RotateCcw size={15} aria-hidden="true" /> Restore
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      ) : (
        children
      )}
    </>
  );
}

function TreeNode({
  node,
  open,
  details,
  toggle,
  setDetails,
  onArchive,
  weekly,
}: {
  node: TaskTreeNode;
  open: Record<string, boolean>;
  details: Record<string, boolean>;
  toggle: (key: string) => void;
  setDetails: Dispatch<SetStateAction<Record<string, boolean>>>;
  onArchive: (task: Quest) => void;
  weekly: ReturnType<typeof useWeeklySelection>;
}) {
  if (node.kind === "task") {
    const task = node.task;
    const expanded = Boolean(details[taskKey(task.id)]);
    const selected = weekly.week?.items.some(
      (item) => item.kind === "task" && item.id === task.id,
    );
    return (
      <div className="task-tree-task">
        <div className="task-tree-row task-tree-task-row">
          <button
            type="button"
            className="task-tree-toggle task-tree-task-toggle"
            data-task-row={task.id}
            aria-expanded={expanded}
            aria-controls={`task-details-${task.id}`}
            onClick={() =>
              setDetails((current) => ({
                ...current,
                [taskKey(task.id)]: !expanded,
              }))
            }
          >
            {expanded ? (
              <ChevronDown size={17} aria-hidden="true" />
            ) : (
              <ChevronRight size={17} aria-hidden="true" />
            )}
            <span className="task-tree-task-title">{task.title}</span>
          </button>
          <div className="task-tree-actions">
            <button
              type="button"
              className="task-tree-icon-button"
              aria-label={
                selected
                  ? `${task.title} is on this week’s list`
                  : `Add ${task.title} to this week`
              }
              disabled={
                !weekly.week ||
                Boolean(selected) ||
                weekly.pending === task.id ||
                (weekly.week?.items.length ?? 0) >= WEEKLY_MANUAL_LIMIT
              }
              onClick={() => void weekly.add(task)}
            >
              {selected ? (
                <Check size={17} aria-hidden="true" />
              ) : (
                <Plus size={17} aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              className="task-tree-icon-button task-tree-archive-button"
              aria-label={`Archive ${task.title}`}
              onClick={() => void onArchive(task)}
            >
              <X size={17} aria-hidden="true" />
            </button>
          </div>
        </div>
        {expanded && (
          <div
            className="task-tree-task-details"
            id={`task-details-${task.id}`}
          >
            <div>
              <span>Status</span>
              <strong>{workspaceLabel(task.status)}</strong>
            </div>
            {task.estimateMinutes !== null && (
              <div>
                <span>Estimate</span>
                <strong>{task.estimateMinutes} min</strong>
              </div>
            )}
            {task.notes && <p>{task.notes}</p>}
            {task.blockedReason && (
              <p className="workspace-blocker">
                Blocked · {task.blockedReason}
              </p>
            )}
            {task.prerequisites.length > 0 && (
              <p>
                Dependencies:{" "}
                {task.prerequisites
                  .map(
                    (item) =>
                      item.prerequisiteTitle +
                      (item.prerequisiteArchived ? " (archived)" : ""),
                  )
                  .join(", ")}
              </p>
            )}
            <Link href={`/tasks/${task.id}`}>Open task</Link>
          </div>
        )}
      </div>
    );
  }
  const key = node.kind === "project" ? projectKey(node.id) : groupKey(node.id);
  const expanded = Boolean(open[key]);
  const { title } = node;
  const total = countTasks(node);
  const Icon = node.kind === "project" ? Folder : Flag;
  return (
    <div
      className={`task-tree-node task-tree-${node.kind}${node.isSubproject ? " task-tree-subproject" : ""}`}
    >
      <div className="task-tree-row">
        <button
          type="button"
          className="task-tree-toggle"
          data-tree-toggle={node.id}
          aria-expanded={expanded}
          aria-controls={`${key}-children`}
          onClick={() => toggle(key)}
        >
          {expanded ? (
            <ChevronDown size={18} aria-hidden="true" />
          ) : (
            <ChevronRight size={18} aria-hidden="true" />
          )}
          <Icon size={17} aria-hidden="true" />
          <span>{title}</span>
          <span className="task-tree-count">
            {total} {total === 1 ? "task" : "tasks"}
          </span>
        </button>
      </div>
      {expanded && (
        <div className="task-tree-children" id={`${key}-children`}>
          {node.children.length ? (
            node.children.map((child) => (
              <TreeNode
                key={`${child.kind}:${child.id}`}
                node={child}
                open={open}
                details={details}
                toggle={toggle}
                setDetails={setDetails}
                onArchive={onArchive}
                weekly={weekly}
              />
            ))
          ) : (
            <p className="task-tree-empty">No tasks or quests yet.</p>
          )}
        </div>
      )}
    </div>
  );
}
