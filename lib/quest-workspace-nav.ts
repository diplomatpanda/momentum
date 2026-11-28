export const questSections = [
  { id: "board", label: "Tasks" },
  { id: "quests", label: "Quests" },
  { id: "projects", label: "Projects" },
] as const;

export const questWorkspaceTitleId = "quest-workspace-title";

export function questSection(view: string | null | undefined) {
  return questSections.find(({ id }) => id === view) ?? questSections[0];
}
