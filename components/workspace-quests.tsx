"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useRef,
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
  type ProjectOverview,
  type Quest,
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
import { WeeklyShortlistPanel } from "./weekly-shortlist-panel";
import { requestId } from "./camp";
import { WorkspaceTemplates } from "./workspace-templates";
import type { ProjectTemplate, QuestTemplate } from "../lib/db/templates";
import { PortfolioPanel } from "./portfolio-panel";
import type { PortfolioView } from "../lib/portfolio";

type OpenForm = { kind: "project" | "quest"; opener: HTMLElement | null };
type SourceItem = { id: string; title: string };
type SourceIssue = "archived" | "missing" | "unavailable";

const questSections = [
  { id: "board", label: "Board" },
  { id: "weekly", label: "Weekly" },
  { id: "projects", label: "Projects" },
  { id: "portfolio", label: "Portfolio" },
] as const;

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
  portfolio,
  projectTemplates,
  questTemplates,
  initialNewProject,
  initialSourceItem,
  initialSourceIssue,
}: {
  workspace: Workspace;
  portfolio: PortfolioView | null;
  projectTemplates: ProjectTemplate[];
  questTemplates: QuestTemplate[];
  initialNewProject: boolean;
  initialSourceItem?: SourceItem;
  initialSourceIssue?: SourceIssue | null;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const router = useRouter();
  const params = useSearchParams();
  const section =
    questSections.find(({ id }) => id === params.get("view")) ??
    questSections[0];
  // Keep visited views mounted so switching views preserves unsaved drafts.
  const [visited, setVisited] = useState(() => new Set([section.id]));
  if (!visited.has(section.id)) setVisited(new Set([...visited, section.id]));
  const query = params.toString();
  useEffect(() => {
    function followLegacyWeeklyLink() {
      if (window.location.hash !== "#weekly-shortlist") return;
      const next = new URLSearchParams(window.location.search);
      if (next.has("view")) return;
      next.set("view", "weekly");
      router.replace(`/quests?${next}`);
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
        ? { kind: "quest", opener: null, sourceItem: initialSourceItem }
        : null,
  );
  const close = useCallback(() => setForm(null), []);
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
    window.setTimeout(() => headingRef.current?.focus(), 0);
  }, []);
  const [selected, setSelected] = useState("");
  const active = workspace.projects.filter(
    (project) => project.state !== "archived",
  );
  const archived = workspace.projects.filter(
    (project) => project.state === "archived",
  );
  const archivedIds = new Set(archived.map((project) => project.id));
  const shown = workspace.quests.filter(
    (quest) =>
      (!quest.projectId || !archivedIds.has(quest.projectId)) &&
      (!selected ||
        (selected === "standalone"
          ? !quest.projectId
          : quest.projectId === selected)),
  );
  const selectedProject = active.find((project) => project.id === selected);
  return (
    <div className="workspace-shell">
      <header className="workspace-heading quests-heading">
        <div>
          <h1 ref={headingRef} tabIndex={-1}>
            {section.id === "board" ? "Quest board" : section.label}
          </h1>
        </div>
        <div className="workspace-actions">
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
            className="primary-button"
            type="button"
            onClick={(event) =>
              setForm({ kind: "quest", opener: event.currentTarget })
            }
          >
            New quest
          </button>
        </div>
      </header>
      <nav className="workspace-view-nav" aria-label="Quests views">
        {questSections.map(({ id, label }) => {
          const next = new URLSearchParams(query);
          next.set("view", id);
          return (
            <Link
              key={id}
              className="secondary-button"
              href={`/quests?${next}`}
              aria-current={section.id === id ? "page" : undefined}
              prefetch={false}
            >
              {label}
            </Link>
          );
        })}
      </nav>
      {initialSourceIssue && (
        <SourceIssueNotice
          issue={initialSourceIssue}
          sourceItem={initialSourceItem}
        />
      )}
      {visited.has("board") && (
        <div className="quest-view-content" hidden={section.id !== "board"}>
          <div className="workspace-toolbar">
            <label>
              Project filter
              <select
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
            </label>
            {selectedProject && (
              <Link
                className="secondary-button"
                href={`/quests/projects/${selectedProject.id}`}
              >
                Open project
              </Link>
            )}
          </div>
          <QuestViews quests={shown} projects={active} />
        </div>
      )}
      {visited.has("weekly") && (
        <div className="quest-view-content" hidden={section.id !== "weekly"}>
          <WeeklyShortlistPanel workspace={workspace} />
        </div>
      )}
      {visited.has("portfolio") && (
        <div className="quest-view-content" hidden={section.id !== "portfolio"}>
          <PortfolioPanel initialPortfolio={portfolio} />
        </div>
      )}
      {section.id === "projects" && (
        <section
          className="workspace-panel"
          aria-labelledby="projects-list-heading"
        >
          <h2 id="projects-list-heading">Active projects</h2>
          {active.length ? (
            <ProjectLinks projects={active} />
          ) : (
            <p>No active projects.</p>
          )}
        </section>
      )}
      {section.id === "projects" && archived.length > 0 && (
        <details className="workspace-panel">
          <summary>Archived projects</summary>
          <ProjectLinks projects={archived} />
        </details>
      )}
      <details className="workspace-panel quest-planning-tools">
        <summary>Planning tools</summary>
        <Link className="secondary-button" href="/quests/recurrence">
          Recurrence
        </Link>
        <WorkspaceTemplates
          projectTemplates={projectTemplates}
          questTemplates={questTemplates}
          projects={active}
        />
      </details>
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
            });
            router.push(`/quests/projects/${project.id}`);
          }}
        >
          <ProjectFields />
        </WorkspaceForm>
      )}
      {form?.kind === "quest" && (
        <QuestForm
          projects={active}
          defaultProjectId={selectedProject?.id}
          sourceItem={form.sourceItem}
          opener={form.opener}
          onClose={close}
          onDismiss={form.sourceItem ? closeSourceDraft : undefined}
        />
      )}
    </div>
  );
}

function ProjectLinks({ projects }: { projects: Project[] }) {
  return (
    <ul className="workspace-record-links">
      {projects.map((project) => (
        <li key={project.id}>
          <Link href={`/quests/projects/${project.id}`}>{project.name}</Link>
          <span>{workspaceLabel(project.state)}</span>
        </li>
      ))}
    </ul>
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
  const [view, setView] = useState<"board" | "list">("board");
  const parentTitleCounts = titleCounts(
    quests.map((quest) => ({ id: quest.id, title: quest.title })),
  );
  const milestoneTitleCounts = titleCounts(
    milestones.length
      ? milestones
      : quests.flatMap((quest) =>
          quest.milestoneId && quest.milestoneTitle
            ? [{ id: quest.milestoneId, title: quest.milestoneTitle }]
            : [],
        ),
  );
  return (
    <>
      <div className="workspace-toolbar">
        <div className="view-toggle" role="group" aria-label="Quest view">
          <button
            type="button"
            className={view === "board" ? "active" : ""}
            aria-pressed={view === "board"}
            onClick={() => setView("board")}
          >
            Board
          </button>
          <button
            type="button"
            className={view === "list" ? "active" : ""}
            aria-pressed={view === "list"}
            onClick={() => setView("list")}
          >
            List
          </button>
        </div>
      </div>
      {!quests.length ? (
        <div className="workspace-empty">
          <h2>No quests yet</h2>
          <p>Create a quest when you’re ready.</p>
        </div>
      ) : view === "list" ? (
        <ul className="workspace-list">
          {quests.map((quest) => (
            <li key={quest.id}>
              <QuestCard
                quest={quest}
                projects={projects}
                parentTitleCounts={parentTitleCounts}
                milestoneTitleCounts={milestoneTitleCounts}
                showStatus
              />
            </li>
          ))}
        </ul>
      ) : (
        <div className="workspace-board">
          {QUEST_STATUSES.map((status) => {
            const lane = quests.filter((quest) => quest.status === status);
            return (
              <section className="workspace-lane" key={status}>
                <div className="workspace-lane-title">
                  <h2>{workspaceLabel(status)}</h2>
                  <span>{lane.length}</span>
                </div>
                <ul>
                  {lane.map((quest) => (
                    <li key={quest.id}>
                      <QuestCard
                        quest={quest}
                        projects={projects}
                        parentTitleCounts={parentTitleCounts}
                        milestoneTitleCounts={milestoneTitleCounts}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}

function QuestCard({
  quest,
  projects,
  parentTitleCounts,
  milestoneTitleCounts,
  showStatus,
}: {
  quest: Quest;
  projects: Project[];
  parentTitleCounts?: Map<string, number>;
  milestoneTitleCounts?: Map<string, number>;
  showStatus?: boolean;
}) {
  const project = projects.find(({ id }) => id === quest.projectId);
  return (
    <Link className="workspace-quest-card" href={`/quests/${quest.id}`}>
      <strong>{quest.title}</strong>
      {project && <span>{project.name}</span>}
      {quest.parentQuestTitle && quest.parentQuestId && (
        <span>
          Parent:{" "}
          {disambiguatedTargetTitle(
            quest.parentQuestTitle,
            quest.parentQuestId,
            parentTitleCounts ?? new Map(),
          )}
        </span>
      )}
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
          {quest.prerequisites.map((item) => item.prerequisiteTitle).join(", ")}
        </span>
      )}
    </Link>
  );
}

function ProjectFields({ project }: { project?: Project }) {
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
      {project && (
        <label>
          Project state
          <select name="state" defaultValue={project.state}>
            {PROJECT_STATES.filter((state) => state !== "archived").map(
              (state) => (
                <option key={state} value={state}>
                  {workspaceLabel(state)}
                </option>
              ),
            )}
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
  sourceItem,
  projects,
  opener,
  onClose,
  onDismiss,
}: {
  quest?: Quest;
  defaultProjectId?: string;
  sourceItem?: SourceItem;
  projects: Project[];
  opener: HTMLElement | null;
  onClose: () => void;
  onDismiss?: () => void;
}) {
  const router = useRouter();
  const [initial] = useState(quest);
  return (
    <WorkspaceForm
      title={quest ? "Edit quest" : "New quest"}
      opener={opener}
      onClose={onClose}
      onDismiss={onDismiss}
      submitLabel={quest ? "Save quest" : "Create quest"}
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
          await workspaceWrite(`/api/quests/${quest.id}`, "PATCH", {
            ...changedFields(initial, {
              ...fields,
              status: field(values, "status"),
            }),
            version: quest.version,
          });
          router.refresh();
        } else {
          const { quest: created } = sourceItem
            ? await workspaceWrite(
                `/api/library/${encodeURIComponent(sourceItem.id)}/quest`,
                "POST",
                { title: fields.title, projectId: fields.projectId },
              )
            : await workspaceWrite("/api/quests", "POST", {
                ...fields,
                requestId,
              });
          router.push(`/quests/${created.id}`);
        }
      }}
    >
      <label>
        Title
        <input
          name="title"
          defaultValue={initial?.title ?? sourceItem?.title}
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
      {sourceItem && (
        <p className="workspace-form-note">
          Source attached:{" "}
          <Link href={`/library/${encodeURIComponent(sourceItem.id)}`}>
            {sourceItem.title}
          </Link>
        </p>
      )}
      {!sourceItem && (
        <>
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
        </>
      )}
    </WorkspaceForm>
  );
}

export function ProjectPage({
  view,
  children,
}: {
  view: ProjectOverview;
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
  const closeProject = useCallback(() => setEdit(null), []);
  const closeQuest = useCallback(() => setQuest(null), []);
  const mutation = useWorkspaceWrite();
  return (
    <div className="workspace-shell">
      <Link href="/quests">All quests</Link>
      <header className="workspace-heading">
        <div>
          <p className="eyebrow">Project</p>
          <h1>{project.name}</h1>
          <p className="workspace-project-meta">
            <span className="workspace-state">
              {workspaceLabel(project.state)}
            </span>
          </p>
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
          <h2 id="project-quests-heading">Quests</h2>
          {!archived && (
            <button
              type="button"
              className="primary-button"
              onClick={(event) => setQuest(event.currentTarget)}
            >
              New quest
            </button>
          )}
        </div>
        <ProjectGroupingSummary quests={quests} milestones={milestones} />
        <QuestViews quests={quests} milestones={milestones} />
      </section>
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
          <ProjectFields project={edit.project} />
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

function ProjectGroupingSummary({
  quests,
  milestones,
}: {
  quests: Quest[];
  milestones: Milestone[];
}) {
  if (!quests.some((quest) => quest.milestoneId || quest.parentQuestId))
    return null;
  const questTitleCounts = titleCounts(
    quests.map((quest) => ({ id: quest.id, title: quest.title })),
  );
  const milestoneTitleCounts = titleCounts(milestones);
  const groups = new Map<string, { label: string; count: number }>();
  for (const quest of quests) {
    const key = `${quest.milestoneId ?? ""}:${quest.parentQuestId ?? ""}`;
    const existing = groups.get(key);
    if (existing) {
      existing.count += 1;
      continue;
    }
    const labels = [
      quest.milestoneTitle && quest.milestoneId
        ? `Milestone: ${disambiguatedTargetTitle(
            quest.milestoneTitle,
            quest.milestoneId,
            milestoneTitleCounts,
          )}`
        : null,
      quest.parentQuestTitle && quest.parentQuestId
        ? `Parent: ${disambiguatedTargetTitle(
            quest.parentQuestTitle,
            quest.parentQuestId,
            questTitleCounts,
          )}`
        : null,
    ].filter((label): label is string => Boolean(label));
    const label = labels.join(" · ") || "Ungrouped";
    groups.set(key, { label, count: 1 });
  }
  return (
    <section
      className="workspace-grouping-summary"
      aria-labelledby="project-grouping-heading"
    >
      <h3 id="project-grouping-heading">Grouping</h3>
      <ul>
        {[...groups.entries()].map(([key, { label, count }]) => (
          <li key={key}>
            <strong>{label}</strong>
            <span>
              {count} {count === 1 ? "quest" : "quests"}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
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
                  href={`/quests/${quest.id}`}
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
  children,
}: {
  view: QuestView;
  children?: ReactNode;
}) {
  const { quest, projects, projectQuests, projectMilestones } = view;
  const project = projects.find(({ id }) => id === quest.projectId);
  const [edit, setEdit] = useState<HTMLElement | null>(null);
  const close = useCallback(() => setEdit(null), []);
  return (
    <div className="workspace-shell">
      <Link href="/quests">All quests</Link>
      <header className="workspace-heading">
        <div>
          <p className="eyebrow">Quest</p>
          <h1>{quest.title}</h1>
        </div>
        {project?.state !== "archived" && (
          <button
            className="secondary-button"
            type="button"
            onClick={(event) => setEdit(event.currentTarget)}
          >
            Edit quest
          </button>
        )}
      </header>
      <div className="workspace-project-meta">
        <span className="workspace-state">{workspaceLabel(quest.status)}</span>
        {quest.estimateMinutes !== null && (
          <span>{quest.estimateMinutes} minutes</span>
        )}
        {project ? (
          <Link href={`/quests/projects/${project.id}`}>{project.name}</Link>
        ) : (
          <span>No project</span>
        )}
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
              .map((item) => item.prerequisiteTitle)
              .join(", ")}
          </p>
        )}
      </section>
      <QuestGroupingPanel
        key={`${quest.version}:${quest.parentQuestId ?? ""}:${quest.milestoneId ?? ""}`}
        quest={quest}
        candidates={projectQuests}
        milestones={projectMilestones}
        editable={project?.state !== "archived"}
      />
      <QuestPrerequisitePanel
        quest={quest}
        candidates={projectQuests}
        editable={project?.state !== "archived"}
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

function QuestGroupingPanel({
  quest,
  candidates,
  milestones,
  editable,
}: {
  quest: Quest;
  candidates: Quest[];
  milestones: Milestone[];
  editable: boolean;
}) {
  const router = useRouter();
  const mutation = useWorkspaceWrite();
  const [parentQuestId, setParentQuestId] = useState(quest.parentQuestId ?? "");
  const [milestoneId, setMilestoneId] = useState(quest.milestoneId ?? "");
  const parentTitleCounts = titleCounts(
    candidates.map((candidate) => ({
      id: candidate.id,
      title: candidate.title,
    })),
  );
  const milestoneTitleCounts = titleCounts(milestones);
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void mutation.save(async () => {
      await workspaceWrite(`/api/quests/${quest.id}`, "PATCH", {
        version: quest.version,
        parentQuestId: parentQuestId || null,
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
      <h2 id="quest-grouping-heading">Quest grouping</h2>
      <p className="workspace-subtitle">
        Keep related work together without changing its status or run.
      </p>
      {editable ? (
        <form className="workspace-grouping-form" onSubmit={save}>
          <label>
            Parent quest
            <select
              value={parentQuestId}
              disabled={mutation.pending}
              onChange={(event) => setParentQuestId(event.currentTarget.value)}
            >
              <option value="">No parent quest</option>
              {candidates
                .filter((candidate) => candidate.id !== quest.id)
                .map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {disambiguatedTargetTitle(
                      candidate.title,
                      candidate.id,
                      parentTitleCounts,
                    )}
                  </option>
                ))}
            </select>
          </label>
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
            {mutation.pending ? "Saving…" : "Save grouping"}
          </button>
        </form>
      ) : (
        <p>Restore the project before changing grouping.</p>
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
  candidates: Quest[];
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
            Complete these quests before starting new work on this quest.
          </p>
        </div>
      </div>
      {quest.prerequisites.length ? (
        <ul className="workspace-prerequisite-list">
          {quest.prerequisites.map((item) => (
            <li key={item.id}>
              <span>
                <Link href={`/quests/${item.prerequisiteQuestId}`}>
                  {item.prerequisiteTitle}
                </Link>{" "}
                <span className="workspace-state">
                  {workspaceLabel(item.prerequisiteStatus)}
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
                        `/api/quests/${quest.id}/prerequisites`,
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
              workspaceWrite(`/api/quests/${quest.id}/prerequisites`, "POST", {
                requestId: requestId(),
                prerequisiteQuestId: selected,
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
              <option value="">Choose a quest</option>
              {available.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.title}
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
