"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ProjectArea, QuestGroup } from "../lib/workspace";
import { WeeklyAddButton } from "./weekly-add-button";

export function ProjectAreaPage({
  area,
  projects,
  subtreeQuests,
  subtreeGroups,
}: {
  area: ProjectArea;
  projects: Array<{ id: string; name: string; state: string }>;
  subtreeQuests: Array<{ id: string; title: string; status: string }>;
  subtreeGroups: QuestGroup[];
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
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
      <Link href="/quests?view=projects">All projects</Link>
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
        <h2>Projects</h2>
        {projects.length ? (
          <ul className="workspace-record-links">
            {projects.map((project) => (
              <li key={project.id}>
                <Link href={`/quests/projects/${project.id}`}>
                  {project.name}
                </Link>
                <span>{project.state}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p>No projects in this area yet.</p>
        )}
      </section>
      <section className="workspace-panel">
        <h2>Subtree work</h2>
        {subtreeQuests.length ? (
          <ul className="workspace-record-links">
            {subtreeQuests.map((task) => (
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
