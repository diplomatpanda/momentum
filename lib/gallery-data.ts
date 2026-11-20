import { agents, libraryItems, projects, quests } from "./fixtures";
import type { Agent, LibraryItem, Quest } from "./fixtures";
import type { Scenario } from "./gallery-scenarios";

type Priority = "approval" | "review" | "blocked" | "available" | "activity";
export type FixtureAttention = {
  id: string;
  priority: Priority;
  agent: string;
  title: string;
  detail: string;
  status: string;
  action: "quest" | "item" | "approval" | "workshop";
};

export type FixtureData = {
  projects: ReadonlyArray<(typeof projects)[number]>;
  quests: Quest[];
  agents: Agent[];
  libraryItems: LibraryItem[];
  attention: FixtureAttention[];
  blockedTool?: string;
};

const review: FixtureAttention = {
  id: "video-compare",
  priority: "review",
  agent: "scout",
  title: "Scout is back",
  detail: "Video tool comparison",
  status: "Review",
  action: "quest",
};
const working: FixtureAttention = {
  id: "home-prototype",
  priority: "activity",
  agent: "patch",
  title: "Patch is building",
  detail: "Home prototype",
  status: "In progress",
  action: "quest",
};
const ready: FixtureAttention = {
  id: "library-review",
  priority: "available",
  agent: "muse",
  title: "Design the Library review flow",
  detail: "Ready to start",
  status: "Ready",
  action: "quest",
};
const approval: FixtureAttention = {
  id: "publish-note",
  priority: "approval",
  agent: "scout",
  title: "Review an external action",
  detail: "Publish the comparison to Shared research notes.",
  status: "Needs approval",
  action: "approval",
};
const blocked: FixtureAttention = {
  id: "missing-research-grant",
  priority: "blocked",
  agent: "scout",
  title: "Unblock the research quest",
  detail: "Field Glass is unavailable.",
  status: "Blocked",
  action: "workshop",
};
const archived: FixtureAttention = {
  id: "old-idea",
  priority: "available",
  agent: "muse",
  title: "Review an archived source",
  detail: "Old idea to revisit",
  status: "Available",
  action: "item",
};
const priorityOrder: Record<Priority, number> = {
  approval: 0,
  review: 0,
  blocked: 1,
  available: 2,
  activity: 3,
};

export const defaultFixtureData: FixtureData = {
  projects,
  quests,
  agents,
  libraryItems,
  attention: [review, working],
};

export function dataForScenario(slug: Scenario["slug"]): FixtureData {
  switch (slug) {
    case "empty":
      return {
        projects: [],
        quests: [],
        agents: [],
        libraryItems: [],
        attention: [],
      };
    case "attention":
      return {
        ...defaultFixtureData,
        blockedTool: "Field Glass · Web research",
        attention: [ready, approval, archived, blocked].sort(
          (a, b) => priorityOrder[a.priority] - priorityOrder[b.priority],
        ),
      };
    case "approval":
      return { ...defaultFixtureData, attention: [approval, ready] };
    case "blocked":
      return {
        ...defaultFixtureData,
        attention: [blocked, ready],
        blockedTool: "Field Glass · Web research",
      };
    case "missing-preview":
      return {
        ...defaultFixtureData,
        libraryItems: [
          {
            ...libraryItems.find((x) => x.id === "home-lab-video")!,
            source: "https://video.example/home-lab",
            previewUnavailable: true,
          },
        ],
      };
    default:
      return defaultFixtureData;
  }
}
