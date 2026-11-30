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

function projectPath(project: Project, projects: Map<string, Project>) {
  const names = [project.name];
  const seen = new Set([project.id]);
  let parentId = project.parentProjectId;
  while (parentId && !seen.has(parentId)) {
    const parent = projects.get(parentId);
    if (!parent) break;
    names.unshift(parent.name);
    seen.add(parentId);
    parentId = parent.parentProjectId;
  }
  if (project.areaName) names.unshift(project.areaName);
  return names.join(" / ");
}

export function WorkspaceCreateForm({
  choices,
  opener,
  defaultProject,
  taskParent,
  scope,
  onClose,
  onCreated,
}: {
  choices: WorkspaceCreateChoices;
  opener: HTMLElement;
  defaultProject?: Project;
  taskParent?: WorkspaceParent;
  scope?: { kind: Exclude<Kind, "area">; parent: WorkspaceParent };
  onClose: () => void;
  onCreated: (creation: WorkspaceCreation) => void;
}) {
  const fixedParent = scope?.parent ?? taskParent;
  const [kind, setKind] = useState<Kind>(scope?.kind ?? "task");
  const [parentQuery, setParentQuery] = useState("");
  const allProjects = new Map(
    choices.projects.map((project) => [project.id, project]),
  );
  const projects = choices.projects.filter(
    (project) =>
      project.state !== "archived" &&
      (kind !== "task" || project.state !== "done"),
  );
  const defaultParent =
    defaultProject &&
    defaultProject.state !== "done" &&
    defaultProject.state !== "archived"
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
  const projectParents = projects.map((project): WorkspaceParent => ({
    kind: "project",
    id: project.id,
    title: projectPath(project, allProjects),
  }));
  const projectIds = new Set(projects.map(({ id }) => id));
  const questParents = choices.groups
    .filter(
      (group) =>
        !group.archived &&
        (!group.projectId || projectIds.has(group.projectId)),
    )
    .map((group): WorkspaceParent => {
      const project = group.projectId
        ? allProjects.get(group.projectId)
        : undefined;
      const path = project
        ? projectPath(project, allProjects)
        : group.projectName;
      return {
        kind: "group",
        id: group.id,
        title: path ? `${path} / ${group.title}` : group.title,
      };
    });
  const parentGroups = [
    { label: "Areas", entries: kind === "project" ? areaParents : [] },
    { label: "Projects", entries: projectParents },
    { label: "Quests", entries: kind === "task" ? questParents : [] },
  ];
  const selectedKey = fixedParent ? parentKey(fixedParent) : selection;
  const parent = parentGroups
    .flatMap(({ entries }) => entries)
    .find((entry) => parentKey(entry) === selectedKey);
  const parentUnavailable = Boolean(selectedKey && !parent);
  const normalizedQuery = parentQuery.trim().toLocaleLowerCase();
  const parentMatches = (entry: WorkspaceParent) =>
    entry.title.toLocaleLowerCase().includes(normalizedQuery);
  const hasMatches = parentGroups.some(({ entries }) =>
    entries.some(parentMatches),
  );
  const type = types[kind];
  const isNamed = kind === "area" || kind === "project";

  return (
    <WorkspaceForm
      title={fixedParent ? `New ${type.toLowerCase()}` : "Create item"}
      opener={opener}
      onClose={onClose}
      repeatable
      initialFocus={fixedParent ? 'input[name="title"]' : 'select[name="type"]'}
      submitLabel={`Create ${type.toLowerCase()}`}
      submitDisabled={parentUnavailable}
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
        setParentQuery("");
        onCreated({ kind, title, parent, href });
        return {
          message: `Created “${title}”.`,
          href,
          linkLabel: `Open ${type.toLowerCase()}`,
        };
      }}
    >
      {fixedParent ? (
        <p className="modal-lede">
          Add to {fixedParent.title}
          {parentUnavailable && " · Parent unavailable"}
        </p>
      ) : (
        <label>
          Type
          <select
            name="type"
            value={kind}
            onChange={(event) => {
              const next = event.target.value as Kind;
              setKind(next);
              setParentQuery("");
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
      {!fixedParent && kind !== "area" && (
        <>
          <label>
            Find a parent
            <input
              type="search"
              value={parentQuery}
              onChange={(event) => setParentQuery(event.target.value)}
            />
          </label>
          <label>
            {kind === "task"
              ? "Parent project or quest"
              : kind === "project"
                ? "Parent area or project"
                : "Parent project"}
            <select
              name="parent"
              value={selection}
              onChange={(event) => setSelection(event.target.value)}
            >
              <option value="">No parent</option>
              {parentUnavailable && (
                <option value={selection} disabled>
                  Parent unavailable
                </option>
              )}
              {parentGroups.map(({ label, entries }) => {
                const visible = entries.filter(
                  (entry) =>
                    parentKey(entry) === selection || parentMatches(entry),
                );
                return visible.length ? (
                  <optgroup key={label} label={label}>
                    {visible.map((entry) => (
                      <option key={parentKey(entry)} value={parentKey(entry)}>
                        {entry.title}
                      </option>
                    ))}
                  </optgroup>
                ) : null;
              })}
            </select>
          </label>
          {normalizedQuery && !hasMatches && (
            <p role="status" className="form-note">
              No matching parents.
            </p>
          )}
        </>
      )}
      <label>
        {isNamed ? "Description (optional)" : "Notes (optional)"}
        <textarea name="notes" rows={3} />
      </label>
    </WorkspaceForm>
  );
}
