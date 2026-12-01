"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  PROJECT_STATES,
  workspaceLabel,
  QUEST_STATUSES,
  type CompletionTrailRead,
  type Milestone,
  type Project,
  type ProjectArea,
  type ProjectOverview,
  type Quest,
  type QuestGroup,
  type QuestView,
  type Workspace,
} from "../lib/workspace";
import {
  field,
  WorkspaceForm,
  workspaceWrite,
  useWorkspaceWrite,
} from "./workspace-form";

import { ProjectResume } from "./project-resume";
import { OfflineSnapshotControls } from "./offline-snapshot-controls";
import { QuestGroupForm, QuestGroupList } from "./quest-groups";
import { requestId } from "./camp";
import { WorkspaceTemplates } from "./workspace-templates";
import { SourceQuestForm, type SourceQuestItem } from "./source-quest-form";
import { WeeklyAddButton } from "./weekly-add-button";
import { TaskTree } from "./task-tree";
import type { WorkspaceCreation } from "./workspace-create-form";
import {
  WorkspaceBoard,
  WorkspaceCard,
  WorkspaceViewToggle,
  type WorkspaceView,
} from "./workspace-layout";
import { tasksWorkspaceTitleId } from "../lib/task-workspace-nav";
import {
  projectHref,
  questGroupHref,
  workspaceLabels,
} from "../lib/workspace-destinations";

type OpenForm = {
  kind: "project" | "task";
  opener: HTMLElement | null;
};
type SourceItem = SourceQuestItem;
type SourceIssue = "archived" | "missing" | "unavailable";

function projectPickerLabel(project: Project, byId: Map<string, Project>) {
  const names = [project.name];
  const seen = new Set([project.id]);
  let parentId = project.parentProjectId;
  while (parentId && !seen.has(parentId)) {
    const parent = byId.get(parentId);
    if (!parent) break;
    names.unshift(parent.name);
    seen.add(parentId);
    parentId = parent.parentProjectId;
  }
  if (project.areaName) names.unshift(project.areaName);
  return names.join(" / ");
}

const eventDate = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeZone: "UTC",
});

export function WorkspaceUnavailable() {
  return (
    <section className="workspace-shell">
      <h1>Workspace unavailable</h1>
      <p>Reload to try again.</p>
      <Link href="/tasks">Back to tasks</Link>
    </section>
  );
}

export function TasksWorkspace({
  workspace,
  groups,
  initialNewProject,
  initialSourceItem,
  initialSourceIssue,
  initialTaskSearch,
  initialProjectFilter,
  initialProjectQuery,
}: {
  workspace: Workspace;
  groups: QuestGroup[] | null;
  initialNewProject: boolean;
  initialSourceItem?: SourceItem;
  initialSourceIssue?: SourceIssue | null;
  initialTaskSearch?: string;
  initialProjectFilter?: string;
  initialProjectQuery?: string;
}) {
  const router = useRouter();
  const [planningVisited, setPlanningVisited] = useState(false);
  useEffect(() => {
    function followLegacyWeeklyLink() {
      if (window.location.hash === "#weekly-shortlist")
        router.replace("/#weekly-shortlist");
    }
    followLegacyWeeklyLink();
    window.addEventListener("hashchange", followLegacyWeeklyLink);
    return () =>
      window.removeEventListener("hashchange", followLegacyWeeklyLink);
  }, [router]);
  const [form, setForm] = useState<
    (OpenForm & { sourceItem?: SourceItem }) | null
  >(
    initialNewProject
      ? { kind: "project", opener: null }
      : initialSourceItem && !initialSourceIssue
        ? { kind: "task", opener: null, sourceItem: initialSourceItem }
        : null,
  );
  const close = useCallback(() => setForm(null), [setForm]);
  const closeSourceDraft = useCallback(() => {
    setForm(null);
    const next = new URLSearchParams(window.location.search);
    next.delete("new");
    next.delete("sourceItemId");
    window.history.replaceState(
      window.history.state,
      "",
      next.size ? `/tasks?${next}` : "/tasks",
    );
    window.setTimeout(
      () => document.getElementById(tasksWorkspaceTitleId)?.focus(),
      0,
    );
  }, [setForm]);

  const active = workspace.projects.filter(
    (project) => project.state !== "archived",
  );
  const archived = workspace.projects.filter(
    (project) => project.state === "archived",
  );
  const archivedIds = new Set(archived.map((project) => project.id));
  const activeById = new Map(active.map((project) => [project.id, project]));
  const projectOptions = active.map((project) => ({
    id: project.id,
    label: projectPickerLabel(project, activeById),
  }));
  const [projectFilter, setProjectFilter] = useState(() => {
    if (initialProjectQuery !== undefined)
      return { id: "", query: initialProjectQuery };
    const legacy = initialProjectFilter?.trim() ?? "";
    const normalized = legacy.toLocaleLowerCase();
    if (!normalized || normalized === "all projects")
      return { id: "", query: "" };
    if (normalized === "no project" || legacy === "standalone")
      return { id: "standalone", query: "" };
    const project = projectOptions.find(
      ({ id, label }) =>
        id === legacy || label.toLocaleLowerCase() === normalized,
    );
    return project ? { id: project.id, query: "" } : { id: "", query: legacy };
  });
  const [pickerOpen, setPickerOpen] = useState(false);
  const [activeOption, setActiveOption] = useState(-1);
  const selectedProject = activeById.get(projectFilter.id);
  const standalone = projectFilter.id === "standalone";
  const projectFilterInput = standalone
    ? "No project"
    : selectedProject
      ? projectPickerLabel(selectedProject, activeById)
      : projectFilter.query;
  const normalizedProjectQuery = projectFilter.query.trim().toLocaleLowerCase();
  const projectMatches = projectOptions.filter(({ label }) =>
    label.toLocaleLowerCase().includes(normalizedProjectQuery),
  );
  const specialOptions = [
    { id: "", label: "All projects" },
    { id: "standalone", label: "No project" },
  ];
  const pickerOptions = normalizedProjectQuery
    ? [...projectMatches, ...specialOptions]
    : [...specialOptions, ...projectMatches];
  const showNoProjectMatches = Boolean(
    normalizedProjectQuery && !projectMatches.length,
  );

  function chooseProject(id: string) {
    setProjectFilter({ id, query: "" });
    setPickerOpen(false);
    setActiveOption(-1);
  }

  useEffect(() => {
    if (pickerOpen && activeOption >= 0) {
      document
        .getElementById(`task-project-option-${activeOption}`)
        ?.scrollIntoView({ block: "nearest" });
    }
  }, [activeOption, pickerOpen]);

  const scopedProjectIds = new Set(projectMatches.map(({ id }) => id));
  if (projectFilter.id) scopedProjectIds.clear();
  if (selectedProject) {
    const children = new Map<string, string[]>();
    for (const project of active) {
      const parentId = project.parentProjectId;
      if (!parentId) continue;
      const ids = children.get(parentId) ?? [];
      ids.push(project.id);
      children.set(parentId, ids);
    }
    const pending = [selectedProject.id];
    while (pending.length) {
      const id = pending.pop()!;
      if (scopedProjectIds.has(id)) continue;
      scopedProjectIds.add(id);
      pending.push(...(children.get(id) ?? []));
    }
  }
  const projectParams = new URLSearchParams();
  if (projectFilter.id) projectParams.set("project", projectFilter.id);
  else if (normalizedProjectQuery)
    projectParams.set("projectQuery", projectFilter.query.trim());
  const projectFilterKey = projectParams.toString();
  const contextProjectIds = new Set<string>();
  if (
    projectFilterKey &&
    !standalone &&
    (selectedProject || normalizedProjectQuery)
  ) {
    for (const id of scopedProjectIds) {
      let current: string | null = id;
      while (current && !contextProjectIds.has(current)) {
        contextProjectIds.add(current);
        current = activeById.get(current)?.parentProjectId ?? null;
      }
    }
  }
  function matchesProject(projectId: string | null) {
    if (!projectFilterKey) return true;
    if (standalone) return projectId === null;
    return projectId !== null && scopedProjectIds.has(projectId);
  }
  const availableTasks = workspace.quests.filter(
    (task) => !task.projectId || !archivedIds.has(task.projectId),
  );
  const activeGroups = (groups ?? []).filter((group) => !group.archived);
  const groupById = new Map(activeGroups.map((group) => [group.id, group]));
  function matchesTaskProject(task: Quest) {
    const group = task.questGroupId && groupById.get(task.questGroupId);
    return matchesProject(group ? group.projectId : task.projectId);
  }
  const treeProjects = projectFilterKey
    ? active.filter((project) => contextProjectIds.has(project.id))
    : active;
  const treeGroups = activeGroups.filter((group) =>
    matchesProject(group.projectId),
  );
  const treeTasks = availableTasks.filter(matchesTaskProject);
  const areas = workspace.areas ?? [];
  return (
    <div className="workspace-shell quest-workspace">
      {initialSourceIssue && (
        <SourceIssueNotice
          issue={initialSourceIssue}
          sourceItem={initialSourceItem}
        />
      )}
      <TaskTree
        tasks={treeTasks}
        projects={treeProjects}
        groups={treeGroups}
        archivedTasks={workspace.archivedTasks}
        matchesArchivedTask={matchesTaskProject}
        projectFilterParams={projectFilterKey}
        noMatchingProjects={Boolean(
          projectFilterKey && !standalone && !treeProjects.length,
        )}
        areas={
          projectFilterKey
            ? areas.filter((area) =>
                treeProjects.some((project) => project.areaId === area.id),
              )
            : areas
        }
        defaultProject={selectedProject}
        creationChoices={{ areas, projects: active, groups: activeGroups }}
        onCreated={(creation: WorkspaceCreation) => {
          if (!projectFilterKey) return;
          const parent = creation.parent;
          const projectId =
            parent?.kind === "project"
              ? parent.id
              : parent?.kind === "group"
                ? (groupById.get(parent.id)?.projectId ?? null)
                : null;
          if (
            creation.kind === "area" ||
            (creation.kind === "project" && parent?.kind !== "project") ||
            !matchesProject(projectId)
          )
            chooseProject("");
        }}
        initialSearchQuery={initialTaskSearch}
        controls={
          <div className="task-project-picker">
            <input
              type="search"
              aria-label="Project filter"
              role="combobox"
              aria-autocomplete="list"
              aria-controls="task-project-filter-options"
              aria-expanded={pickerOpen}
              aria-activedescendant={
                pickerOpen &&
                activeOption >= 0 &&
                activeOption < pickerOptions.length
                  ? `task-project-option-${activeOption}`
                  : undefined
              }
              autoComplete="off"
              placeholder="All projects"
              value={projectFilterInput}
              onFocus={() => setPickerOpen(true)}
              onClick={() => setPickerOpen(true)}
              onBlur={() => {
                setPickerOpen(false);
                setActiveOption(-1);
              }}
              onChange={(event) => {
                setProjectFilter({ id: "", query: event.currentTarget.value });
                setActiveOption(-1);
                setPickerOpen(true);
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  setPickerOpen(true);
                  const direction = event.key === "ArrowDown" ? 1 : -1;
                  setActiveOption((index) =>
                    index < 0
                      ? direction > 0
                        ? 0
                        : pickerOptions.length - 1
                      : (index + direction + pickerOptions.length) %
                        pickerOptions.length,
                  );
                } else if (
                  event.key === "Enter" &&
                  pickerOpen &&
                  pickerOptions[activeOption]
                ) {
                  event.preventDefault();
                  chooseProject(pickerOptions[activeOption].id);
                } else if (event.key === "Escape" && pickerOpen) {
                  event.preventDefault();
                  event.stopPropagation();
                  setPickerOpen(false);
                  setActiveOption(-1);
                }
              }}
            />
            <div className="task-project-filter-popup" hidden={!pickerOpen}>
              {showNoProjectMatches && (
                <p role="status">No matching projects</p>
              )}
              <ul
                id="task-project-filter-options"
                className="task-project-filter-options"
                role="listbox"
                aria-label="Project matches"
              >
                {pickerOptions.map(({ id, label }, index) => (
                  <li
                    key={id}
                    id={`task-project-option-${index}`}
                    role="option"
                    aria-selected={
                      index === activeOption ||
                      (activeOption === -1 &&
                        !normalizedProjectQuery &&
                        id === projectFilter.id)
                    }
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => chooseProject(id)}
                  >
                    {label}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        }
      />
      <details
        className="workspace-panel quest-planning-tools"
        onToggle={(event) => {
          if (event.currentTarget.open) setPlanningVisited(true);
        }}
      >
        <summary>Planning tools</summary>
        <Link className="secondary-button" href="/quests/recurrence">
          Recurrence
        </Link>
        {archived.length > 0 && (
          <details className="workspace-archived-projects">
            <summary>Archived projects</summary>
            <ul className="workspace-record-links">
              {archived.map((project) => (
                <li key={project.id}>
                  <Link href={`/quests/projects/${project.id}`}>
                    {project.name}
                  </Link>
                </li>
              ))}
            </ul>
          </details>
        )}
        {planningVisited && <WorkspaceTemplates projects={active} />}
      </details>
      {form?.kind === "project" && (
        <WorkspaceForm
          title="New project"
          onClose={close}
          opener={form.opener}
          submitLabel="Create project"
          repeatable
          pendingIntentKey="workspace-project"
          onSingleCreated={({ href }) => href && router.push(href)}
          onSubmit={async (values, requestId) => {
            const { project } = await workspaceWrite("/api/projects", "POST", {
              ...projectFields(values),
              requestId,
              areaId: field(values, "areaId") || null,
              parentProjectId: field(values, "parentProjectId") || null,
            });
            router.refresh();
            return {
              message: `Created “${project.name}”.`,
              href: `/quests/projects/${project.id}`,
              linkLabel: "Open project",
            };
          }}
          afterActions={
            <ProjectFields
              areas={areas}
              projects={active}
              includeName={false}
            />
          }
        >
          <ProjectNameField />
        </WorkspaceForm>
      )}
      {form?.kind === "task" && form.sourceItem && (
        <SourceQuestForm
          sourceItem={form.sourceItem}
          projects={active.map((project) => ({
            id: project.id,
            title: project.name,
          }))}
          defaultProjectId={selectedProject?.id}
          opener={form.opener}
          onClose={close}
          onDismiss={closeSourceDraft}
          dialogTitle="New task"
          fieldsAfterActions
        />
      )}
    </div>
  );
}

function SourceIssueNotice({
  issue,
  sourceItem,
}: {
  issue: SourceIssue;
  sourceItem?: SourceItem;
}) {
  const message =
    issue === "archived"
      ? "This Library item is archived. Restore it before making a quest."
      : issue === "missing"
        ? "That Library capture is unavailable. Return to Quests and choose another source."
        : "The Library is unavailable. Reload to try again.";
  return (
    <section className="workspace-panel" aria-labelledby="source-issue-title">
      <h2 id="source-issue-title">Quest draft unavailable</h2>
      <p className="workspace-notice" role="alert">
        {message}
      </p>
      {sourceItem && (
        <p>
          <Link href={`/library/${encodeURIComponent(sourceItem.id)}`}>
            Open Library item
          </Link>
        </p>
      )}
    </section>
  );
}

function QuestViews({
  quests,
  projects = [],
  milestones = [],
}: {
  quests: Quest[];
  projects?: Project[];
  milestones?: Milestone[];
}) {
  const [view, setView] = useState<WorkspaceView>("board");
  const [readyOnly, setReadyOnly] = useState(false);
  const milestoneTitleCounts = titleCounts(
    milestones.length
      ? milestones
      : quests.flatMap((quest) =>
          quest.milestoneId && quest.milestoneTitle
            ? [{ id: quest.milestoneId, title: quest.milestoneTitle }]
            : [],
        ),
  );
  const controls = (
    <>
      <WorkspaceViewToggle
        label="Task view"
        view={view}
        onChange={setView}
        iconOnly={false}
      />
    </>
  );

  const visibleQuests = readyOnly
    ? quests.filter(
        (quest) =>
          (quest.status === "ready" || quest.status === "in_progress") &&
          !quest.blockedReason &&
          !quest.prerequisiteBlocked,
      )
    : quests;
  const content = !visibleQuests.length ? (
    <div className="workspace-empty">
      <h2>No tasks yet</h2>
      <p>Create a task when you’re ready.</p>
    </div>
  ) : view === "list" ? (
    <ul className="workspace-list">
      {visibleQuests.map((quest) => (
        <li key={quest.id}>
          <QuestCard
            quest={quest}
            projects={projects}
            milestoneTitleCounts={milestoneTitleCounts}
            showStatus
          />
        </li>
      ))}
    </ul>
  ) : (
    <WorkspaceBoard
      lanes={QUEST_STATUSES.map((id) => ({
        id,
        label: workspaceLabel(id),
        items: visibleQuests.filter((quest) => quest.status === id),
      }))}
      renderCard={(quest) => (
        <QuestCard
          quest={quest}
          projects={projects}
          milestoneTitleCounts={milestoneTitleCounts}
        />
      )}
    />
  );

  return (
    <>
      <div className="workspace-toolbar">
        {controls}
        <label className="workspace-inline-toggle">
          <input
            type="checkbox"
            checked={readyOnly}
            onChange={(event) => setReadyOnly(event.currentTarget.checked)}
          />
          Ready to start
        </label>
      </div>
      {content}
    </>
  );
}

function QuestCard({
  quest,
  projects,
  milestoneTitleCounts,
  showStatus,
}: {
  quest: Quest;
  projects: Project[];
  milestoneTitleCounts?: Map<string, number>;
  showStatus?: boolean;
}) {
  const project = projects.find(({ id }) => id === quest.projectId);
  return (
    <WorkspaceCard title={quest.title} href={`/tasks/${quest.id}`}>
      {project && <span>{project.name}</span>}
      {quest.milestoneTitle && quest.milestoneId && (
        <span>
          Milestone:{" "}
          {disambiguatedTargetTitle(
            quest.milestoneTitle,
            quest.milestoneId,
            milestoneTitleCounts ?? new Map(),
          )}
        </span>
      )}
      {showStatus && <span>{workspaceLabel(quest.status)}</span>}
      {quest.estimateMinutes !== null && (
        <span>{quest.estimateMinutes} min</span>
      )}
      {quest.blockedReason && (
        <span className="workspace-blocker">
          Blocked · {quest.blockedReason}
        </span>
      )}
      {quest.prerequisiteBlocked && (
        <span className="workspace-blocker">
          Waiting on:{" "}
          {quest.prerequisites
            .filter((item) => item.prerequisiteStatus !== "done")
            .map((item) => item.prerequisiteTitle)
            .join(", ")}
        </span>
      )}
    </WorkspaceCard>
  );
}

function ProjectFields({
  project,
  areas = [],
  projects = [],
  includeName = true,
}: {
  project?: Project;
  areas?: ProjectArea[];
  projects?: Project[];
  includeName?: boolean;
}) {
  return (
    <>
      {includeName && <ProjectNameField project={project} />}
      <label>
        Description
        <textarea
          name="description"
          defaultValue={project?.description}
          rows={4}
        />
      </label>
      <label>
        Area
        <select name="areaId" defaultValue={project?.directAreaId ?? ""}>
          <option value="">Inherit from parent</option>
          {areas
            .filter((area) => !area.archivedAt)
            .map((area) => (
              <option key={area.id} value={area.id}>
                {area.name}
              </option>
            ))}
        </select>
      </label>
      <label>
        Parent project
        <select
          name="parentProjectId"
          defaultValue={project?.parentProjectId ?? ""}
        >
          <option value="">No parent</option>
          {projects
            .filter(
              (candidate) =>
                candidate.id !== project?.id && candidate.state !== "archived",
            )
            .map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.name}
              </option>
            ))}
        </select>
      </label>
      {project && (
        <label>
          Project state
          <select name="state" defaultValue={project.state}>
            {PROJECT_STATES.filter(
              (state) => state !== "archived" && state !== "paused",
            ).map((state) => (
              <option key={state} value={state}>
                {workspaceLabel(state)}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}

function ProjectNameField({ project }: { project?: Project }) {
  return (
    <label>
      Name
      <input
        name="name"
        defaultValue={project?.name}
        required
        maxLength={200}
      />
    </label>
  );
}

function projectFields(values: FormData) {
  return {
    name: field(values, "name"),
    description: field(values, "description"),
    areaId: field(values, "areaId") || null,
    parentProjectId: field(values, "parentProjectId") || null,
  };
}

function changedFields(original: object, draft: object) {
  const before = new Map(Object.entries(original));
  return Object.fromEntries(
    Object.entries(draft).filter(([key, value]) => before.get(key) !== value),
  );
}

function QuestForm({
  quest,
  defaultProjectId,
  projects,
  projectQuests,
  opener,
  onClose,
}: {
  quest?: Quest;
  defaultProjectId?: string;
  projects: Project[];
  projectQuests: Quest[];
  opener: HTMLElement | null;
  onClose: () => void;
}) {
  const router = useRouter();
  const [initial] = useState(quest);
  const [conflictTask, setConflictTask] = useState<Quest | null>(null);
  const [projectId, setProjectId] = useState(
    quest?.projectId ?? defaultProjectId ?? "",
  );
  const [parentQuestId, setParentQuestId] = useState(
    quest?.parentQuestId ?? "",
  );
  const parentChoices = projectQuests.filter(
    (candidate) =>
      candidate.id !== quest?.id && candidate.projectId === (projectId || null),
  );
  const initialParent = projectQuests.find(
    (candidate) => candidate.id === quest?.parentQuestId,
  );
  const selectedParent = parentChoices.find(
    (candidate) => candidate.id === parentQuestId,
  );
  return (
    <WorkspaceForm
      title={quest ? "Edit task" : "New task"}
      opener={opener}
      onClose={onClose}
      onConflict={(failure) => {
        const task = (failure.body as { task?: Quest } | null)?.task;
        if (task) setConflictTask(task);
      }}
      submitLabel={quest ? "Save task" : "Create task"}
      repeatable={!quest}
      pendingIntentKey={!quest ? "workspace-task" : undefined}
      onSingleCreated={({ href }) => href && router.push(href)}
      onSubmit={async (values, requestId) => {
        const estimate = field(values, "estimateMinutes");
        const fields = {
          title: field(values, "title"),
          projectId: field(values, "projectId") || null,
          parentQuestId: field(values, "parentQuestId") || null,
          notes: field(values, "notes"),
          estimateMinutes: estimate ? Number(estimate) : null,
          blockedReason: field(values, "blockedReason").trim() || null,
        };
        if (quest && initial) {
          await workspaceWrite(`/api/tasks/${quest.id}`, "PATCH", {
            ...changedFields(initial, {
              ...fields,
              status: field(values, "status"),
            }),
            version: quest.version,
          });
          router.refresh();
        } else {
          const { task: created } = await workspaceWrite("/api/tasks", "POST", {
            ...fields,
            requestId,
          });
          router.refresh();
          return {
            message: `Created “${created.title}”.`,
            href: `/tasks/${created.id}`,
            linkLabel: "Open task",
          };
        }
      }}
    >
      {conflictTask && initial && (
        <section className="workspace-notice" role="alert">
          <strong>This task changed in another tab.</strong>
          <dl>
            {(
              [
                "title",
                "projectId",
                "parentQuestId",
                "notes",
                "status",
              ] as const
            ).map((name) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>
                  {String(initial[name] ?? "None")} →{" "}
                  {String(conflictTask[name] ?? "None")}
                </dd>
              </div>
            ))}
          </dl>
          <p>
            Review the changed fields, then close and reopen the editor to
            continue.
          </p>
        </section>
      )}
      <label>
        Title
        <input
          name="title"
          defaultValue={initial?.title}
          required
          maxLength={200}
        />
      </label>
      <label>
        Project
        <select
          name="projectId"
          value={projectId}
          onChange={(event) => {
            setProjectId(event.currentTarget.value);
            if (
              projectQuests.every(
                (candidate) =>
                  candidate.id !== parentQuestId ||
                  candidate.projectId !== event.currentTarget.value,
              )
            )
              setParentQuestId("");
          }}
        >
          <option value="">No project</option>
          {projects
            .filter(({ state }) => state !== "archived")
            .map((project) => (
              <option value={project.id} key={project.id}>
                {project.name}
              </option>
            ))}
        </select>
      </label>
      {quest && projectId && (
        <>
          <label>
            Parent task
            <select
              name="parentQuestId"
              value={parentQuestId}
              onChange={(event) => setParentQuestId(event.currentTarget.value)}
            >
              <option value="">No parent task</option>
              {parentChoices.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.title}
                </option>
              ))}
            </select>
          </label>
          <p className="workspace-subtitle">
            Before: {initialParent?.title ?? "No parent"} · After:{" "}
            {selectedParent?.title ?? "No parent"}
          </p>
        </>
      )}
      {quest && (
        <label>
          Status
          <select name="status" defaultValue={initial?.status}>
            {QUEST_STATUSES.map((status) => (
              <option key={status} value={status}>
                {workspaceLabel(status)}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Notes
        <textarea name="notes" defaultValue={initial?.notes} rows={4} />
      </label>
      <label>
        Estimate (minutes)
        <input
          name="estimateMinutes"
          type="number"
          min="1"
          max="2147483647"
          step="1"
          defaultValue={initial?.estimateMinutes ?? ""}
        />
      </label>
      <label>
        Blocker reason
        <input
          name="blockedReason"
          defaultValue={initial?.blockedReason ?? ""}
        />
      </label>
    </WorkspaceForm>
  );
}

export function ProjectPage({
  view,
  groups,
  areas = [],
  projects = [],
  children,
}: {
  view: ProjectOverview;
  groups: QuestGroup[] | null;
  areas?: ProjectArea[];
  projects?: Project[];
  children?: ReactNode;
}) {
  const { project, milestones, quests } = view;
  const endpoint = `/api/projects/${project.id}`;
  const archived = project.state === "archived";
  const router = useRouter();
  const [edit, setEdit] = useState<{
    opener: HTMLElement;
    project: Project;
  } | null>(null);
  const [quest, setQuest] = useState<HTMLElement | null>(null);
  const [newGroup, setNewGroup] = useState<HTMLElement | null>(null);
  const closeNewGroup = useCallback(() => setNewGroup(null), []);
  const closeProject = useCallback(() => setEdit(null), []);
  const closeQuest = useCallback(() => setQuest(null), []);
  const mutation = useWorkspaceWrite();
  return (
    <div className="workspace-shell">
      <Link href="/tasks">{workspaceLabels.tasks}</Link>
      <header className="workspace-heading">
        <div>
          <p className="eyebrow">Project</p>
          <h1>{project.name}</h1>
          <p className="workspace-project-meta">
            <span className="workspace-state">
              {workspaceLabel(project.state)}
            </span>
            {project.areaId && (
              <Link href={`/quests/areas/${project.areaId}`}>
                {project.areaName}
              </Link>
            )}
          </p>
          {view.breadcrumbs.length > 0 && (
            <nav
              aria-label="Project breadcrumbs"
              className="workspace-project-meta"
            >
              {view.breadcrumbs.map((crumb) => (
                <span key={crumb.id}>
                  {" "}
                  /{" "}
                  <Link href={`/quests/projects/${crumb.id}`}>
                    {crumb.name}
                  </Link>
                </span>
              ))}
            </nav>
          )}
        </div>
        <div className="workspace-actions">
          {!archived && (
            <button
              type="button"
              className="secondary-button"
              onClick={(event) =>
                setEdit({ opener: event.currentTarget, project })
              }
            >
              Edit project
            </button>
          )}
          <Link
            className="secondary-button"
            href={`/tasks?project=${encodeURIComponent(project.id)}`}
          >
            Search within this project
          </Link>
          <button
            type="button"
            className="secondary-button"
            disabled={mutation.pending}
            onClick={() =>
              void mutation.save(async () => {
                await workspaceWrite(endpoint, "PATCH", {
                  version: project.version,
                  ...(archived ? { action: "restore" } : { state: "archived" }),
                });
                router.refresh();
              })
            }
          >
            {archived ? "Restore project" : "Archive project"}
          </button>
        </div>
      </header>
      {mutation.error && (
        <p className="workspace-notice" role="alert">
          {mutation.error}
        </p>
      )}
      <section
        aria-labelledby="project-goal-heading"
        className="workspace-panel"
        id="project-goal"
      >
        <h2 id="project-goal-heading">Goal</h2>
        <p className="workspace-subtitle">
          {project.description.trim()
            ? project.description
            : "No goal recorded."}
        </p>
      </section>
      <ProjectResume view={view} />
      <section
        className="workspace-panel project-next-actions"
        aria-labelledby="project-next-heading"
      >
        <h2 id="project-next-heading">Next actions</h2>
        <div className="workspace-next-grid">
          {milestones.find((milestone) => !milestone.completedAt) && (
            <Link
              href={`#milestone-${milestones.find((milestone) => !milestone.completedAt)!.id}`}
            >
              Next milestone:{" "}
              {milestones.find((milestone) => !milestone.completedAt)!.title}
            </Link>
          )}
          {view.nextQuest && (
            <Link href={`/tasks/${view.nextQuest.id}`}>
              Next task: {view.nextQuest.title}
            </Link>
          )}
          {!view.nextQuest &&
            !milestones.find((milestone) => !milestone.completedAt) && (
              <span>No unfinished next action.</span>
            )}
        </div>
      </section>
      <nav className="workspace-section-links" aria-label="Project sections">
        <a href="#project-tasks">Tasks</a>
        <a href="#project-quests">Quests</a>
        {view.events.length > 0 && <a href="#project-activity">Activity</a>}
      </nav>
      {(view.children.length > 0 ||
        view.subtreeQuests.length > 0 ||
        view.subtreeGroups.length > 0) && (
        <section
          className="workspace-panel"
          aria-labelledby="project-hierarchy-heading"
          id="project-hierarchy"
        >
          <h2 id="project-hierarchy-heading">Project area</h2>
          {view.children.length > 0 && (
            <ul className="workspace-record-links">
              {view.children.map((child) => (
                <li key={child.id}>
                  <Link href={`/quests/projects/${child.id}`}>
                    {child.name}
                  </Link>
                  <span>{workspaceLabel(child.state)}</span>
                </li>
              ))}
            </ul>
          )}
          {view.subtreeQuests.length > 0 && (
            <>
              <h3>Subtree work</h3>
              <ul className="workspace-record-links">
                {view.subtreeQuests.map((item) => (
                  <li key={item.id}>
                    <Link href={`/tasks/${item.id}`}>{item.title}</Link>
                    <span>
                      {workspaceLabel(item.status)}{" "}
                      <WeeklyAddButton kind="task" id={item.id} />
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {view.subtreeGroups.length > 0 && (
            <>
              <h3>Quest groups</h3>
              <ul className="workspace-record-links">
                {view.subtreeGroups.map((group) => (
                  <li key={group.id}>
                    <Link href={`/quests/${group.id}`}>{group.title}</Link>
                    <span>
                      {group.progress.completed} of {group.progress.total}{" "}
                      complete <WeeklyAddButton kind="quest" id={group.id} />
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
      <OfflineSnapshotControls
        kind="project"
        id={project.id}
        sourceVersion={project.version}
      />
      <MilestonePanel
        project={project}
        milestones={milestones}
        quests={quests}
        milestoneProgress={view.milestoneProgress}
        completionTrails={view.completionTrails}
      />
      {children}
      <section
        className="workspace-panel"
        aria-labelledby="project-quests-heading"
        id="project-tasks"
      >
        <div className="workspace-heading">
          <h2 id="project-quests-heading">Tasks</h2>
          {!archived && (
            <button
              type="button"
              className="primary-button"
              onClick={(event) => setQuest(event.currentTarget)}
            >
              New task
            </button>
          )}
        </div>
        <QuestViews
          quests={quests}
          projects={[project]}
          milestones={milestones}
        />
      </section>
      <section
        className="workspace-panel"
        aria-labelledby="project-quest-groups-heading"
        id="project-quests"
      >
        <div className="workspace-heading">
          <h2 id="project-quest-groups-heading">Quests</h2>
          {!archived && (
            <button
              className="secondary-button"
              type="button"
              onClick={(event) => setNewGroup(event.currentTarget)}
            >
              New quest
            </button>
          )}
        </div>
        {groups ? (
          <QuestGroupList groups={groups} />
        ) : (
          <p role="status">Quests are unavailable.</p>
        )}
      </section>
      {newGroup && (
        <QuestGroupForm
          projects={[project]}
          defaultProjectId={project.id}
          opener={newGroup}
          onClose={closeNewGroup}
        />
      )}
      {edit && (
        <WorkspaceForm
          title="Edit project"
          opener={edit.opener}
          onClose={closeProject}
          submitLabel="Save project"
          onSubmit={async (values) => {
            await workspaceWrite(endpoint, "PATCH", {
              ...changedFields(edit.project, {
                ...projectFields(values),
                state: field(values, "state"),
              }),
              version: project.version,
            });
            router.refresh();
          }}
        >
          <ProjectFields
            project={edit.project}
            areas={areas}
            projects={projects}
          />
        </WorkspaceForm>
      )}
      {quest && !archived && (
        <QuestForm
          projects={[project]}
          projectQuests={quests}
          defaultProjectId={project.id}
          opener={quest}
          onClose={closeQuest}
        />
      )}
    </div>
  );
}

function disambiguatedTargetTitle(
  title: string,
  id: string,
  counts: Map<string, number>,
) {
  return counts.get(title)! > 1 ? `${title} · ${id.slice(0, 8)}` : title;
}

function titleCounts(items: Array<{ id: string; title: string }>) {
  const counts = new Map<string, number>();
  for (const item of items)
    counts.set(item.title, (counts.get(item.title) ?? 0) + 1);
  return counts;
}

function MilestonePanel({
  project,
  milestones,
  quests,
  milestoneProgress,
  completionTrails,
}: {
  project: Project;
  milestones: Milestone[];
  quests: Quest[];
  milestoneProgress: ProjectOverview["milestoneProgress"];
  completionTrails?: ProjectOverview["completionTrails"];
}) {
  const router = useRouter();
  const mutation = useWorkspaceWrite();
  const [edit, setEdit] = useState<{
    milestone?: Milestone;
    opener: HTMLElement;
  } | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [insertAfterId, setInsertAfterId] = useState("");
  const [savedMilestoneId, setSavedMilestoneId] = useState<string | null>(null);
  const close = useCallback(() => setEdit(null), []);
  const endpoint = `/api/projects/${project.id}/milestones`;
  const archived = project.state === "archived";
  const current = milestones.find(
    (milestone) => milestone.id === edit?.milestone?.id,
  );
  useEffect(() => {
    if (!savedMilestoneId) return;
    document.getElementById("milestone-" + savedMilestoneId)?.focus();
  }, [savedMilestoneId, milestones]);
  return (
    <section className="workspace-panel" aria-labelledby="milestones-heading">
      <div className="workspace-heading">
        <div>
          <h2 id="milestones-heading">Milestones</h2>
          {milestoneProgress.total > 0 && (
            <p className="workspace-subtitle" role="status">
              {milestoneProgress.completed} of {milestoneProgress.total}{" "}
              complete
            </p>
          )}
        </div>
        {!archived && (
          <button
            className="secondary-button"
            type="button"
            onClick={(event) => {
              setDraftTitle("");
              setInsertAfterId(milestones.at(-1)?.id ?? "");
              setEdit({ opener: event.currentTarget });
            }}
          >
            Add milestone
          </button>
        )}
      </div>
      {!milestones.length && <p>No milestones yet.</p>}
      <ol className="workspace-milestone-list">
        {milestones.map((milestone) => (
          <li
            className="workspace-milestone"
            id={`milestone-${milestone.id}`}
            data-completed={milestone.completedAt ? "true" : undefined}
            key={milestone.id}
            tabIndex={-1}
          >
            <label>
              <input
                type="checkbox"
                checked={Boolean(milestone.completedAt)}
                disabled={archived || mutation.pending}
                onChange={(event) => {
                  const completed = event.currentTarget.checked;
                  void mutation.save(async () => {
                    await workspaceWrite(
                      `${endpoint}/${milestone.id}`,
                      "PATCH",
                      { version: milestone.version, completed },
                    );
                    router.refresh();
                  });
                }}
              />
              <span>{milestone.title}</span>
            </label>
            <span className="milestone-state">
              {milestone.completedAt ? "Complete" : "Open"}
            </span>
            {!archived && (
              <button
                className="secondary-button"
                type="button"
                onClick={(event) => {
                  setDraftTitle(milestone.title);
                  setEdit({ milestone, opener: event.currentTarget });
                }}
              >
                Edit<span className="sr-only"> {milestone.title}</span>
              </button>
            )}
            {(milestone.completedAt ||
              (completionTrails?.[milestone.id]?.length ?? 0) > 0) && (
              <CompletionTrail
                milestone={milestone}
                entries={completionTrails?.[milestone.id] ?? []}
              />
            )}
          </li>
        ))}
      </ol>
      {mutation.error && (
        <p className="workspace-notice" role="alert">
          {mutation.error}
        </p>
      )}
      {savedMilestoneId && (
        <p className="workspace-notice" role="status">
          Milestone saved.{" "}
          <button
            type="button"
            className="link-button"
            onClick={() =>
              document.getElementById("milestone-" + savedMilestoneId)?.focus()
            }
          >
            Focus milestone
          </button>
        </p>
      )}
      {edit && (
        <WorkspaceForm
          title={current ? "Edit milestone" : "Add milestone"}
          opener={edit.opener}
          onClose={close}
          submitLabel={current ? "Save milestone" : "Add milestone"}
          repeatable={!current}
          onSubmit={async (values, requestId) => {
            const title = field(values, "title");
            if (current) {
              await workspaceWrite(`${endpoint}/${current.id}`, "PATCH", {
                title,
                version: current.version,
              });
              setSavedMilestoneId(current.id);
            } else {
              const position = insertAfterId
                ? (milestones.find((item) => item.id === insertAfterId)
                    ?.position ?? -1) + 1
                : 0;
              const result = await workspaceWrite(endpoint, "POST", {
                title,
                requestId,
                position,
              });
              setSavedMilestoneId(result.milestone?.id ?? null);
            }
            router.refresh();
            if (!current) {
              return { message: `Created “${title}”.` };
            }
          }}
        >
          <p className="workspace-form-note">
            Position preview:{" "}
            {current
              ? `before ${milestones.find((item) => item.position > current.position)?.title ?? "the end"}`
              : `after ${milestones.at(-1)?.title ?? "the project start"}`}
            .
            {current &&
              ` ${quests.filter((quest) => quest.milestoneId === current.id).length} linked task${quests.filter((quest) => quest.milestoneId === current.id).length === 1 ? "" : "s"} will keep this milestone.`}
            {draftTitle.trim() &&
              milestones.some(
                (item) =>
                  item.id !== current?.id &&
                  item.title.toLocaleLowerCase() ===
                    draftTitle.trim().toLocaleLowerCase(),
              ) &&
              " Another milestone in this project has this title."}
          </p>
          {!current && milestones.length > 0 && (
            <label>
              Insert after
              <select
                value={insertAfterId}
                onChange={(event) =>
                  setInsertAfterId(event.currentTarget.value)
                }
              >
                <option value="">Project start</option>
                {milestones.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Milestone title
            <input
              name="title"
              value={draftTitle}
              onChange={(event) => setDraftTitle(event.currentTarget.value)}
              required
              maxLength={200}
            />
          </label>
        </WorkspaceForm>
      )}
    </section>
  );
}

function TrailLink({
  href,
  children,
  available,
}: {
  href: string;
  children: ReactNode;
  available: boolean;
}) {
  return available ? (
    <Link href={href}>{children}</Link>
  ) : (
    <span>{children}</span>
  );
}

function CompletionTrail({
  milestone,
  entries,
}: {
  milestone: Milestone;
  entries: CompletionTrailRead[];
}) {
  return (
    <section
      className="completion-trail"
      aria-labelledby={`completion-trail-${milestone.id}`}
    >
      <h3 id={`completion-trail-${milestone.id}`}>Completion trail</h3>
      {!entries.length && (
        <p className="completion-trail-empty">
          Prior completion — provenance unavailable.
        </p>
      )}
      {entries.map((entry) => (
        <TrailEntry key={entry.eventId} entry={entry} />
      ))}
    </section>
  );
}

function TrailEntry({ entry }: { entry: CompletionTrailRead }) {
  if (!entry.trail)
    return (
      <article className="completion-trail-entry">
        <p className="eyebrow">Prior completion</p>
        <p>Provenance unavailable.</p>
        <p className="completion-trail-meta">
          Completion event <code>{entry.eventId}</code>
        </p>
      </article>
    );
  const trail = entry.trail;
  const evidence = entry.evidence;
  return (
    <article className="completion-trail-entry">
      <p className="eyebrow">
        Completed{" "}
        <time dateTime={trail.completedAt}>
          {eventDate.format(new Date(trail.completedAt))}
        </time>
      </p>
      <ol className="completion-trail-list">
        {trail.checkpoint && (
          <li>
            <time dateTime={trail.checkpoint.savedAt}>
              {eventDate.format(new Date(trail.checkpoint.savedAt))}
            </time>
            <span>
              Checkpoint saved
              {trail.checkpoint.nextAction
                ? ` · Next: ${trail.checkpoint.nextAction}`
                : ""}
            </span>
          </li>
        )}
        {trail.quests.map((quest) => {
          const questAvailable =
            evidence?.quests[quest.id]?.status === "available";
          return (
            <li key={quest.id}>
              <span>
                Quest:{" "}
                <TrailLink
                  href={`/tasks/${quest.id}`}
                  available={questAvailable}
                >
                  {questAvailable
                    ? quest.id.slice(0, 8)
                    : "historical quest unavailable"}
                </TrailLink>
              </span>
              {quest.decisions.length > 0 && (
                <ul className="completion-trail-details">
                  {quest.decisions.map((decision) => {
                    const runAvailable =
                      evidence?.runs[decision.runId]?.status === "available";
                    return (
                      <li key={decision.eventId}>
                        <time dateTime={decision.at}>
                          {eventDate.format(new Date(decision.at))}
                        </time>{" "}
                        {decision.type.replaceAll("_", " ")} ·{" "}
                        <TrailLink
                          href={`/runs/${decision.runId}`}
                          available={runAvailable}
                        >
                          {runAvailable ? "Open run" : "run unavailable"}
                        </TrailLink>
                      </li>
                    );
                  })}
                </ul>
              )}
              {quest.acceptedArtifact && (
                <p className="completion-trail-details">
                  Accepted artifact:{" "}
                  {evidence?.artifacts[quest.acceptedArtifact.runId]?.status ===
                  "available" ? (
                    <TrailLink
                      href={`/runs/${quest.acceptedArtifact.runId}`}
                      available={true}
                    >
                      Open artifact in run
                    </TrailLink>
                  ) : (
                    "artifact unavailable"
                  )}
                </p>
              )}
              {quest.provenance?.status === "recorded" && (
                <ul className="completion-trail-details">
                  {quest.provenance.sourceIds.map((sourceId) => {
                    const sourceAvailable =
                      evidence?.provenance[sourceId]?.status === "available";
                    return (
                      <li key={sourceId}>
                        Source:{" "}
                        <TrailLink
                          href={`/library/${sourceId}`}
                          available={sourceAvailable}
                        >
                          {sourceAvailable
                            ? "Open source"
                            : "source unavailable"}
                        </TrailLink>
                      </li>
                    );
                  })}
                </ul>
              )}
              {quest.provenance?.status === "missing" && (
                <p className="completion-trail-details">
                  Provenance missing: {quest.provenance.reason}
                </p>
              )}
            </li>
          );
        })}
      </ol>
      {(trail.omitted.completedQuestCount > 0 ||
        trail.omitted.decisionCount > 0) && (
        <p className="completion-trail-meta">
          {trail.omitted.completedQuestCount > 0
            ? `${trail.omitted.completedQuestCount} completed quest${trail.omitted.completedQuestCount === 1 ? "" : "s"} omitted. `
            : ""}
          {trail.omitted.decisionCount > 0
            ? `${trail.omitted.decisionCount} decision${trail.omitted.decisionCount === 1 ? "" : "s"} omitted.`
            : ""}
        </p>
      )}
    </article>
  );
}

export function QuestPage({
  view,
  group,
  prerequisiteChoices,
  origin = "tasks",
  returnHref: requestedReturnHref,
  children,
}: {
  view: QuestView;
  group: { id: string; title: string } | null;
  origin?: "tasks" | "weekly" | "search";
  returnHref?: string;
  prerequisiteChoices: Array<
    Pick<Quest, "id" | "title"> & { projectName: string | null }
  >;
  children?: ReactNode;
}) {
  const { quest, projects, projectMilestones } = view;
  const project = projects.find(({ id }) => id === quest.projectId);
  const archivedTask = Boolean(quest.archivedAt);
  const router = useRouter();
  const mutation = useWorkspaceWrite();
  const [edit, setEdit] = useState<HTMLElement | null>(null);
  const returnHref =
    requestedReturnHref ?? (origin === "weekly" ? "/weekly" : "/tasks");
  const close = useCallback(() => setEdit(null), []);
  const blocked = Boolean(quest.blockedReason || quest.prerequisiteBlocked);
  const markDone = () =>
    void mutation.save(async () => {
      await workspaceWrite(`/api/tasks/${quest.id}`, "PATCH", {
        version: quest.version,
        status: "done",
      });
      router.refresh();
    });
  return (
    <div className="workspace-shell">
      <Link href={returnHref}>
        {returnHref.startsWith("/weekly")
          ? "Back to weekly"
          : returnHref.includes("?")
            ? "Back to task search"
            : workspaceLabels.tasks}
      </Link>
      <header className="workspace-heading">
        <div>
          <p className="eyebrow">{workspaceLabels.task}</p>
          <h1>{quest.title}</h1>
        </div>
        <div className="workspace-actions">
          {!archivedTask &&
            project?.state !== "archived" &&
            quest.status !== "done" &&
            (blocked ? (
              <a className="secondary-button" href="#task-notes">
                View blocker
              </a>
            ) : (
              <button
                className="primary-button"
                type="button"
                disabled={mutation.pending}
                onClick={markDone}
              >
                Mark done
              </button>
            ))}
          {project?.state !== "archived" && !archivedTask && (
            <button
              className="secondary-button"
              type="button"
              onClick={(event) => setEdit(event.currentTarget)}
            >
              Edit task
            </button>
          )}
        </div>
      </header>
      {mutation.error && (
        <p className="workspace-notice" role="alert">
          {mutation.error}
        </p>
      )}
      <div className="workspace-project-meta">
        <span className="workspace-state">{workspaceLabel(quest.status)}</span>
        {archivedTask && <span>Archived task</span>}
        {quest.estimateMinutes !== null && (
          <span>{quest.estimateMinutes} minutes</span>
        )}
        {project?.state === "archived" && <span>Archived project</span>}
      </div>
      <nav aria-label="Task hierarchy" className="workspace-project-meta">
        {project?.areaId && project.areaName && (
          <>
            <Link href={`/quests/areas/${project.areaId}`}>
              {project.areaName}
            </Link>
            <span aria-hidden="true">›</span>
          </>
        )}
        {project ? (
          <Link href={projectHref(project.id)}>{project.name}</Link>
        ) : (
          <span>No project</span>
        )}
        {group && (
          <>
            <span aria-hidden="true">›</span>
            <Link href={questGroupHref(group.id)}>{group.title}</Link>
          </>
        )}
      </nav>
      <section className="workspace-panel" id="task-notes">
        <h2>Notes</h2>
        <p className="workspace-subtitle">{quest.notes || "No notes yet."}</p>
        {quest.blockedReason && (
          <p className="workspace-blocker">Blocked · {quest.blockedReason}</p>
        )}
        {quest.prerequisiteBlocked && (
          <p className="workspace-blocker">
            Waiting on:{" "}
            {quest.prerequisites
              .filter((item) => item.prerequisiteStatus !== "done")
              .map((item) => item.prerequisiteTitle)
              .join(", ")}
          </p>
        )}
      </section>
      {(quest.milestoneId || projectMilestones.length > 0) && (
        <TaskMilestonePanel
          key={`${quest.version}:${quest.milestoneId ?? ""}`}
          quest={quest}
          milestones={projectMilestones}
          editable={project?.state !== "archived" && !archivedTask}
        />
      )}
      <QuestPrerequisitePanel
        quest={quest}
        candidates={prerequisiteChoices}
        editable={project?.state !== "archived" && !archivedTask}
      />
      <TaskDependencySummary quest={quest} />
      <OfflineSnapshotControls
        kind="quest"
        id={quest.id}
        sourceVersion={quest.version}
      />
      {children}
      {edit && (
        <QuestForm
          quest={quest}
          projects={projects}
          projectQuests={view.projectQuests}
          opener={edit}
          onClose={close}
        />
      )}
    </div>
  );
}

function TaskDependencySummary({ quest }: { quest: Quest }) {
  const unresolved = quest.prerequisites.find(
    (item) => item.prerequisiteStatus !== "done" && !item.prerequisiteArchived,
  );
  return (
    <section
      className="workspace-panel"
      aria-labelledby="task-dependency-summary"
    >
      <h2 id="task-dependency-summary">Dependency summary</h2>
      {unresolved ? (
        <p className="workspace-blocker">
          First unresolved prerequisite:{" "}
          <Link href={`/tasks/${unresolved.prerequisiteQuestId}`}>
            {unresolved.prerequisiteTitle}
          </Link>
        </p>
      ) : (
        <p>No unresolved prerequisites.</p>
      )}
      <h3>What this unblocks</h3>
      <p className="workspace-subtitle">
        Dependent tasks appear here when they are linked to this task.
        Completing this task will make any waiting dependents actionable.
      </p>
    </section>
  );
}

function TaskMilestonePanel({
  quest,
  milestones,
  editable,
}: {
  quest: Quest;
  milestones: Milestone[];
  editable: boolean;
}) {
  const router = useRouter();
  const mutation = useWorkspaceWrite();
  const [milestoneId, setMilestoneId] = useState(quest.milestoneId ?? "");
  const milestoneTitleCounts = titleCounts(milestones);
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void mutation.save(async () => {
      await workspaceWrite(`/api/tasks/${quest.id}`, "PATCH", {
        version: quest.version,
        milestoneId: milestoneId || null,
      });
      router.refresh();
    });
  };
  return (
    <section
      className="workspace-panel"
      aria-labelledby="quest-grouping-heading"
    >
      <h2 id="quest-grouping-heading">Project milestone</h2>
      {editable ? (
        <form className="workspace-grouping-form" onSubmit={save}>
          <label>
            Milestone
            <select
              value={milestoneId}
              disabled={mutation.pending}
              onChange={(event) => setMilestoneId(event.currentTarget.value)}
            >
              <option value="">No milestone</option>
              {milestones.map((item) => (
                <option key={item.id} value={item.id}>
                  {disambiguatedTargetTitle(
                    item.title,
                    item.id,
                    milestoneTitleCounts,
                  )}
                </option>
              ))}
            </select>
          </label>
          <button
            className="primary-button"
            type="submit"
            disabled={mutation.pending}
          >
            {mutation.pending ? "Saving…" : "Save milestone"}
          </button>
        </form>
      ) : (
        <p>Restore the project before changing the milestone.</p>
      )}
      {mutation.error && (
        <p className="workspace-notice" role="alert">
          {mutation.error}
        </p>
      )}
    </section>
  );
}

function QuestPrerequisitePanel({
  quest,
  candidates,
  editable,
}: {
  quest: Quest;
  candidates: Array<
    Pick<Quest, "id" | "title"> & { projectName: string | null }
  >;
  editable: boolean;
}) {
  const router = useRouter();
  const mutation = useWorkspaceWrite();
  const [selected, setSelected] = useState("");
  const linked = new Set(
    quest.prerequisites.map((item) => item.prerequisiteQuestId),
  );
  const available = candidates.filter(
    (candidate) => candidate.id !== quest.id && !linked.has(candidate.id),
  );
  const save = (action: () => Promise<void>) =>
    void mutation.save(async () => {
      await action();
      setSelected("");
      router.refresh();
    });
  return (
    <section
      className="workspace-panel"
      aria-labelledby="quest-prerequisites-heading"
    >
      <div className="workspace-heading">
        <div>
          <h2 id="quest-prerequisites-heading">Prerequisites</h2>
          <p className="workspace-subtitle">
            Complete these tasks before advancing this task.
          </p>
        </div>
      </div>
      {quest.prerequisites.length ? (
        <ul className="workspace-prerequisite-list">
          {quest.prerequisites.map((item) => (
            <li key={item.id}>
              <span>
                <Link href={`/tasks/${item.prerequisiteQuestId}`}>
                  {item.prerequisiteTitle}
                </Link>{" "}
                <span className="workspace-state">
                  {item.prerequisiteArchived
                    ? "Archived"
                    : workspaceLabel(item.prerequisiteStatus)}
                </span>
              </span>
              {editable && (
                <button
                  className="secondary-button"
                  type="button"
                  disabled={mutation.pending}
                  onClick={() =>
                    save(() =>
                      workspaceWrite(
                        `/api/tasks/${quest.id}/prerequisites`,
                        "DELETE",
                        {
                          edgeId: item.id,
                          version: item.version,
                          requestId: requestId(),
                        },
                      ),
                    )
                  }
                >
                  Remove
                  <span className="sr-only"> {item.prerequisiteTitle}</span>
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p>No prerequisites yet.</p>
      )}
      {editable && available.length > 0 && (
        <form
          className="workspace-prerequisite-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!selected) return;
            save(() =>
              workspaceWrite(`/api/tasks/${quest.id}/prerequisites`, "POST", {
                requestId: requestId(),
                prerequisiteTaskId: selected,
              }),
            );
          }}
        >
          <label>
            Add prerequisite
            <select
              value={selected}
              disabled={mutation.pending}
              onChange={(event) => setSelected(event.currentTarget.value)}
            >
              <option value="">Choose a task</option>
              {available.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.title} · {candidate.projectName ?? "No project"}
                </option>
              ))}
            </select>
          </label>
          <button
            className="primary-button"
            type="submit"
            disabled={mutation.pending || !selected}
          >
            Add prerequisite
          </button>
        </form>
      )}
      {mutation.error && (
        <p className="workspace-notice" role="alert">
          {mutation.error}
        </p>
      )}
    </section>
  );
}
