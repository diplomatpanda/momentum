"use client";

import { useState } from "react";
import type { Project, ProjectArea, QuestGroup } from "../lib/workspace";
import { field, WorkspaceForm, workspaceWrite } from "./workspace-form";

const types = {
  area: "Area",
  project: "Project",
  quest: "Quest",
  task: "Task",
} as const;
type Kind = keyof typeof types;

export type WorkspaceParent = {
  kind: "area" | "project" | "group";
  id: string;
  title: string;
};

export type WorkspaceCreateChoices = {
  areas: ProjectArea[];
  projects: Project[];
  groups: QuestGroup[];
};

export type WorkspaceCreation = {
  kind: Kind;
  title: string;
  parent?: WorkspaceParent;
  href: string;
};

const parentKey = ({ kind, id }: WorkspaceParent) => `${kind}:${id}`;

export function WorkspaceCreateForm({
  choices,
  opener,
  defaultProject,
  taskParent,
  onClose,
  onCreated,
}: {
  choices: WorkspaceCreateChoices;
  opener: HTMLElement;
  defaultProject?: Project;
  taskParent?: WorkspaceParent;
  onClose: () => void;
  onCreated: (creation: WorkspaceCreation) => void;
}) {
  const [kind, setKind] = useState<Kind>("task");
  const projects = choices.projects.filter(
    (project) =>
      project.state !== "archived" &&
      (kind !== "task" || project.state !== "done"),
  );
  const defaultParent =
    defaultProject && defaultProject.state !== "done"
      ? `project:${defaultProject.id}`
      : "";
  const [selection, setSelection] = useState(defaultParent);
  const areaParents = choices.areas
    .filter((area) => !area.archivedAt)
    .map(({ id, name }): WorkspaceParent => ({
      kind: "area",
      id,
      title: name,
    }));
  const projectParents = projects.map(({ id, name }): WorkspaceParent => ({
    kind: "project",
    id,
    title: name,
  }));
  const projectIds = new Set(projects.map(({ id }) => id));
  const questParents = choices.groups
    .filter(
      (group) =>
        !group.archived &&
        (!group.projectId || projectIds.has(group.projectId)),
    )
    .map((group): WorkspaceParent => ({
      kind: "group",
      id: group.id,
      title: group.projectName
        ? `${group.projectName} / ${group.title}`
        : group.title,
    }));
  const parentGroups = [
    { label: "Areas", entries: kind === "project" ? areaParents : [] },
    { label: "Projects", entries: projectParents },
    { label: "Quests", entries: kind === "task" ? questParents : [] },
  ];
  const parent =
    taskParent ??
    parentGroups
      .flatMap(({ entries }) => entries)
      .find((entry) => parentKey(entry) === selection);
  const type = types[kind];
  const isNamed = kind === "area" || kind === "project";

  return (
    <WorkspaceForm
      title={taskParent ? "New task" : "Create item"}
      opener={opener}
      onClose={onClose}
      submitLabel={`Create ${type.toLowerCase()}`}
      submitDisabled={Boolean(!taskParent && selection && !parent)}
      onSubmit={async (values, requestId) => {
        const title = field(values, "title").trim();
        const notes = field(values, "notes");
        const projectId = parent?.kind === "project" ? parent.id : null;
        let href: string;
        switch (kind) {
          case "area": {
            const { area } = await workspaceWrite("/api/areas", "POST", {
              requestId,
              name: title,
              description: notes,
            });
            href = `/quests/areas/${area.id}`;
            break;
          }
          case "project": {
            const { project } = await workspaceWrite("/api/projects", "POST", {
              requestId,
              name: title,
              description: notes,
              areaId: parent?.kind === "area" ? parent.id : null,
              parentProjectId: projectId,
            });
            href = `/quests/projects/${project.id}`;
            break;
          }
          case "quest": {
            const { quest } = await workspaceWrite(
              "/api/quest-groups",
              "POST",
              {
                requestId,
                title,
                notes,
                projectId,
              },
            );
            href = `/quests/${quest.id}`;
            break;
          }
          case "task": {
            const { task } = await workspaceWrite("/api/tasks", "POST", {
              requestId,
              title,
              notes,
              projectId,
              ...(parent?.kind === "group" && { questGroupId: parent.id }),
            });
            href = `/tasks/${task.id}`;
            break;
          }
        }
        onCreated({ kind, title, parent, href });
      }}
    >
      {taskParent ? (
        <p className="modal-lede">Add to {taskParent.title}</p>
      ) : (
        <label>
          Type
          <select
            name="type"
            value={kind}
            onChange={(event) => {
              const next = event.target.value as Kind;
              setKind(next);
              setSelection(
                next === "task" || next === "quest" ? defaultParent : "",
              );
            }}
          >
            {Object.entries(types).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        {isNamed ? "Name" : `${type} title`}
        <input
          name="title"
          required
          maxLength={kind === "task" ? undefined : 200}
        />
      </label>
      {!taskParent && kind !== "area" && (
        <label>
          Parent
          <select
            name="parent"
            value={selection}
            onChange={(event) => setSelection(event.target.value)}
          >
            <option value="">No parent</option>
            {selection && !parent && (
              <option value={selection} disabled>
                Parent unavailable
              </option>
            )}
            {parentGroups.map(
              ({ label, entries }) =>
                entries.length > 0 && (
                  <optgroup key={label} label={label}>
                    {entries.map((entry) => (
                      <option key={parentKey(entry)} value={parentKey(entry)}>
                        {entry.title}
                      </option>
                    ))}
                  </optgroup>
                ),
            )}
          </select>
        </label>
      )}
      <label>
        {isNamed ? "Description (optional)" : "Notes (optional)"}
        <textarea name="notes" rows={3} />
      </label>
    </WorkspaceForm>
  );
}
