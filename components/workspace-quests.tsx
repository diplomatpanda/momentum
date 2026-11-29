"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronDown, ChevronRight, Folder } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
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
import {
  QuestGroupForm,
  QuestGroupList,
  QuestGroupsWorkspace,
} from "./quest-groups";
import { requestId } from "./camp";
import { WorkspaceTemplates } from "./workspace-templates";
import { SourceQuestForm, type SourceQuestItem } from "./source-quest-form";
import { WeeklyAddButton } from "./weekly-add-button";
import { TaskTree } from "./task-tree";
import {
  WorkspaceBoard,
  WorkspaceCard,
  WorkspaceViewToggle,
  type WorkspaceView,
} from "./workspace-layout";
import {
  questSection,
  questWorkspaceTitleId,
} from "../lib/quest-workspace-nav";

type OpenForm = {
  kind: "project" | "area" | "task" | "group";
  opener: HTMLElement | null;
};
type SourceItem = SourceQuestItem;
type SourceIssue = "archived" | "missing" | "unavailable";

const eventDate = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeZone: "UTC",
});

export function WorkspaceUnavailable() {
  return (
    <section className="workspace-shell">
      <h1>Workspace unavailable</h1>
      <p>Reload to try again.</p>
      <Link href="/quests">Back to quests</Link>
    </section>
  );
}

export function QuestsWorkspace({
  workspace,
  groups,
  initialNewProject,
  initialSourceItem,
  initialSourceIssue,
}: {
  workspace: Workspace;
  groups: QuestGroup[] | null;
  initialNewProject: boolean;
  initialSourceItem?: SourceItem;
  initialSourceIssue?: SourceIssue | null;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const section = questSection(params.get("view"));
  // Preserve Task filters and the chosen view when navigating between sections.
  const [tasksVisited, setTasksVisited] = useState(section.id === "board");
  if (section.id === "board" && !tasksVisited) setTasksVisited(true);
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
      next.size ? `/quests?${next}` : "/quests",
    );
    window.setTimeout(
      () => document.getElementById(questWorkspaceTitleId)?.focus(),
      0,
    );
  }, [setForm]);
  const [selected, setSelected] = useState("");
  const [projectSearch, setProjectSearch] = useState("");
  const [questView, setQuestView] = useState<WorkspaceView>("list");
  const [projectView, setProjectView] = useState<WorkspaceView>("list");
  const active = workspace.projects.filter(
    (project) => project.state !== "archived",
  );
  const archived = workspace.projects.filter(
    (project) => project.state === "archived",
  );
  const archivedIds = new Set(archived.map((project) => project.id));
  const selectedProjectIds = new Set<string>();
  if (selected && selected !== "standalone") {
    const pending = [selected];
    while (pending.length) {
      const id = pending.shift();
      if (!id || selectedProjectIds.has(id)) continue;
      selectedProjectIds.add(id);
      active.forEach((project) => {
        if (project.parentProjectId === id) pending.push(project.id);
      });
    }
  }
  function matchesProject(projectId: string | null) {
    return (
      !selected ||
      (selected === "standalone"
        ? projectId === null
        : projectId !== null && selectedProjectIds.has(projectId))
    );
  }
  const availableTasks = workspace.quests.filter(
    (task) => !task.projectId || !archivedIds.has(task.projectId),
  );
  const activeGroups = (groups ?? []).filter((group) => !group.archived);
  const groupById = new Map(activeGroups.map((group) => [group.id, group]));
  function taskTreeProject(task: Quest) {
    const group = task.questGroupId && groupById.get(task.questGroupId);
    return group ? group.projectId : task.projectId;
  }
  const treeProjects = active.filter((project) => matchesProject(project.id));
  const treeGroups = activeGroups.filter((group) =>
    matchesProject(group.projectId),
  );
  const treeTasks = availableTasks.filter((task) =>
    matchesProject(taskTreeProject(task)),
  );
  const archivedTasks = (workspace.archivedTasks ?? []).filter((task) =>
    matchesProject(taskTreeProject(task)),
  );
  const selectedProject = active.find((project) => project.id === selected);
  const areas = workspace.areas ?? [];
  return (
    <div className="workspace-shell quest-workspace">
      {initialSourceIssue && (
        <SourceIssueNotice
          issue={initialSourceIssue}
          sourceItem={initialSourceItem}
        />
      )}
      {tasksVisited && (
        <div className="quest-view-content" hidden={section.id !== "board"}>
          <QuestViews
            quests={availableTasks.filter((task) =>
              matchesProject(task.projectId),
            )}
            projects={treeProjects}
            hierarchy={{ tasks: treeTasks, groups: treeGroups, archivedTasks }}
            filter={
              <select
                aria-label="Project filter"
                value={selected}
                onChange={(event) => setSelected(event.target.value)}
              >
                <option value="">All projects</option>
                <option value="standalone">No project</option>
                {active.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            }
            selectedProjectLink={
              selectedProject && (
                <Link
                  className="workspace-open-project"
                  href={`/quests/projects/${selectedProject.id}`}
                >
                  Open project
                </Link>
              )
            }
          />
        </div>
      )}
      {section.id === "quests" && (
        <section aria-label="Quest groups">
          {groups ? (
            <QuestGroupsWorkspace
              groups={groups}
              tasks={workspace.quests}
              view={questView}
              onViewChange={setQuestView}
            />
          ) : (
            <p role="status">Quests are unavailable.</p>
          )}
        </section>
      )}
      {section.id === "projects" && (
        <section aria-label="Active projects">
          <div className="workspace-task-controls">
            <label className="project-list-filter">
              <span className="sr-only">Search projects</span>
              <input
                className="project-list-search"
                type="search"
                value={projectSearch}
                onChange={(event) => setProjectSearch(event.target.value)}
                placeholder="Search projects"
              />
            </label>
            <WorkspaceViewToggle
              label="Project view"
              view={projectView}
              onChange={setProjectView}
            />
          </div>
          {active.length ? (
            <ProjectLinks
              projects={active}
              areas={areas}
              query={projectSearch}
              view={projectView}
            />
          ) : (
            <p className="workspace-empty">No active projects.</p>
          )}
        </section>
      )}
      {section.id === "projects" && archived.length > 0 && (
        <details className="workspace-archived-projects">
          <summary>Archived projects</summary>
          <ProjectLinks
            projects={archived}
            areas={areas}
            query={projectSearch}
            view={projectView}
          />
        </details>
      )}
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
        {section.id === "quests" && (
          <button
            className="secondary-button"
            type="button"
            onClick={(event) =>
              setForm({ kind: "group", opener: event.currentTarget })
            }
          >
            New quest
          </button>
        )}
        {section.id === "projects" && (
          <>
            <button
              className="secondary-button"
              type="button"
              onClick={(event) =>
                setForm({ kind: "project", opener: event.currentTarget })
              }
            >
              New project
            </button>
            <button
              className="secondary-button"
              type="button"
              onClick={(event) =>
                setForm({ kind: "area", opener: event.currentTarget })
              }
            >
              New area
            </button>
          </>
        )}
        {planningVisited && <WorkspaceTemplates projects={active} />}
      </details>
      {form?.kind === "group" && form.opener && (
        <QuestGroupForm
          projects={active}
          opener={form.opener}
          onClose={close}
        />
      )}
      {form?.kind === "project" && (
        <WorkspaceForm
          title="New project"
          onClose={close}
          opener={form.opener}
          submitLabel="Create project"
          onSubmit={async (values, requestId) => {
            const { project } = await workspaceWrite("/api/projects", "POST", {
              ...projectFields(values),
              requestId,
              areaId: field(values, "areaId") || null,
              parentProjectId: field(values, "parentProjectId") || null,
            });
            router.push(`/quests/projects/${project.id}`);
          }}
        >
          <ProjectFields areas={areas} projects={active} />
        </WorkspaceForm>
      )}
      {form?.kind === "area" && (
        <WorkspaceForm
          title="New area"
          onClose={close}
          opener={form.opener}
          submitLabel="Create area"
          onSubmit={async (values, requestId) => {
            await workspaceWrite("/api/areas", "POST", {
              requestId,
              name: field(values, "name"),
              description: field(values, "description"),
            });
            router.refresh();
          }}
        >
          <label>
            Name
            <input name="name" required maxLength={200} />
          </label>
          <label>
            Description
            <textarea name="description" rows={3} />
          </label>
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
        />
      )}
    </div>
  );
}

function ProjectLinks({
  projects,
  areas = [],
  query,
  view,
}: {
  projects: Project[];
  areas?: ProjectArea[];
  query: string;
  view: WorkspaceView;
}) {
  const areaHeadingPrefix = useId();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [openAreas, setOpenAreas] = useState<Record<string, boolean>>({});
  const term = query.trim().toLocaleLowerCase();
  const projectById = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects],
  );
  const childrenByParent = useMemo(() => {
    const children = new Map<string, Project[]>();
    for (const project of projects) {
      if (
        !project.parentProjectId ||
        !projectById.has(project.parentProjectId)
      ) {
        continue;
      }
      const list = children.get(project.parentProjectId) ?? [];
      list.push(project);
      children.set(project.parentProjectId, list);
    }
    return children;
  }, [projectById, projects]);
  const visibleIds = useMemo(() => {
    if (!term) return new Set(projects.map((project) => project.id));
    const visible = new Set<string>();
    for (const project of projects) {
      if (!project.name.toLocaleLowerCase().includes(term)) continue;
      visible.add(project.id);
      let parentId = project.parentProjectId;
      const seen = new Set<string>();
      while (parentId && !seen.has(parentId)) {
        seen.add(parentId);
        visible.add(parentId);
        parentId = projectById.get(parentId)?.parentProjectId ?? null;
      }
    }
    return visible;
  }, [projectById, projects, term]);
  if (!visibleIds.size)
    return <p className="workspace-empty">No projects match that search.</p>;
  if (view === "board") {
    const matches = projects.filter((project) =>
      project.name.toLocaleLowerCase().includes(term),
    );
    return (
      <WorkspaceBoard
        lanes={PROJECT_STATES.flatMap((state) => {
          const items = matches.filter((project) => project.state === state);
          return items.length
            ? [{ id: state, label: workspaceLabel(state), items }]
            : [];
        })}
        renderCard={(project) => (
          <WorkspaceCard
            title={project.name}
            href={`/quests/projects/${project.id}`}
          >
            {project.areaName && <span>{project.areaName}</span>}
            {project.parentProjectName && (
              <span>Child of {project.parentProjectName}</span>
            )}
          </WorkspaceCard>
        )}
      />
    );
  }
  const sorted = (items: Project[]) =>
    [...items]
      .filter((project) => visibleIds.has(project.id))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const rows = (items: Project[]) => {
    const ids = new Set(items.map((project) => project.id));
    const roots = sorted(items).filter(
      (project) =>
        !project.parentProjectId || !ids.has(project.parentProjectId),
    );
    const render = (project: Project): ReactNode => {
      const children = sorted(childrenByParent.get(project.id) ?? []).filter(
        (child) => ids.has(child.id),
      );
      const key = `${project.id}:${term}`;
      const expanded = open[key] ?? Boolean(term);
      const childrenId = `project-children-${project.id}`;
      const Chevron = expanded ? ChevronDown : ChevronRight;
      return (
        <li
          key={project.id}
          className={`task-tree-node task-tree-project${project.parentProjectId ? " task-tree-subproject" : ""}`}
        >
          <div className="task-tree-row workspace-project-tree-row">
            {children.length > 0 && (
              <button
                className="task-tree-icon-button workspace-project-tree-toggle"
                type="button"
                aria-expanded={expanded}
                aria-controls={childrenId}
                aria-label={`${expanded ? "Collapse" : "Expand"} ${project.name}`}
                onClick={() =>
                  setOpen((current) => ({ ...current, [key]: !expanded }))
                }
              >
                <Chevron size={18} aria-hidden="true" />
              </button>
            )}
            <Folder size={17} aria-hidden="true" />
            <Link
              className="workspace-tree-title"
              href={`/quests/projects/${project.id}`}
            >
              {project.name}
            </Link>
            <span className="task-tree-count">
              {workspaceLabel(project.state)}
            </span>
          </div>
          {project.parentProjectName &&
            project.parentProjectId &&
            !ids.has(project.parentProjectId) && (
              <p className="workspace-tree-context">
                Child of {project.parentProjectName}
              </p>
            )}
          {children.length > 0 && (
            <div
              className="task-tree-children"
              id={childrenId}
              hidden={!expanded}
            >
              {expanded && (
                <ul className="workspace-tree-rows">{children.map(render)}</ul>
              )}
            </div>
          )}
        </li>
      );
    };
    return roots.map(render);
  };
  const grouped = areas
    .map((area) => ({
      area,
      projects: projects.filter((project) => project.areaId === area.id),
    }))
    .filter((group) =>
      group.projects.some((project) => visibleIds.has(project.id)),
    );
  const ungrouped = projects.filter(
    (project) => !project.areaId && visibleIds.has(project.id),
  );
  return (
    <div>
      {grouped.map(({ area, projects: areaProjects }) => (
        <section
          key={area.id}
          aria-labelledby={`${areaHeadingPrefix}-${area.id}`}
        >
          {(() => {
            const key = `${area.id}:${term}`;
            const expanded = openAreas[key] ?? true;
            const childrenId = `${areaHeadingPrefix}-projects-${area.id}`;
            const Chevron = expanded ? ChevronDown : ChevronRight;
            return (
              <>
                <h2
                  className="workspace-tree-area"
                  id={`${areaHeadingPrefix}-${area.id}`}
                >
                  <button
                    className="task-tree-icon-button workspace-area-toggle"
                    type="button"
                    aria-expanded={expanded}
                    aria-controls={childrenId}
                    aria-label={`${expanded ? "Collapse" : "Expand"} ${area.name}`}
                    onClick={() =>
                      setOpenAreas((current) => ({
                        ...current,
                        [key]: !expanded,
                      }))
                    }
                  >
                    <Chevron size={18} aria-hidden="true" />
                  </button>
                  <Link href={`/quests/areas/${area.id}`}>{area.name}</Link>
                </h2>
                <div id={childrenId} hidden={!expanded}>
                  <ul className="task-tree-list">{rows(areaProjects)}</ul>
                </div>
              </>
            );
          })()}
        </section>
      ))}
      {ungrouped.length > 0 && (
        <ul className="task-tree-list">{rows(ungrouped)}</ul>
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
  hierarchy,
  filter,
  selectedProjectLink,
}: {
  quests: Quest[];
  projects?: Project[];
  milestones?: Milestone[];
  hierarchy?: { tasks: Quest[]; groups: QuestGroup[]; archivedTasks: Quest[] };
  filter?: ReactNode;
  selectedProjectLink?: ReactNode;
}) {
  const [view, setView] = useState<WorkspaceView>(hierarchy ? "list" : "board");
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
      {filter}
      <WorkspaceViewToggle
        label="Task view"
        view={view}
        onChange={setView}
        iconOnly={Boolean(hierarchy)}
      />
    </>
  );

  const content =
    hierarchy && view === "list" ? null : !quests.length ? (
      <div className="workspace-empty">
        <h2>No tasks yet</h2>
        <p>Create a task when you’re ready.</p>
      </div>
    ) : view === "list" ? (
      <ul className="workspace-list">
        {quests.map((quest) => (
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
          items: quests.filter((quest) => quest.status === id),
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

  if (hierarchy)
    return (
      <TaskTree
        {...hierarchy}
        projects={projects}
        controls={controls}
        contextLink={selectedProjectLink}
        showList={view === "list"}
      >
        {content}
      </TaskTree>
    );

  return (
    <>
      <div className="workspace-toolbar">{controls}</div>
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
}: {
  project?: Project;
  areas?: ProjectArea[];
  projects?: Project[];
}) {
  return (
    <>
      <label>
        Name
        <input
          name="name"
          defaultValue={project?.name}
          required
          maxLength={200}
        />
      </label>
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
  opener,
  onClose,
}: {
  quest?: Quest;
  defaultProjectId?: string;
  projects: Project[];
  opener: HTMLElement | null;
  onClose: () => void;
}) {
  const router = useRouter();
  const [initial] = useState(quest);
  return (
    <WorkspaceForm
      title={quest ? "Edit task" : "New task"}
      opener={opener}
      onClose={onClose}
      submitLabel={quest ? "Save task" : "Create task"}
      onSubmit={async (values, requestId) => {
        const estimate = field(values, "estimateMinutes");
        const fields = {
          title: field(values, "title"),
          projectId: field(values, "projectId") || null,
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
          router.push(`/tasks/${created.id}`);
        }
      }}
    >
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
          defaultValue={initial?.projectId ?? defaultProjectId ?? ""}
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
      <Link href="/quests?view=projects">All projects</Link>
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
      >
        <h2 id="project-goal-heading">Goal</h2>
        <p className="workspace-subtitle">
          {project.description.trim()
            ? project.description
            : "No goal recorded."}
        </p>
      </section>
      <ProjectResume view={view} />
      {(view.children.length > 0 ||
        view.subtreeQuests.length > 0 ||
        view.subtreeGroups.length > 0) && (
        <section
          className="workspace-panel"
          aria-labelledby="project-hierarchy-heading"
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
      <OfflineSnapshotControls kind="project" id={project.id} />
      <MilestonePanel
        project={project}
        milestones={milestones}
        milestoneProgress={view.milestoneProgress}
        completionTrails={view.completionTrails}
      />
      {children}
      <section
        className="workspace-panel"
        aria-labelledby="project-quests-heading"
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
        <QuestViews quests={quests} milestones={milestones} />
      </section>
      <section
        className="workspace-panel"
        aria-labelledby="project-quest-groups-heading"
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
  milestoneProgress,
  completionTrails,
}: {
  project: Project;
  milestones: Milestone[];
  milestoneProgress: ProjectOverview["milestoneProgress"];
  completionTrails?: ProjectOverview["completionTrails"];
}) {
  const router = useRouter();
  const mutation = useWorkspaceWrite();
  const [edit, setEdit] = useState<{
    milestone?: Milestone;
    opener: HTMLElement;
  } | null>(null);
  const close = useCallback(() => setEdit(null), []);
  const endpoint = `/api/projects/${project.id}/milestones`;
  const archived = project.state === "archived";
  const current = milestones.find(
    (milestone) => milestone.id === edit?.milestone?.id,
  );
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
            onClick={(event) => setEdit({ opener: event.currentTarget })}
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
            data-completed={milestone.completedAt ? "true" : undefined}
            key={milestone.id}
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
                onClick={(event) =>
                  setEdit({ milestone, opener: event.currentTarget })
                }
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
      {edit && (
        <WorkspaceForm
          title={current ? "Edit milestone" : "Add milestone"}
          opener={edit.opener}
          onClose={close}
          submitLabel={current ? "Save milestone" : "Add milestone"}
          onSubmit={async (values, requestId) => {
            const title = field(values, "title");
            if (current) {
              await workspaceWrite(`${endpoint}/${current.id}`, "PATCH", {
                title,
                version: current.version,
              });
            } else {
              await workspaceWrite(endpoint, "POST", { title, requestId });
            }
            router.refresh();
          }}
        >
          <label>
            Milestone title
            <input
              name="title"
              defaultValue={current?.title}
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
  children,
}: {
  view: QuestView;
  group: { id: string; title: string } | null;
  prerequisiteChoices: Array<
    Pick<Quest, "id" | "title"> & { projectName: string | null }
  >;
  children?: ReactNode;
}) {
  const { quest, projects, projectMilestones } = view;
  const project = projects.find(({ id }) => id === quest.projectId);
  const archivedTask = Boolean(quest.archivedAt);
  const [edit, setEdit] = useState<HTMLElement | null>(null);
  const close = useCallback(() => setEdit(null), []);
  return (
    <div className="workspace-shell">
      <Link href="/quests">All tasks</Link>
      <header className="workspace-heading">
        <div>
          <p className="eyebrow">Task</p>
          <h1>{quest.title}</h1>
        </div>
        {project?.state !== "archived" && !archivedTask && (
          <button
            className="secondary-button"
            type="button"
            onClick={(event) => setEdit(event.currentTarget)}
          >
            Edit task
          </button>
        )}
      </header>
      <div className="workspace-project-meta">
        <span className="workspace-state">{workspaceLabel(quest.status)}</span>
        {archivedTask && <span>Archived task</span>}
        {quest.estimateMinutes !== null && (
          <span>{quest.estimateMinutes} minutes</span>
        )}
        {project ? (
          <Link href={`/quests/projects/${project.id}`}>{project.name}</Link>
        ) : (
          <span>No project</span>
        )}
        {group && <Link href={`/quests/${group.id}`}>{group.title}</Link>}
        {project?.state === "archived" && <span>Archived project</span>}
      </div>
      <OfflineSnapshotControls kind="quest" id={quest.id} />
      <section className="workspace-panel">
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
      {children}
      {edit && (
        <QuestForm
          quest={quest}
          projects={projects}
          opener={edit}
          onClose={close}
        />
      )}
    </div>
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
