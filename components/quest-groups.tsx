"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { Flag } from "lucide-react";
import {
  workspaceLabel,
  type Project,
  type Quest,
  type QuestGroup,
  type TaskStatus,
} from "../lib/workspace";
import { WeeklyAddButton } from "./weekly-add-button";
import {
  WorkspaceBoard,
  WorkspaceCard,
  WorkspaceViewToggle,
  type WorkspaceView,
} from "./workspace-layout";
import {
  field,
  useWorkspaceWrite,
  WorkspaceForm,
  workspaceWrite,
} from "./workspace-form";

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

export function QuestGroupsWorkspace({
  groups,
  tasks,
  view,
  onViewChange,
}: {
  groups: QuestGroup[];
  tasks: Quest[];
  view: WorkspaceView;
  onViewChange: (view: WorkspaceView) => void;
}) {
  const membersByQuest = new Map<string, Quest[]>();
  for (const task of tasks) {
    if (!task.questGroupId) continue;
    const list = membersByQuest.get(task.questGroupId) ?? [];
    list.push(task);
    membersByQuest.set(task.questGroupId, list);
  }
  const entries = groups.map((group) => {
    const members = membersByQuest.get(group.id) ?? [];
    const completed = members.filter((task) => task.status === "done").length;
    const started = members.some((task) => task.status !== "ready");
    const status =
      members.length && completed === members.length
        ? "done"
        : started
          ? "in_progress"
          : "ready";
    return {
      ...group,
      members,
      status,
      progressLabel: `${completed}/${members.length} tasks done`,
    };
  });
  return (
    <>
      <div className="workspace-task-controls">
        <WorkspaceViewToggle
          label="Quest view"
          view={view}
          onChange={onViewChange}
        />
      </div>
      {!entries.length ? (
        <p className="workspace-empty">No quests yet.</p>
      ) : view === "board" ? (
        <WorkspaceBoard
          lanes={["ready", "in_progress", "done"].map((id) => ({
            id,
            label: workspaceLabel(id),
            items: entries.filter((entry) => entry.status === id),
          }))}
          renderCard={(entry) => (
            <WorkspaceCard title={entry.title} href={`/quests/${entry.id}`}>
              {entry.projectName && <span>{entry.projectName}</span>}
              <span>{entry.progressLabel}</span>
            </WorkspaceCard>
          )}
        />
      ) : (
        <ul className="task-tree-list" aria-label="Quests">
          {entries.map((entry) => (
            <li key={entry.id} className="task-tree-node task-tree-group">
              <details className="quest-group-disclosure">
                <summary className="task-tree-row workspace-disclosure-row">
                  <span
                    className="workspace-disclosure-chevron"
                    aria-hidden="true"
                  />
                  <Flag size={17} aria-hidden="true" />
                  <span className="workspace-tree-title">{entry.title}</span>
                  <span className="task-tree-count">{entry.progressLabel}</span>
                </summary>
                <div className="task-tree-children">
                  {entry.projectName && (
                    <p className="workspace-tree-context">
                      {entry.projectName}
                    </p>
                  )}
                  {entry.members.length ? (
                    <ul className="workspace-tree-rows">
                      {entry.members.map((task) => (
                        <li key={task.id} className="task-tree-task">
                          <div className="task-tree-row">
                            <Link
                              className="workspace-tree-title"
                              href={`/tasks/${task.id}`}
                            >
                              {task.title}
                            </Link>
                            <span className="task-tree-count">
                              {workspaceLabel(task.status)}
                            </span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="workspace-muted">No tasks yet.</p>
                  )}
                  <Link href={`/quests/${entry.id}`}>Open quest</Link>
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </>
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
          router.push(`/quests/${quest.id}`);
          router.refresh();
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

type TaskChoice = { id: string; title: string; projectName: string | null };

export function QuestGroupPage({
  group,
  projects,
  choices,
}: {
  group: QuestGroup & { tasks: (TaskChoice & { status: TaskStatus })[] };
  projects: Project[];
  choices: TaskChoice[] | null;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<HTMLElement | null>(null);
  const [selected, setSelected] = useState("");
  const close = useCallback(() => setEditing(null), []);
  const { save, error, pending } = useWorkspaceWrite();
  const changeTask = (taskId: string, action: "add" | "remove") =>
    void save(async () => {
      await workspaceWrite(`/api/quest-groups/${group.id}`, "PATCH", {
        version: group.version,
        membership: { taskId, action },
      });
      setSelected("");
      router.refresh();
    });

  return (
    <div className="workspace-shell">
      <Link href="/quests?view=quests">All quests</Link>
      <header className="workspace-heading">
        <div>
          <p className="eyebrow">Quest</p>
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
          <Link href={`/quests/projects/${group.projectId}`}>
            {group.projectName}
          </Link>
        )}
        {group.archived && <span>Archived project</span>}
      </div>
      <WeeklyAddButton kind="quest" id={group.id} />
      {group.notes && <p className="workspace-subtitle">{group.notes}</p>}
      <section
        className="workspace-panel"
        aria-labelledby="quest-members-heading"
      >
        <h2 id="quest-members-heading">Tasks</h2>
        <p>
          {group.progress.completed} of {group.progress.total} tasks done
        </p>
        {group.tasks.length ? (
          <ul className="workspace-prerequisite-list">
            {group.tasks.map((task) => (
              <li key={task.id}>
                <span>
                  <Link href={`/tasks/${task.id}`}>{task.title}</Link>
                  {" · "}
                  {task.projectName ?? "No project"}
                  {" · "}
                  <span className="workspace-state">
                    {workspaceLabel(task.status)}
                  </span>
                </span>
                {!group.archived && (
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={pending}
                    onClick={() => changeTask(task.id, "remove")}
                  >
                    Remove <span className="sr-only">{task.title}</span>
                  </button>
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
              if (selected) changeTask(selected, "add");
            }}
          >
            <label>
              Task to add
              <select
                value={selected}
                onChange={(event) => setSelected(event.currentTarget.value)}
              >
                <option value="">Choose a task</option>
                {choices.map((task) => (
                  <option key={task.id} value={task.id}>
                    {task.title} · {task.projectName ?? "No project"}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="submit"
              className="primary-button"
              disabled={!selected || pending}
            >
              Add task
            </button>
          </form>
        )}
        {!group.archived && choices?.length === 0 && (
          <Link href="/quests">Open the task board</Link>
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
    </div>
  );
}
