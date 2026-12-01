"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import type { ProjectArea, Quest, QuestGroup } from "../lib/workspace";
import { WeeklyAddButton } from "./weekly-add-button";
import { WorkspaceCreateForm } from "./workspace-create-form";

export function ProjectAreaPage({
  area,
  projects,
  availableProjects,
  subtreeQuests,
  subtreeGroups,
}: {
  area: ProjectArea;
  projects: Array<{
    id: string;
    name: string;
    state: string;
    parentProjectId?: string | null;
    directAreaId?: string | null;
  }>;
  availableProjects: Array<{
    id: string;
    name: string;
    state: string;
    version: number;
    areaId?: string | null;
  }>;
  subtreeQuests: Array<
    Pick<
      Quest,
      | "id"
      | "title"
      | "status"
      | "projectId"
      | "questGroupId"
      | "blockedReason"
      | "prerequisiteBlocked"
      | "updatedAt"
      | "prerequisites"
    >
  >;
  subtreeGroups: QuestGroup[];
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [newProject, setNewProject] = useState<HTMLElement | null>(null);
  const [includeCompleted, setIncludeCompleted] = useState(false);
  const [directOnly, setDirectOnly] = useState(false);
  const [projectQuery, setProjectQuery] = useState("");
  const [name, setName] = useState(area.name);
  const [description, setDescription] = useState(area.description);
  const [saving, setSaving] = useState(false);
  const [movingProjectId, setMovingProjectId] = useState("");
  const [moving, setMoving] = useState(false);
  const closeProject = useCallback(() => setNewProject(null), []);
  const movableProjects = availableProjects.filter(
    (project) =>
      project.state !== "archived" &&
      project.areaId !== area.id &&
      !projects.some((current) => current.id === project.id),
  );
  const normalizedProjectQuery = projectQuery.trim().toLocaleLowerCase();
  const visibleProjects = projects.filter((project) => {
    if (directOnly) {
      // `directAreaId` is included by the workspace projection when available;
      // fall back to the first-level project list for older payloads.
      const candidate = project;
      if (
        candidate.directAreaId
          ? candidate.directAreaId !== area.id
          : Boolean(project.parentProjectId)
      )
        return false;
    }
    return (
      !normalizedProjectQuery ||
      project.name.toLocaleLowerCase().includes(normalizedProjectQuery)
    );
  });
  const visibleProjectIds = new Set(
    visibleProjects.map((project) => project.id),
  );
  const visibleTasks = (
    includeCompleted
      ? subtreeQuests
      : subtreeQuests.filter((task) => task.status !== "done")
  ).filter(
    (task) => !directOnly || visibleProjectIds.has(task.projectId ?? ""),
  );
  const tasksByProject = visibleTasks.reduce((map, task) => {
    const key = task.projectId ?? "none";
    const list = map.get(key) ?? [];
    list.push(task);
    map.set(key, list);
    return map;
  }, new Map<string, typeof visibleTasks>());
  const oldestBlocked = [...subtreeQuests]
    .filter(
      (task) =>
        task.status !== "done" &&
        (task.blockedReason || task.prerequisiteBlocked),
    )
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))[0];
  const countsByProject = subtreeQuests
    .filter(
      (task) => !directOnly || visibleProjectIds.has(task.projectId ?? ""),
    )
    .reduce(
      (map, task) => {
        const key = task.projectId ?? "none";
        const current = map.get(key) ?? {
          open: 0,
          completed: 0,
          groupedOpen: 0,
          groupedCompleted: 0,
        };
        const bucket = task.questGroupId ? "grouped" : "direct";
        if (task.status === "done") {
          if (bucket === "grouped") current.groupedCompleted += 1;
          else current.completed += 1;
        } else if (bucket === "grouped") current.groupedOpen += 1;
        else current.open += 1;
        map.set(key, current);
        return map;
      },
      new Map<
        string,
        {
          open: number;
          completed: number;
          groupedOpen: number;
          groupedCompleted: number;
        }
      >(),
    );
  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    const response = await fetch(`/api/areas/${area.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version: area.version, name, description }),
    });
    setSaving(false);
    if (response.ok) {
      setEditing(false);
      router.refresh();
    }
  }
  async function moveProject(event: React.FormEvent) {
    event.preventDefault();
    const project = movableProjects.find((item) => item.id === movingProjectId);
    if (!project) return;
    setMoving(true);
    const response = await fetch(`/api/projects/${project.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version: project.version, areaId: area.id }),
    });
    setMoving(false);
    if (response.ok) {
      setMovingProjectId("");
      router.refresh();
    }
  }
  return (
    <div className="workspace-shell">
      <Link href="/tasks">All tasks</Link>
      <header className="workspace-heading">
        <div>
          <p className="eyebrow">Area</p>
          <h1>{area.name}</h1>
        </div>
        <button
          className="secondary-button"
          type="button"
          onClick={() => setEditing((value) => !value)}
        >
          Edit area
        </button>
      </header>
      {editing && (
        <form className="workspace-panel workspace-form" onSubmit={save}>
          <label>
            Name
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
              maxLength={200}
            />
          </label>
          <label>
            Description
            <textarea
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              rows={3}
            />
          </label>
          <button className="primary-button" disabled={saving}>
            {saving ? "Saving…" : "Save area"}
          </button>
        </form>
      )}
      <section className="workspace-panel">
        <div className="workspace-heading">
          <h2>Projects</h2>
          {!area.archivedAt && (
            <button
              className="primary-button"
              type="button"
              onClick={(event) => setNewProject(event.currentTarget)}
            >
              New project
            </button>
          )}
        </div>
        {projects.length ? (
          <>
            <label>
              <span className="sr-only">Filter projects in this area</span>
              <input
                type="search"
                value={projectQuery}
                placeholder="Filter projects…"
                onChange={(event) => setProjectQuery(event.currentTarget.value)}
              />
            </label>
            <label className="workspace-inline-toggle">
              <input
                type="checkbox"
                checked={directOnly}
                onChange={(event) => setDirectOnly(event.currentTarget.checked)}
              />
              Direct children only
            </label>
          </>
        ) : null}
        {visibleProjects.length ? (
          <ul className="workspace-record-links">
            {visibleProjects.map((project) => {
              const counts = countsByProject.get(project.id) ?? {
                open: 0,
                completed: 0,
                groupedOpen: 0,
                groupedCompleted: 0,
              };
              return (
                <li key={project.id}>
                  <Link href={`/quests/projects/${project.id}`}>
                    {project.name}
                  </Link>
                  <span>
                    {project.state} · {counts.open} direct open ·{" "}
                    {counts.completed} direct completed · {counts.groupedOpen}{" "}
                    in quests open · {counts.groupedCompleted} in quests
                    completed
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p>
            {projects.length
              ? "No projects match this filter."
              : "No projects in this area yet."}
          </p>
        )}
        {movableProjects.length > 0 && (
          <form className="workspace-inline-form" onSubmit={moveProject}>
            <label>
              Move existing project here
              <select
                value={movingProjectId}
                onChange={(event) =>
                  setMovingProjectId(event.currentTarget.value)
                }
              >
                <option value="">Choose a project…</option>
                {movableProjects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="secondary-button"
              disabled={!movingProjectId || moving}
            >
              {moving ? "Moving…" : "Move here"}
            </button>
          </form>
        )}
      </section>
      <section className="workspace-panel">
        <div className="workspace-heading">
          <h2>Subtree work</h2>
          <button
            type="button"
            className="secondary-button"
            aria-pressed={includeCompleted}
            onClick={() => setIncludeCompleted((value) => !value)}
          >
            {includeCompleted ? "Hide completed" : "Include completed"}
          </button>
        </div>
        {visibleTasks.length ? (
          [...tasksByProject.entries()].map(([projectId, tasks]) => (
            <div key={projectId} className="workspace-area-project-group">
              <h3>
                {projects.find((project) => project.id === projectId)?.name ??
                  "No project"}
              </h3>
              <ul className="workspace-record-links">
                {tasks.map((task) => (
                  <li key={task.id}>
                    <Link href={`/tasks/${task.id}`}>{task.title}</Link>
                    <span>
                      {task.status} <WeeklyAddButton kind="task" id={task.id} />
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))
        ) : (
          <p>
            {includeCompleted
              ? "No work in this area yet."
              : "No open tasks in this area."}
          </p>
        )}
        {oldestBlocked && (
          <p className="workspace-blocker">
            Oldest blocked task:{" "}
            <Link href={`/tasks/${oldestBlocked.id}`}>
              {oldestBlocked.title}
            </Link>
            {oldestBlocked.prerequisites.find(
              (item) => item.prerequisiteStatus !== "done",
            ) && (
              <>
                {" "}
                · waiting on{" "}
                <Link
                  href={`/tasks/${oldestBlocked.prerequisites.find((item) => item.prerequisiteStatus !== "done")!.prerequisiteQuestId}`}
                >
                  {
                    oldestBlocked.prerequisites.find(
                      (item) => item.prerequisiteStatus !== "done",
                    )!.prerequisiteTitle
                  }
                </Link>
              </>
            )}
          </p>
        )}
      </section>
      {newProject && (
        <WorkspaceCreateForm
          choices={{ areas: [area], projects: [], groups: [] }}
          scope={{
            kind: "project",
            parent: { kind: "area", id: area.id, title: area.name },
          }}
          opener={newProject}
          onClose={closeProject}
          onCreated={() => router.refresh()}
        />
      )}
      <section className="workspace-panel">
        <h2>Quest groups</h2>
        {subtreeGroups.length ? (
          <ul className="workspace-record-links">
            {subtreeGroups.map((group) => (
              <li key={group.id}>
                <Link href={`/quests/${group.id}`}>{group.title}</Link>
                <span>
                  {group.progress.completed} of {group.progress.total} complete{" "}
                  <WeeklyAddButton kind="quest" id={group.id} />
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p>No quest groups in this area yet.</p>
        )}
      </section>
    </div>
  );
}
