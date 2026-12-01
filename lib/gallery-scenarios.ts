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

export const scenarioChecks: Record<
  Scenario["slug"],
  {
    state: string;
    route: string;
    expected: string;
    keyboard: string;
    offline?: boolean;
    mobile?: boolean;
    keyboardCheck?: boolean;
  }
> = {
  full: {
    keyboardCheck: true,
    mobile: true,
    state: "Populated",
    route: "/",
    expected: "Open a project and return to the same camp.",
    keyboard: "Tab to a project, press Enter and use Escape to return.",
  },
  empty: {
    mobile: true,
    state: "Empty",
    route: "/",
    expected: "Capture a first item from the empty camp.",
    keyboard: "Tab to Capture, type an item and submit the form.",
  },
  attention: {
    mobile: true,
    state: "Needs attention",
    route: "/",
    expected: "Expand the queue and inspect an actionable item.",
    keyboard: "Focus the queue toggle and use Space to expand it.",
  },
  loading: {
    keyboardCheck: true,
    state: "Loading",
    route: "/library",
    expected: "Reveal the shelf after its loading state.",
    keyboard: "Tab to the reveal action and press Enter.",
  },
  error: {
    keyboardCheck: true,
    state: "Failed",
    route: "/library",
    expected: "Retry the failed read and see the Library recover.",
    keyboard: "Tab to Retry and press Enter.",
  },
  "missing-preview": {
    state: "Unavailable preview",
    route: "/library",
    expected: "Read the saved source when its preview is unavailable.",
    keyboard: "Tab to a saved source and open it with Enter.",
  },
  "offline-capture": {
    mobile: true,
    state: "Offline",
    route: "/share",
    expected: "Keep the draft after a failed save and retry it.",
    keyboard:
      "Open Capture with Enter, edit the draft, then use the retry control.",
    offline: true,
  },
  approval: {
    keyboardCheck: true,
    mobile: true,
    state: "Needs approval",
    route: "/runs",
    expected: "Inspect the target before approving or rejecting the action.",
    keyboard:
      "Tab through the action and target to reach the decision buttons.",
  },
  review: {
    keyboardCheck: true,
    mobile: true,
    state: "Needs review",
    route: "/runs",
    expected: "Inspect a finished draft before accepting it.",
    keyboard: "Read the artifact and tab to its review actions.",
  },
  blocked: {
    state: "Blocked",
    route: "/runs",
    expected: "Identify the missing capability for the blocked attempt.",
    keyboard: "Tab to the blocked attempt and open its details.",
  },
  failed: {
    keyboardCheck: true,
    state: "Failed",
    route: "/runs",
    expected:
      "Retry the attempt while retaining access to its original result.",
    keyboard: "Tab to Retry and press Enter, then inspect the earlier attempt.",
  },
};
