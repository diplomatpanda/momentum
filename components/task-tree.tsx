"use client";

import Link from "next/link";
import { LinkifiedText } from "./linkified-text";
import {
  Archive,
  ArrowUpRight,
  Boxes,
  CalendarCheck,
  CalendarDays,
  Folder,
  FolderPlus,
  Flag,
  ListTodo,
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
  type KeyboardEvent,
  type CSSProperties,
  type ReactNode,
  type SetStateAction,
} from "react";
import {
  currentWeeklyUrl,
  weeklyChangeEvent,
  type WeeklyItemRef,
} from "../lib/weekly-shortlist";
import {
  workspaceLabel,
  type Project,
  type ProjectArea,
  type Quest,
  type QuestGroup,
} from "../lib/workspace";
import {
  WorkspaceCreateForm,
  type WorkspaceCreateChoices,
  type WorkspaceCreation,
  type WorkspaceParent,
} from "./workspace-create-form";

type CreationScope = {
  kind: "project" | "quest" | "task";
  parent: WorkspaceParent;
};

type Week = { weekStart: string; version: number; items: WeeklyItemRef[] };

type TaskTreeProps = {
  tasks: Quest[];
  archivedTasks?: Quest[];
  projects: Project[];
  groups: QuestGroup[];
  areas: ProjectArea[];
  defaultProject?: Project;
  controls: ReactNode;
  creationChoices: WorkspaceCreateChoices;
  onCreated: (creation: WorkspaceCreation) => void;
  onWorkspaceChanged: () => Promise<void>;
  initialSearchQuery?: string;
  projectFilterParams?: string;
  noMatchingProjects?: boolean;
  matchesArchivedTask?: (task: Quest) => boolean;
};

type Branch = {
  kind: "area" | "project" | "group";
  id: string;
  title: string;
  children: TaskTreeNode[];
  href?: string;
  areaId?: string | null;
  isSubproject?: boolean;
  projectDone?: boolean;
};
type TaskTreeNode =
  Branch | { kind: "task"; id: string; task: Quest; path?: string };

function taskKey(id: string) {
  return `task:${id}`;
}
function branchKey(node: Pick<Branch, "kind" | "id">) {
  return `${node.kind}:${node.id}`;
}

function taskOriginHref(
  taskId: string,
  searchQuery: string,
  originProjectParams: string,
) {
  const params = new URLSearchParams(originProjectParams);
  if (searchQuery.trim()) params.set("taskQuery", searchQuery.trim());
  const returnUrl = params.size ? "/tasks?" + params : "/tasks";
  return (
    "/tasks/" +
    taskId +
    "?from=" +
    (searchQuery.trim() ? "search" : "tasks") +
    "&return=" +
    encodeURIComponent(returnUrl)
  );
}

function isExpanded(node: Branch, open: Record<string, boolean>) {
  return open[branchKey(node)] ?? node.kind === "area";
}

function findBranchPath(nodes: TaskTreeNode[], targetKey: string): string[] {
  for (const node of nodes) {
    if (node.kind === "task") continue;
    const key = branchKey(node);
    if (key === targetKey) return [key];
    const children = findBranchPath(node.children, targetKey);
    if (children.length) return [key, ...children];
  }
  return [];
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
  const [pending, setPending] = useState(false);
  const writing = useRef(false);
  const [message, setMessage] = useState("");
  const weekRef = useRef<Week | null>(null);
  const etag = useRef<string | null>(null);
  const refreshing = useRef(false);

  const acceptWeek = useCallback((next: Week) => {
    const current = weekRef.current;
    if (
      current &&
      (current.weekStart > next.weekStart ||
        (current.weekStart === next.weekStart &&
          current.version > next.version))
    )
      return current;
    weekRef.current = next;
    setWeek(next);
    return next;
  }, []);

  const refresh = useCallback(async () => {
    if (refreshing.current) return weekRef.current;
    refreshing.current = true;
    let response: Response;
    try {
      response = await fetch(currentWeeklyUrl, {
        cache: "no-store",
        headers: etag.current ? { "If-None-Match": etag.current } : undefined,
      });
    } finally {
      refreshing.current = false;
    }
    if (response.status === 304) return weekRef.current;
    if (!response.ok) throw new Error("Weekly list unavailable");
    etag.current = response.headers.get("etag");
    const value = (await response.json()).week as Week;
    return acceptWeek(value);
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

  const toggle = async (task: Quest) => {
    const current = weekRef.current;
    if (!current || writing.current) return;
    writing.current = true;
    setPending(true);
    setMessage("");
    const selected = current.items.some(
      (item) => item.kind === "task" && item.id === task.id,
    );
    try {
      const response = await fetch(currentWeeklyUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: selected ? "remove" : "add",
          weekStart: current.weekStart,
          expectedVersion: current.version,
          item: { kind: "task", id: task.id },
        }),
      });
      const body = await response.json();
      if (body.week) {
        const updated = acceptWeek(body.week);
        window.dispatchEvent(
          new CustomEvent(weeklyChangeEvent, { detail: updated }),
        );
      }
      if (!response.ok)
        throw new Error(body.error ?? "This Week changed. Try again.");
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "This Week is unavailable. Try again.",
      );
    } finally {
      writing.current = false;
      setPending(false);
    }
  };

  return { week, pending, message, toggle, refresh };
}

function buildTree(
  tasks: Quest[],
  projects: Project[],
  groups: QuestGroup[],
  areas: ProjectArea[],
) {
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
  const projectMap = new Map(projects.map((project) => [project.id, project]));
  const groupsByProject = new Map<string | null, QuestGroup[]>();
  for (const group of activeGroups) {
    const list = groupsByProject.get(group.projectId) ?? [];
    list.push(group);
    groupsByProject.set(group.projectId, list);
  }
  const projectsByParent = new Map<string | null, Project[]>();
  for (const project of projects) {
    const parent =
      project.parentProjectId && projectMap.has(project.parentProjectId)
        ? project.parentProjectId
        : null;
    const list = projectsByParent.get(parent) ?? [];
    list.push(project);
    projectsByParent.set(parent, list);
  }
  const taskNodes = (tasks: Quest[]): TaskTreeNode[] =>
    treeOrder(tasks, (task) => task.title).map((task) => ({
      kind: "task",
      id: task.id,
      task,
    }));
  const groupsForProject = (projectId: string | null) =>
    treeOrder(groupsByProject.get(projectId) ?? [], (group) => group.title).map(
      (group): Branch => ({
        kind: "group",
        id: group.id,
        title: group.title,
        href: `/quests/${group.id}`,
        projectDone: projectMap.get(projectId ?? "")?.state === "done",
        children: taskNodes(taskByGroup.get(group.id) ?? []),
      }),
    );
  const projectChildren = (
    parentId: string | null,
    stack = new Set<string>(),
  ): Branch[] =>
    treeOrder(
      (projectsByParent.get(parentId) ?? []).filter(
        (project) => !stack.has(project.id),
      ),
      (project) => project.name,
    ).map((project) => ({
      kind: "project" as const,
      id: project.id,
      title: project.name,
      href: `/quests/projects/${project.id}`,
      areaId: project.areaId,
      isSubproject: project.parentProjectId !== null,
      projectDone: project.state === "done",
      children: [
        ...projectChildren(project.id, new Set([...stack, project.id])),
        ...groupsForProject(project.id),
        ...taskNodes(ungrouped.get(project.id) ?? []),
      ],
    }));
  const projectsAtRoot = projectChildren(null);
  const areaIds = new Set(areas.map(({ id }) => id));
  const roots: Branch[] = [
    ...treeOrder(areas, (area) => area.name).map((area): Branch => ({
      kind: "area",
      id: area.id,
      title: area.name,
      href: `/quests/areas/${area.id}`,
      children: projectsAtRoot.filter((project) => project.areaId === area.id),
    })),
    ...projectsAtRoot.filter((project) => !areaIds.has(project.areaId ?? "")),
  ];
  const noProjectChildren = [
    ...groupsForProject(null),
    ...taskNodes(ungrouped.get("none") ?? []),
  ];
  if (noProjectChildren.length)
    roots.push({
      kind: "project",
      id: "none",
      title: "No project",
      children: noProjectChildren,
    });
  return roots;
}

function withTasks(nodes: TaskTreeNode[]): TaskTreeNode[] {
  return nodes.flatMap((node): TaskTreeNode[] => {
    if (node.kind === "task") return [node];
    const children = withTasks(node.children);
    return children.length ? [{ ...node, children }] : [];
  });
}

function withParentPaths(
  nodes: TaskTreeNode[],
  parents: string[] = [],
): TaskTreeNode[] {
  return nodes.map((node) => {
    if (node.kind === "task")
      return {
        ...node,
        path: parents.length ? parents.join(" / ") : "No project",
      };
    return {
      ...node,
      children: withParentPaths(node.children, [...parents, node.title]),
    };
  });
}

function highlighted(value: string, query: string) {
  const normalized = query.trim();
  if (!normalized) return value;
  const index = value
    .toLocaleLowerCase()
    .indexOf(normalized.toLocaleLowerCase());
  if (index < 0) return value;
  return (
    <>
      {value.slice(0, index)}
      <mark>{value.slice(index, index + normalized.length)}</mark>
      {value.slice(index + normalized.length)}
    </>
  );
}

function navigateTree(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const rows = [
    ...document.querySelectorAll<HTMLElement>("[data-tree-focusable]"),
  ];
  const index = rows.indexOf(event.currentTarget);
  const next = index + (event.key === "ArrowDown" ? 1 : -1);
  if (rows[next]) {
    event.preventDefault();
    rows[next].focus();
  }
}

function filterTree(nodes: TaskTreeNode[], query: string): TaskTreeNode[] {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return nodes;
  const focusedIds = normalized.startsWith("__ids:")
    ? new Set(normalized.slice("__ids:".length).split(",").filter(Boolean))
    : null;
  return nodes.flatMap((node): TaskTreeNode[] => {
    if (node.kind === "task") {
      return focusedIds
        ? focusedIds.has(node.task.id.toLocaleLowerCase())
          ? [node]
          : []
        : node.task.title.toLocaleLowerCase().includes(normalized)
          ? [node]
          : [];
    }
    if (!focusedIds && node.title.toLocaleLowerCase().includes(normalized))
      return [node];
    const children = filterTree(node.children, normalized);
    return children.length ? [{ ...node, children }] : [];
  });
}

function collectBranchKeys(nodes: TaskTreeNode[], keys = new Set<string>()) {
  nodes.forEach((node) => {
    if (node.kind === "task") return;
    keys.add(branchKey(node));
    collectBranchKeys(node.children, keys);
  });
  return keys;
}

function searchExpansion(nodes: TaskTreeNode[], query: string) {
  const expansion: Record<string, boolean> = {};
  const focusedIds = query.startsWith("__ids:")
    ? new Set(query.slice("__ids:".length).split(",").filter(Boolean))
    : null;
  const visit = (node: TaskTreeNode): boolean => {
    if (node.kind === "task")
      return focusedIds
        ? focusedIds.has(node.task.id.toLocaleLowerCase())
        : node.task.title.toLocaleLowerCase().includes(query);
    const childrenMatch = node.children.map(visit).some(Boolean);
    expansion[branchKey(node)] = childrenMatch;
    return (
      childrenMatch ||
      (!focusedIds && node.title.toLocaleLowerCase().includes(query))
    );
  };
  nodes.forEach(visit);
  return expansion;
}

export function TaskTree({
  tasks,
  archivedTasks,
  projects,
  groups,
  areas,
  defaultProject,
  controls,
  creationChoices,
  onCreated,
  onWorkspaceChanged,
  initialSearchQuery = "",
  projectFilterParams = "",
  noMatchingProjects = false,
  matchesArchivedTask,
}: TaskTreeProps) {
  const [localMutations, setLocalMutations] = useState<Record<string, Quest>>(
    {},
  );
  const [remoteArchivedTasks, setRemoteArchivedTasks] = useState<
    Quest[] | null
  >(archivedTasks ?? null);
  const [archivedLoading, setArchivedLoading] = useState(false);
  const [archivedError, setArchivedError] = useState("");
  const { activeTasks, archived } = useMemo(() => {
    const items = new Map<string, Quest>();
    const archive = remoteArchivedTasks ?? [];
    for (const task of [...tasks, ...archive]) {
      const mutation = localMutations[task.id];
      const updated =
        mutation && mutation.version > task.version ? mutation : task;
      if (updated.version > (items.get(task.id)?.version ?? 0))
        items.set(task.id, updated);
    }
    // An archived task is absent from the next active workspace snapshot.
    for (const task of Object.values(localMutations)) {
      if (task.archivedAt && !items.has(task.id)) items.set(task.id, task);
    }
    const records = [...items.values()];
    return {
      activeTasks: records.filter((task) => !task.archivedAt),
      archived: records.filter(
        (task) =>
          task.archivedAt &&
          (!matchesArchivedTask || matchesArchivedTask(task)),
      ),
    };
  }, [tasks, remoteArchivedTasks, localMutations, matchesArchivedTask]);

  useEffect(() => {
    // Server refreshes can provide an archive snapshot after the initial shell.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (archivedTasks) setRemoteArchivedTasks(archivedTasks);
  }, [archivedTasks]);

  async function loadArchivedTasks() {
    if (remoteArchivedTasks !== null || archivedLoading) return;
    setArchivedLoading(true);
    setArchivedError("");
    try {
      const response = await fetch("/api/tasks?archived=1", {
        cache: "no-store",
      });
      const body = (await response.json().catch(() => null)) as {
        tasks?: Quest[];
        error?: string;
      } | null;
      if (!response.ok || !Array.isArray(body?.tasks))
        throw new Error(body?.error ?? "Archived tasks unavailable.");
      setRemoteArchivedTasks(body.tasks);
    } catch (failure) {
      setArchivedError(
        failure instanceof Error
          ? failure.message
          : "Archived tasks unavailable.",
      );
    } finally {
      setArchivedLoading(false);
    }
  }
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [stickyRanks, setStickyRanks] = useState<Record<string, number>>({});
  const stickyRoot = useRef<HTMLElement | null>(null);
  const [details, setDetails] = useState<Record<string, boolean>>({});
  const [notice, setNotice] = useState("");
  const [hideEmpty, setHideEmpty] = useState(true);
  const [preferencesLoaded, setPreferencesLoaded] = useState(false);
  const [searchQuery, setSearchQuery] = useState(initialSearchQuery);
  const [searchOpen, setSearchOpen] = useState<Record<string, boolean>>({});
  const [searchOpenScope, setSearchOpenScope] = useState("");
  const [created, setCreated] = useState<WorkspaceCreation | null>(null);
  const [lastArchived, setLastArchived] = useState<Quest | null>(null);
  const [createForm, setCreateForm] = useState<{
    opener: HTMLElement;
    scope?: CreationScope;
  } | null>(null);
  const [filing, setFiling] = useState<Record<string, boolean>>({});
  const [filingParent, setFilingParent] = useState("");
  const [filingBusy, setFilingBusy] = useState(false);
  const closeCreateForm = useCallback(() => setCreateForm(null), []);
  const focusPosition = useRef<number | null>(null);
  const weekly = useWeeklySelection();
  const nodes = useMemo(() => {
    const tree = withParentPaths(
      buildTree(activeTasks, projects, groups, areas),
    );
    const visible = projectFilterParams
      ? tree
      : hideEmpty
        ? withTasks(tree)
        : tree;
    return filterTree(visible, searchQuery);
  }, [
    activeTasks,
    areas,
    groups,
    hideEmpty,
    projects,
    projectFilterParams,
    searchQuery,
  ]);
  const noProjectTaskIds = useMemo(
    () =>
      new Set(
        activeTasks
          .filter((task) => !task.projectId && !task.questGroupId)
          .map((task) => task.id),
      ),
    [activeTasks],
  );
  const selectedFilingTasks = activeTasks.filter(
    (task) => noProjectTaskIds.has(task.id) && filing[task.id],
  );

  const searchTerm = searchQuery.trim().toLocaleLowerCase();
  const filterActive = Boolean(projectFilterParams);
  const temporaryScope = `${filterActive ? "project" : "search"}:${projectFilterParams}:${searchTerm}`;
  const expandedOpen = useMemo(() => {
    if (!searchTerm && !filterActive) return open;
    const temporaryExpansion = filterActive
      ? Object.fromEntries(
          [...collectBranchKeys(nodes)].map((key) => [key, true]),
        )
      : {};
    return {
      ...temporaryExpansion,
      ...(searchTerm ? searchExpansion(nodes, searchTerm) : {}),
      ...(searchOpenScope === temporaryScope ? searchOpen : {}),
    };
  }, [
    filterActive,
    nodes,
    open,
    searchOpen,
    searchOpenScope,
    searchTerm,
    temporaryScope,
  ]);

  useEffect(() => {
    let frame = 0;
    const updateStickyAncestors = () => {
      frame = 0;
      const root = stickyRoot.current;
      if (!root) return;
      const header = root.ownerDocument.querySelector<HTMLElement>(".topbar");
      const headerHeight = header?.getBoundingClientRect().height ?? 35;
      root.style.setProperty("--task-tree-sticky-top", `${headerHeight}px`);
      const shortStack =
        window.innerHeight <= 620 ||
        window.matchMedia("(max-width: 390px)").matches;
      const limit = shortStack ? 2 : 3;
      type StickyBranch = { node: HTMLElement; key: string; height: number };
      let activePath: StickyBranch[] = [];
      const stackHeight = (branches: StickyBranch[], count: number) =>
        branches
          .slice(-count)
          .reduce((total, branch) => total + branch.height, 0);

      // Use normal-flow branch bounds and only this row's own sticky ancestors.
      for (const row of root.querySelectorAll<HTMLElement>(
        ".task-tree-branch-row",
      )) {
        const node = row.parentElement;
        const key = row.dataset.treeBranchKey;
        if (!node || !key || !row.querySelector('[aria-expanded="true"]'))
          continue;
        const parent = node.parentElement?.closest(".task-tree-node");
        const parentIndex = activePath.findIndex(
          (branch) => branch.node === parent,
        );
        if (parent && parentIndex < 0) continue;

        const ancestors = parent ? activePath.slice(0, parentIndex + 1) : [];
        const { top, bottom } = node.getBoundingClientRect();
        const entrance = headerHeight + stackHeight(ancestors, limit);
        const slot = headerHeight + stackHeight(ancestors, limit - 1);
        if (top > entrance + 1 || bottom <= slot + 1) continue;
        activePath = [
          ...ancestors,
          { node, key, height: row.getBoundingClientRect().height },
        ];
      }

      let offset = 0;
      const next = Object.fromEntries(
        activePath.slice(-limit).map(({ key, height }, rank) => {
          root.style.setProperty(
            `--task-tree-sticky-offset-${rank}`,
            `${offset}px`,
          );
          offset += height;
          return [key, rank];
        }),
      );
      setStickyRanks((current) => {
        const currentKeys = Object.keys(current);
        const nextKeys = Object.keys(next);
        if (
          currentKeys.length === nextKeys.length &&
          nextKeys.every((key) => current[key] === next[key])
        )
          return current;
        return next;
      });
    };
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(updateStickyAncestors);
    };
    schedule();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [expandedOpen, nodes]);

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
    )?.focus({ preventScroll: true });
  }, [activeTasks]);

  useEffect(() => {
    let savedOpen: Record<string, boolean> = {};
    let savedHideEmpty = true;
    try {
      const value: unknown = JSON.parse(
        window.localStorage.getItem("momentum:tasks:open") ?? "{}",
      );
      if (value && typeof value === "object" && !Array.isArray(value)) {
        savedOpen = Object.fromEntries(
          Object.entries(value).filter(
            (entry): entry is [string, boolean] =>
              typeof entry[0] === "string" && typeof entry[1] === "boolean",
          ),
        );
      }
      savedHideEmpty =
        window.localStorage.getItem("momentum:tasks:hide-empty") !== "0";
    } catch {
      // Private browsing may reject localStorage; defaults remain usable.
    }
    // The server must render stable defaults before browser-only preferences load.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOpen(savedOpen);
    setHideEmpty(savedHideEmpty);
    setPreferencesLoaded(true);
  }, []);

  useEffect(() => {
    if (!preferencesLoaded) return;
    try {
      window.localStorage.setItem("momentum:tasks:open", JSON.stringify(open));
    } catch {
      // Persistence is a convenience; private browsing may reject storage.
    }
  }, [open, preferencesLoaded]);

  function changeHideEmpty(hidden: boolean) {
    setHideEmpty(hidden);
    try {
      window.localStorage.setItem(
        "momentum:tasks:hide-empty",
        hidden ? "1" : "0",
      );
    } catch {
      // Persistence is a convenience; private browsing may reject storage.
    }
  }

  const toggle = (node: Branch) => {
    if (searchTerm || filterActive) {
      setSearchOpenScope(temporaryScope);
      setSearchOpen((current) => ({
        ...current,
        [branchKey(node)]: !isExpanded(node, expandedOpen),
      }));
    } else {
      setOpen((current) => ({
        ...current,
        [branchKey(node)]: !isExpanded(node, expandedOpen),
      }));
    }
  };
  const expandAll = () => {
    const next = Object.fromEntries(
      [...collectBranchKeys(nodes)].map((key) => [key, true]),
    );
    if (searchTerm || filterActive) {
      setSearchOpenScope(temporaryScope);
      setSearchOpen(next);
    } else setOpen(next);
  };
  const collapseAll = () => {
    if (searchTerm || filterActive) {
      setSearchOpenScope(temporaryScope);
      setSearchOpen(
        Object.fromEntries(
          [...collectBranchKeys(nodes)].map((key) => [key, false]),
        ),
      );
      return;
    }
    setOpen(
      Object.fromEntries(
        areas.map(({ id }) => [branchKey({ kind: "area", id }), false]),
      ),
    );
    setDetails({});
  };
  function hasOpenBranch(
    node: TaskTreeNode,
    state: Record<string, boolean>,
  ): boolean {
    return (
      node.kind !== "task" &&
      isExpanded(node, state) &&
      (state[branchKey(node)] === true ||
        node.children.some((child) => hasOpenBranch(child, state)))
    );
  }
  const anyExpanded = nodes.some((node) => hasOpenBranch(node, expandedOpen));
  const openCreateForm = (opener: HTMLElement, scope?: CreationScope) =>
    setCreateForm({ opener, scope });
  const fileSelectedTasks = async () => {
    const projectId = filingParent.trim();
    if (!projectId || !selectedFilingTasks.length || filingBusy) return;
    setFilingBusy(true);
    setNotice("");
    try {
      for (const task of selectedFilingTasks) {
        const response = await fetch(`/api/tasks/${task.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ version: task.version, projectId }),
        });
        const body = await response.json().catch(() => null);
        if (!response.ok || !body?.task)
          throw new Error(body?.error ?? "Some tasks could not be filed.");
      }
      setFiling({});
      setFilingParent("");
      setNotice(
        `Filed ${selectedFilingTasks.length} task${selectedFilingTasks.length === 1 ? "" : "s"}.`,
      );
    } catch (failure) {
      setNotice(
        failure instanceof Error
          ? failure.message
          : "Some tasks could not be filed.",
      );
    } finally {
      await onWorkspaceChanged().catch(() => {
        setNotice(
          "Could not update the task list. Reopen Tasks to see saved changes.",
        );
      });
      setFilingBusy(false);
    }
  };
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
      void onWorkspaceChanged().catch(() => {});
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
      void onWorkspaceChanged().catch(() => {});
    } catch (error) {
      setNotice(
        error instanceof Error ? error.message : "Task could not be restored.",
      );
    }
  };

  return (
    <>
      <div className="workspace-toolbar workspace-task-controls">
        {controls}
        <label className="task-tree-search">
          <span className="sr-only">Search tasks</span>
          <input
            type="search"
            value={searchQuery}
            onChange={(event) => {
              setSearchQuery(event.currentTarget.value);
              setSearchOpen({});
            }}
            placeholder="Search tasks…"
            aria-label="Search tasks"
          />
        </label>
      </div>
      <div className="task-action-rail" role="group" aria-label="Task actions">
        <button
          type="button"
          className="secondary-button"
          aria-label="Create item"
          aria-haspopup="dialog"
          onClick={(event) => openCreateForm(event.currentTarget)}
        >
          <Plus size={20} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="secondary-button"
          disabled={!nodes.length}
          onClick={anyExpanded ? collapseAll : expandAll}
        >
          {anyExpanded ? "Collapse all" : "Expand all"}
        </button>
        <button
          type="button"
          className="secondary-button"
          aria-pressed={hideEmpty}
          onClick={() => changeHideEmpty(!hideEmpty)}
        >
          Hide empty parents
        </button>
      </div>
      {createForm && (
        <WorkspaceCreateForm
          choices={creationChoices}
          opener={createForm.opener}
          defaultProject={defaultProject}
          scope={createForm.scope}
          fieldsAfterActions
          onClose={closeCreateForm}
          onCreated={(creation) => {
            const { areas, projects, groups } = creationChoices;
            const path = creation.parent
              ? findBranchPath(
                  buildTree([], projects, groups, areas),
                  branchKey(creation.parent),
                )
              : creation.kind === "quest" || creation.kind === "task"
                ? ["project:none"]
                : [];
            setOpen((current) => ({
              ...current,
              ...Object.fromEntries(path.map((key) => [key, true])),
            }));
            setCreated(creation);
            onCreated(creation);
            void onWorkspaceChanged().catch(() => {
              setNotice(
                "Created successfully. Reopen Tasks to see the updated list.",
              );
            });
          }}
        />
      )}
      <section
        ref={stickyRoot}
        className="task-tree"
        aria-label="Tasks hierarchy"
      >
        {created && (
          <div className="task-tree-notice" role="status">
            <span>Created “{created.title}”.</span>
            <Link href={created.href}>Open {created.kind}</Link>
            {hideEmpty && created.kind !== "task" && (
              <button
                type="button"
                className="secondary-button"
                onClick={() => changeHideEmpty(false)}
              >
                Show empty parents
              </button>
            )}
          </div>
        )}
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
        {weekly.message && (
          <p className="task-tree-notice" role="status">
            {weekly.message}
          </p>
        )}
        {nodes.length ? (
          <div className="task-tree-list">
            {nodes.map((node) => (
              <TreeNode
                key={`${node.kind}:${node.id}`}
                node={node}
                depth={0}
                open={expandedOpen}
                details={details}
                stickyRanks={stickyRanks}
                toggle={toggle}
                setDetails={setDetails}
                onArchive={archive}
                onCreate={openCreateForm}
                weekly={weekly}
                searchQuery={searchQuery}
                selectableTaskIds={noProjectTaskIds}
                selectedTaskIds={filing}
                originProjectParams={projectFilterParams}
                onSelectTask={(id, checked) =>
                  setFiling((current) => ({ ...current, [id]: checked }))
                }
              />
            ))}
          </div>
        ) : (
          <div className="workspace-empty">
            <h2>
              {noMatchingProjects
                ? "No matching projects"
                : searchQuery
                  ? "No matching tasks"
                  : "No tasks yet"}
            </h2>
            <p>
              {noMatchingProjects
                ? "Try a different project name."
                : searchQuery
                  ? "Try a different title or parent."
                  : "Create a task when you’re ready."}
            </p>
          </div>
        )}
        {selectedFilingTasks.length > 0 && (
          <section
            className="task-tree-bulk-file"
            aria-labelledby="bulk-file-title"
          >
            <h2 id="bulk-file-title">File selected tasks</h2>
            <p>
              {selectedFilingTasks.length} direct No project task
              {selectedFilingTasks.length === 1 ? "" : "s"} selected.
            </p>
            <label>
              Parent project
              <select
                value={filingParent}
                onChange={(event) => setFilingParent(event.currentTarget.value)}
              >
                <option value="">Choose a project</option>
                {projects
                  .filter(
                    (project) =>
                      project.state !== "archived" && project.state !== "done",
                  )
                  .map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
              </select>
            </label>
            <button
              type="button"
              className="primary-button"
              disabled={!filingParent || filingBusy}
              onClick={() => void fileSelectedTasks()}
            >
              {filingBusy ? "Filing…" : "File selected tasks"}
            </button>
          </section>
        )}
        {(remoteArchivedTasks !== null || archivedTasks === undefined) && (
          <details
            className="task-tree-archived"
            onToggle={(event) => {
              if (event.currentTarget.open) void loadArchivedTasks();
            }}
          >
            <summary>
              <Archive size={16} aria-hidden="true" /> Archived tasks (
              {remoteArchivedTasks === null ? "…" : archived.length})
            </summary>
            {archivedLoading && <p role="status">Loading archived tasks…</p>}
            {archivedError && (
              <p className="workspace-notice" role="alert">
                {archivedError}
              </p>
            )}
            {!archivedLoading &&
              !archivedError &&
              remoteArchivedTasks !== null &&
              (archived.length ? (
                <ul>
                  {archived.map((task) => (
                    <li key={task.id}>
                      <Link
                        href={taskOriginHref(
                          task.id,
                          searchQuery,
                          projectFilterParams,
                        )}
                      >
                        {task.title}
                      </Link>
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
              ) : (
                <p role="status">No archived tasks.</p>
              ))}
          </details>
        )}
      </section>
    </>
  );
}

function TreeNode({
  node,
  depth,
  open,
  stickyRanks,
  details,
  toggle,
  setDetails,
  onArchive,
  onCreate,
  weekly,
  searchQuery,
  selectableTaskIds,
  selectedTaskIds,
  originProjectParams,
  onSelectTask,
}: {
  node: TaskTreeNode;
  depth: number;
  open: Record<string, boolean>;
  stickyRanks: Record<string, number>;
  details: Record<string, boolean>;
  toggle: (node: Branch) => void;
  setDetails: Dispatch<SetStateAction<Record<string, boolean>>>;
  onArchive: (task: Quest) => void;
  onCreate: (opener: HTMLElement, scope?: CreationScope) => void;
  weekly: ReturnType<typeof useWeeklySelection>;
  searchQuery: string;
  selectableTaskIds: Set<string>;
  selectedTaskIds: Record<string, boolean>;
  originProjectParams: string;
  onSelectTask: (id: string, checked: boolean) => void;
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
          {selectableTaskIds.has(task.id) && (
            <input
              type="checkbox"
              aria-label={`Select ${task.title} for filing`}
              checked={Boolean(selectedTaskIds[task.id])}
              onChange={(event) =>
                onSelectTask(task.id, event.currentTarget.checked)
              }
            />
          )}
          <button
            type="button"
            className="task-tree-toggle task-tree-task-toggle"
            data-tree-focusable
            data-task-row={task.id}
            title={task.title}
            aria-expanded={expanded}
            aria-controls={`task-details-${task.id}`}
            onClick={() =>
              setDetails((current) => ({
                ...current,
                [taskKey(task.id)]: !expanded,
              }))
            }
            onKeyDown={navigateTree}
          >
            <ListTodo size={17} aria-hidden="true" />
            <span className="task-tree-card-title task-tree-task-title">
              {highlighted(task.title, searchQuery)}
            </span>
            {searchQuery.trim() && node.path && (
              <span className="task-tree-task-path">{node.path}</span>
            )}
          </button>
          <div className="task-tree-actions">
            <button
              type="button"
              className="task-tree-icon-button"
              aria-label={`This week for ${task.title}`}
              title={
                selected
                  ? `Remove ${task.title} from this week`
                  : `Add ${task.title} to this week`
              }
              aria-pressed={Boolean(selected)}
              disabled={!weekly.week || weekly.pending}
              onClick={() => void weekly.toggle(task)}
            >
              {selected ? (
                <CalendarCheck size={17} aria-hidden="true" />
              ) : (
                <CalendarDays size={17} aria-hidden="true" />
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
            {task.notes && (
              <p>
                <LinkifiedText text={task.notes} />
              </p>
            )}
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
            <Link
              href={taskOriginHref(task.id, searchQuery, originProjectParams)}
            >
              Open task
            </Link>
          </div>
        )}
      </div>
    );
  }
  const key = branchKey(node);
  const expanded = isExpanded(node, open);
  const stickyRank = stickyRanks[key];
  const childIndent = `${Math.max(8, 18 - depth * 2)}px`;
  const { title } = node;
  const Icon =
    node.kind === "area" ? Boxes : node.kind === "project" ? Folder : Flag;
  return (
    <div
      className={`task-tree-node task-tree-${node.kind}${node.isSubproject ? " task-tree-subproject" : ""}`}
      data-tree-depth={depth}
      style={{ "--task-tree-child-indent": childIndent } as CSSProperties}
    >
      <div
        className="task-tree-row task-tree-branch-row"
        data-tree-branch-key={key}
        data-sticky-rank={stickyRank}
      >
        {node.kind === "group" || node.id === "none" ? (
          <button
            type="button"
            className="task-tree-toggle"
            data-tree-focusable
            data-tree-toggle={node.id}
            aria-label={`${expanded ? "Collapse" : "Expand"} ${title}`}
            aria-expanded={expanded}
            aria-controls={`${key}-children`}
            onClick={() => toggle(node)}
            onKeyDown={(event) => {
              navigateTree(event);
              if (event.key === "ArrowRight" && !expanded) {
                event.preventDefault();
                toggle(node);
              } else if (event.key === "ArrowLeft" && expanded) {
                event.preventDefault();
                toggle(node);
              }
            }}
          >
            <Icon size={18} aria-hidden="true" />
            <span className="task-tree-card-title" title={title}>
              {title}
            </span>
          </button>
        ) : (
          <>
            <button
              type="button"
              className="task-tree-toggle task-tree-branch-toggle"
              data-tree-focusable
              data-tree-toggle={node.id}
              aria-label={`${expanded ? "Collapse" : "Expand"} ${title}`}
              aria-expanded={expanded}
              aria-controls={`${key}-children`}
              onClick={() => toggle(node)}
              onKeyDown={(event) => {
                navigateTree(event);
                if (event.key === "ArrowRight" && !expanded) {
                  event.preventDefault();
                  toggle(node);
                } else if (event.key === "ArrowLeft" && expanded) {
                  event.preventDefault();
                  toggle(node);
                }
              }}
            >
              <Icon size={18} aria-hidden="true" />
            </button>
            <Link
              className="task-tree-title-link"
              href={node.href!}
              title={title}
            >
              <span className="task-tree-card-title">{title}</span>
            </Link>
          </>
        )}
        <div className="task-tree-actions">
          {node.kind === "group" && node.href && (
            <Link
              className="task-tree-icon-button"
              href={node.href}
              aria-label={`Open quest ${title}`}
            >
              <ArrowUpRight size={16} aria-hidden="true" />
            </Link>
          )}
          {node.kind === "area" && node.id !== "none" && (
            <button
              type="button"
              className="task-tree-icon-button"
              aria-label={`Add project to ${title}`}
              aria-haspopup="dialog"
              onClick={(event) =>
                onCreate(event.currentTarget, {
                  kind: "project",
                  parent: { kind: "area", id: node.id, title },
                })
              }
            >
              <FolderPlus size={16} aria-hidden="true" />
            </button>
          )}
          {node.kind === "project" && node.id !== "none" && (
            <>
              <button
                type="button"
                className="task-tree-icon-button"
                aria-label={`Add subproject to ${title}`}
                aria-haspopup="dialog"
                onClick={(event) =>
                  onCreate(event.currentTarget, {
                    kind: "project",
                    parent: { kind: "project", id: node.id, title },
                  })
                }
              >
                <FolderPlus size={16} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="task-tree-icon-button"
                aria-label={`Add quest to ${title}`}
                aria-haspopup="dialog"
                onClick={(event) =>
                  onCreate(event.currentTarget, {
                    kind: "quest",
                    parent: { kind: "project", id: node.id, title },
                  })
                }
              >
                <Flag size={16} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="task-tree-icon-button"
                aria-label={`Add task to ${title}`}
                aria-haspopup="dialog"
                disabled={node.projectDone}
                onClick={(event) =>
                  onCreate(event.currentTarget, {
                    kind: "task",
                    parent: { kind: "project", id: node.id, title },
                  })
                }
              >
                <Plus size={16} aria-hidden="true" />
              </button>
            </>
          )}
          {node.kind === "group" && node.id !== "none" && (
            <button
              type="button"
              className="task-tree-icon-button"
              aria-label={`Add task to ${title}`}
              aria-haspopup="dialog"
              disabled={node.projectDone}
              onClick={(event) =>
                onCreate(event.currentTarget, {
                  kind: "task",
                  parent: { kind: "group", id: node.id, title },
                })
              }
            >
              <Plus size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
      {expanded && (
        <div className="task-tree-children" id={`${key}-children`}>
          {node.children.length ? (
            node.children.map((child) => (
              <TreeNode
                key={`${child.kind}:${child.id}`}
                node={child}
                depth={depth + 1}
                open={open}
                stickyRanks={stickyRanks}
                details={details}
                toggle={toggle}
                setDetails={setDetails}
                onArchive={onArchive}
                onCreate={onCreate}
                weekly={weekly}
                searchQuery={searchQuery}
                selectableTaskIds={selectableTaskIds}
                selectedTaskIds={selectedTaskIds}
                originProjectParams={originProjectParams}
                onSelectTask={onSelectTask}
              />
            ))
          ) : (
            <p className="task-tree-empty">
              {node.kind === "area" ? "No projects yet." : "No tasks yet."}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
