"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import {
  workspaceLabel,
  type Project,
  type QuestGroup,
  type TaskStatus,
} from "../lib/workspace";
import { WeeklyAddButton } from "./weekly-add-button";
import {
  projectHref,
  taskHref,
  workspaceLabels,
} from "../lib/workspace-destinations";
import {
  field,
  useWorkspaceWrite,
  WorkspaceForm,
  workspaceWrite,
} from "./workspace-form";
import { WorkspaceCreateForm } from "./workspace-create-form";

export function QuestGroupList({ groups }: { groups: QuestGroup[] }) {
  return groups.length ? (
    <ul className="workspace-record-links">
      {groups.map(({ id, projectName, progress, title }) => (
        <li key={id}>
          <Link href={`/quests/${id}`}>{title}</Link>
          <span>
            {progress.completed}/{progress.total} tasks done
            {projectName ? ` · ${projectName}` : ""}
          </span>
        </li>
      ))}
    </ul>
  ) : (
    <p>No quests yet.</p>
  );
}

export function QuestGroupForm({
  group,
  projects,
  defaultProjectId,
  opener,
  onClose,
}: {
  group?: QuestGroup;
  projects: Project[];
  defaultProjectId?: string;
  opener: HTMLElement;
  onClose: () => void;
}) {
  const router = useRouter();
  const [initial] = useState(group);
  return (
    <WorkspaceForm
      title={group ? "Edit quest" : "New quest"}
      opener={opener}
      onClose={onClose}
      submitLabel={group ? "Save quest" : "Create quest"}
      repeatable={!group}
      pendingIntentKey={!group ? "workspace-quest" : undefined}
      onSingleCreated={({ href }) => href && router.push(href)}
      onSubmit={async (values, requestId) => {
        const fields = {
          title: field(values, "title"),
          projectId: field(values, "projectId") || null,
          notes: field(values, "notes"),
        };
        if (group) {
          await workspaceWrite(`/api/quest-groups/${group.id}`, "PATCH", {
            ...(fields.title !== initial?.title && { title: fields.title }),
            ...(fields.projectId !== initial?.projectId && {
              projectId: fields.projectId,
            }),
            ...(fields.notes !== initial?.notes && { notes: fields.notes }),
            version: group.version,
          });
          router.refresh();
        } else {
          const { quest } = await workspaceWrite("/api/quest-groups", "POST", {
            ...fields,
            requestId,
          });
          router.refresh();
          return {
            message: `Created “${quest.title}”.`,
            href: `/quests/${quest.id}`,
            linkLabel: "Open quest",
          };
        }
      }}
    >
      <label>
        Title
        <input
          name="title"
          required
          maxLength={200}
          defaultValue={initial?.title}
        />
      </label>
      <label>
        Project
        <select
          name="projectId"
          defaultValue={
            initial ? (initial.projectId ?? "") : (defaultProjectId ?? "")
          }
        >
          <option value="">No project</option>
          {projects
            .filter(({ state }) => state !== "archived")
            .map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
        </select>
      </label>
      <label>
        Notes
        <textarea name="notes" defaultValue={initial?.notes} rows={4} />
      </label>
    </WorkspaceForm>
  );
}

type TaskChoice = {
  id: string;
  title: string;
  projectName: string | null;
  groupId?: string | null;
  groupTitle?: string | null;
  blockedReason?: string | null;
};
type QuestTask = TaskChoice & {
  status: TaskStatus;
  version: number;
  archived: boolean;
};

export function QuestGroupPage({
  group,
  projects,
  choices,
}: {
  group: QuestGroup & { tasks: QuestTask[] };
  projects: Project[];
  choices: TaskChoice[] | null;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<HTMLElement | null>(null);
  const [newTask, setNewTask] = useState<HTMLElement | null>(null);
  const [selectedMany, setSelectedMany] = useState<Set<string>>(new Set());
  const [taskQuery, setTaskQuery] = useState("");
  const close = useCallback(() => setEditing(null), []);
  const closeTask = useCallback(() => setNewTask(null), []);
  const { save, error, pending } = useWorkspaceWrite();
  const changeTask = (taskId: string, action: "add" | "remove") =>
    void save(async () => {
      await workspaceWrite(`/api/quest-groups/${group.id}`, "PATCH", {
        version: group.version,
        membership: { taskId, action },
      });
      router.refresh();
    });
  const addSelected = () =>
    void save(async () => {
      let version = group.version;
      for (const taskId of selectedMany) {
        const result = await workspaceWrite(
          `/api/quest-groups/${group.id}`,
          "PATCH",
          { version, membership: { taskId, action: "add" } },
        );
        version = Number(
          result.quest?.version ?? result.version ?? version + 1,
        );
      }
      setSelectedMany(new Set());
      router.refresh();
    });
  const completeTask = (task: QuestTask) =>
    void save(async () => {
      await workspaceWrite("/api/tasks/" + task.id, "PATCH", {
        version: task.version,
        status: "done",
      });
      router.refresh();
    });
  const visibleChoices = (choices ?? []).filter((task) => {
    const query = taskQuery.trim().toLocaleLowerCase();
    return (
      !query ||
      task.title.toLocaleLowerCase().includes(query) ||
      (task.projectName ?? "").toLocaleLowerCase().includes(query)
    );
  });

  return (
    <div className="workspace-shell">
      <Link href="/tasks">{workspaceLabels.tasks}</Link>
      <header className="workspace-heading">
        <div>
          <p className="eyebrow">{workspaceLabels.questGroup}</p>
          <h1>{group.title}</h1>
        </div>
        {!group.archived && (
          <button
            className="secondary-button"
            type="button"
            onClick={(event) => setEditing(event.currentTarget)}
          >
            Edit quest
          </button>
        )}
      </header>
      <div className="workspace-project-meta">
        <span className="workspace-state">
          {group.progress.total > 0 &&
          group.progress.completed === group.progress.total
            ? "Done"
            : "Open"}
        </span>
        {group.projectId && (
          <Link href={projectHref(group.projectId)}>{group.projectName}</Link>
        )}
        {group.archived && <span>Archived project</span>}
      </div>
      <WeeklyAddButton kind="quest" id={group.id} />
      {group.notes && <p className="workspace-subtitle">{group.notes}</p>}
      <section
        className="workspace-panel"
        aria-labelledby="quest-members-heading"
      >
        <div className="workspace-heading">
          <h2 id="quest-members-heading">Tasks</h2>
          {!group.archived && (
            <button
              className="primary-button"
              type="button"
              onClick={(event) => setNewTask(event.currentTarget)}
            >
              New task
            </button>
          )}
        </div>
        <p>
          {group.progress.completed} of {group.progress.total} tasks done
        </p>
        {(() => {
          const blocked = group.tasks.filter(
            (task) => task.status !== "done" && task.blockedReason?.trim(),
          );
          const byReason = blocked.reduce((map, task) => {
            const reason = task.blockedReason!.trim();
            const list = map.get(reason) ?? [];
            list.push(task);
            map.set(reason, list);
            return map;
          }, new Map<string, QuestTask[]>());
          return byReason.size ? (
            <div className="workspace-notice" aria-label="Blocked task groups">
              <strong>Blocked tasks by shared prerequisite</strong>
              {[...byReason.entries()].map(([reason, tasks]) => (
                <p key={reason}>
                  {reason} · {tasks.map((task) => task.title).join(", ")}
                </p>
              ))}
            </div>
          ) : null;
        })()}
        {group.tasks.length ? (
          <ul className="workspace-prerequisite-list">
            {group.tasks.map((task) => (
              <li key={task.id}>
                <span>
                  <Link href={taskHref(task.id)}>{task.title}</Link>
                  {" · "}
                  {task.projectName ?? "No project"}
                  {" · "}
                  <span className="workspace-state">
                    {workspaceLabel(task.status)}
                  </span>
                </span>
                {!group.archived && (
                  <span className="workspace-actions">
                    {!task.archived && task.status !== "done" && (
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={pending}
                        aria-label={`Mark ${task.title} done`}
                        onClick={() => completeTask(task)}
                      >
                        Mark done
                      </button>
                    )}
                    <details>
                      <summary>
                        Actions{" "}
                        <span className="sr-only"> for {task.title}</span>
                      </summary>
                      <button
                        type="button"
                        className="secondary-button"
                        disabled={pending}
                        onClick={() => changeTask(task.id, "remove")}
                      >
                        Remove <span className="sr-only">{task.title}</span>
                      </button>
                    </details>
                  </span>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p role="status">No tasks in this quest yet.</p>
        )}
        {!group.archived && choices && choices.length > 0 && (
          <form
            className="workspace-prerequisite-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (selectedMany.size) addSelected();
            }}
          >
            <label>
              Search tasks
              <input
                type="search"
                value={taskQuery}
                onChange={(event) => setTaskQuery(event.currentTarget.value)}
                placeholder="Search by title or project"
              />
            </label>
            <fieldset>
              <legend>Tasks to add or move</legend>
              {visibleChoices.map((task) => (
                <label key={task.id} className="workspace-inline-toggle">
                  <input
                    type="checkbox"
                    checked={selectedMany.has(task.id)}
                    onChange={(event) => {
                      const checked = event.currentTarget.checked;
                      setSelectedMany((current) => {
                        const next = new Set(current);
                        if (checked) next.add(task.id);
                        else next.delete(task.id);
                        return next;
                      });
                    }}
                  />
                  <span>
                    {task.title} · {task.projectName ?? "No project"}
                    {task.groupTitle
                      ? ` · ${task.groupTitle} → ${group.title}`
                      : ""}
                  </span>
                </label>
              ))}
            </fieldset>
            <button
              type="submit"
              className="primary-button"
              disabled={!selectedMany.size || pending}
            >
              Add selected tasks
            </button>
            {!visibleChoices.length && <p role="status">No matching tasks.</p>}
          </form>
        )}
        {!group.archived && choices?.length === 0 && (
          <Link href="/tasks">Open Tasks</Link>
        )}
        {!group.archived && !choices && (
          <p role="status">Task choices are unavailable.</p>
        )}
        {error && (
          <p role="alert" className="workspace-notice">
            {error}
          </p>
        )}
      </section>
      {editing && (
        <QuestGroupForm
          group={group}
          projects={projects}
          opener={editing}
          onClose={close}
        />
      )}
      {newTask && (
        <WorkspaceCreateForm
          choices={{ areas: [], projects, groups: [group] }}
          taskParent={{ kind: "group", id: group.id, title: group.title }}
          opener={newTask}
          onClose={closeTask}
          onCreated={() => router.refresh()}
        />
      )}
    </div>
  );
}
