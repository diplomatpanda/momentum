/** Presentation names and URLs for legacy task rows and current quest groups. */
export const workspaceLabels = {
  task: "Task",
  tasks: "Tasks",
  questGroup: "Quest",
  questGroups: "Quests",
} as const;

export function taskHref(id: string, query = "") {
  return `/tasks/${encodeURIComponent(id)}${query}`;
}

export function questGroupHref(id: string) {
  return `/quests/${encodeURIComponent(id)}`;
}

export function projectHref(id: string) {
  return `/quests/projects/${encodeURIComponent(id)}`;
}
