export const galleryScenarios = [
  {
    slug: "full",
    title: "Populated camp",
    group: "Workspace",
    screen: "Hideout",
    description: "Explore a camp with active projects, tasks, and saved notes.",
  },
  {
    slug: "empty",
    title: "Empty camp",
    group: "Workspace",
    screen: "Hideout",
    description:
      "See the first capture and a project with no previous session.",
  },
  {
    slug: "attention",
    title: "Busy camp",
    group: "Workspace",
    screen: "Hideout",
    description: "Expand the camp queue to see what needs attention first.",
  },
  {
    slug: "loading",
    title: "Loading Library",
    group: "Capture and Library",
    screen: "Library",
    description: "Inspect the loading state, then reveal the shelf.",
  },
  {
    slug: "error",
    title: "Library load error",
    group: "Capture and Library",
    screen: "Library",
    description: "Recover a Library that could not load.",
  },
  {
    slug: "missing-preview",
    title: "Missing link preview",
    group: "Capture and Library",
    screen: "Library",
    description: "Read a saved source when its preview is unavailable.",
  },
  {
    slug: "offline-capture",
    title: "Offline capture",
    group: "Capture and Library",
    screen: "Library",
    description:
      "Keep a draft through a failed save and retry after reconnecting.",
  },
  {
    slug: "approval",
    title: "Approval request",
    group: "Companion work",
    screen: "Quests",
    description: "Inspect the proposed action and its target before deciding.",
  },
  {
    slug: "review",
    title: "Output awaiting review",
    group: "Companion work",
    screen: "Quests",
    description: "Inspect finished work before accepting it for the quest.",
  },
  {
    slug: "blocked",
    title: "Blocked quest",
    group: "Companion work",
    screen: "Quests",
    description: "Trace a blocked research task to its missing capability.",
  },
  {
    slug: "failed",
    title: "Failed attempt",
    group: "Companion work",
    screen: "Quests",
    description:
      "Retry a failed run while keeping the original attempt in view.",
  },
] as const;

export type Scenario = (typeof galleryScenarios)[number];
export type PreviewScreen = "Hideout" | "Quests" | "Crew" | "Library";

export function findScenario(slug: string) {
  return galleryScenarios.find((entry) => entry.slug === slug);
}
