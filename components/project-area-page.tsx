"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ProjectArea, QuestGroup } from "../lib/workspace";
import { WeeklyAddButton } from "./weekly-add-button";
import { field, WorkspaceForm, workspaceWrite } from "./workspace-form";

export function ProjectAreaPage({
  area,
  projects,
  subtreeQuests,
  subtreeGroups,
}: {
  area: ProjectArea;
  projects: Array<{ id: string; name: string; state: string }>;
  subtreeQuests: Array<{
    id: string;
    title: string;
    status: string;
    projectId: string | null;
  }>;
  subtreeGroups: QuestGroup[];
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [newProject, setNewProject] = useState<HTMLElement | null>(null);
  const [includeCompleted, setIncludeCompleted] = useState(false);
  const [name, setName] = useState(area.name);
  const [description, setDescription] = useState(area.description);
  const [saving, setSaving] = useState(false);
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
          <ul className="workspace-record-links">
            {projects.map((project) => (
              <li key={project.id}>
                <Link href={`/quests/projects/${project.id}`}>
                  {project.name}
                </Link>
                <span>
                  {project.state} ·{" "}
                  {
                    subtreeQuests.filter(
                      (task) => task.projectId === project.id,
                    ).length
                  }{" "}
                  task
                  {subtreeQuests.filter((task) => task.projectId === project.id)
                    .length === 1
                    ? ""
                    : "s"}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p>No projects in this area yet.</p>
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
        {(includeCompleted
          ? subtreeQuests
          : subtreeQuests.filter((task) => task.status !== "done")
        ).length ? (
          <ul className="workspace-record-links">
            {(includeCompleted
              ? subtreeQuests
              : subtreeQuests.filter((task) => task.status !== "done")
            ).map((task) => (
              <li key={task.id}>
                <Link href={`/tasks/${task.id}`}>{task.title}</Link>
                <span>
                  {task.status} <WeeklyAddButton kind="task" id={task.id} />
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p>No work in this area yet.</p>
        )}
      </section>
      {newProject && (
        <WorkspaceForm
          title="New project"
          opener={newProject}
          onClose={() => setNewProject(null)}
          repeatable
          submitLabel="Create project"
          onSubmit={async (values, requestId) => {
            const { project } = await workspaceWrite("/api/projects", "POST", {
              requestId,
              name: field(values, "name"),
              description: field(values, "description"),
              areaId: area.id,
              parentProjectId: null,
            });
            router.refresh();
            return {
              message: `Created “${project.name}”.`,
              href: `/quests/projects/${project.id}`,
              linkLabel: "Open project",
            };
          }}
        >
          <label>
            Name
            <input name="name" required maxLength={200} />
          </label>
          <label>
            Description (optional)
            <textarea name="description" rows={3} />
          </label>
        </WorkspaceForm>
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
