export type QuestStatus = "Ready" | "In progress" | "Review" | "Done";
export type LibraryKind = "Note" | "Link" | "Video";

export type Quest = {
  id: string;
  title: string;
  project: string;
  status: QuestStatus;
  estimate: string;
  description: string;
  owner: string;
};

export type Agent = {
  id: string;
  name: string;
  role: string;
  status: string;
  color: string;
  initials: string;
  purpose: string;
  tools: string[];
};

export type LibraryItem = {
  id: string;
  title: string;
  kind: LibraryKind;
  source: string;
  previewUnavailable?: boolean;
  detail: string;
  status: "active" | "archived";
  project?: string;
};

export const quests: Quest[] = [
  {
    id: "library-review",
    title: "Design the Library review flow",
    project: "Momentum",
    status: "Ready",
    estimate: "15 minutes",
    description:
      "Shape a gentle review loop for saved links and notes so returning to old ideas feels easy.",
    owner: "Muse",
  },
  {
    id: "video-compare",
    title: "Video tool comparison",
    project: "Home lab",
    status: "Review",
    estimate: "25 minutes",
    description:
      "Collect a short, factual comparison of the two tools already in the Library.",
    owner: "Scout",
  },
  {
    id: "home-prototype",
    title: "Home prototype",
    project: "Momentum",
    status: "In progress",
    estimate: "10 minutes",
    description:
      "Build the next iteration of the Hideout from the approved layout.",
    owner: "Patch",
  },
  {
    id: "welcome-note",
    title: "Add the welcome note",
    project: "Momentum",
    status: "Done",
    estimate: "5 minutes",
    description: "The first note is in place.",
    owner: "You",
  },
];

export const agents: Agent[] = [
  {
    id: "scout",
    name: "Scout",
    role: "Research companion",
    status: "Back from a quest",
    color: "#e4a96f",
    initials: "S",
    purpose: "Finds and compares useful sources.",
    tools: ["Field Glass · Web research", "Archive Key · Read selected notes"],
  },
  {
    id: "patch",
    name: "Patch",
    role: "Build companion",
    status: "Away on a quest",
    color: "#9d96dc",
    initials: "P",
    purpose: "Turns clear ideas into working drafts.",
    tools: [
      "Archive Key · Read selected notes",
      "Tinker Kit · Code in an isolated workspace",
    ],
  },
  {
    id: "muse",
    name: "Muse",
    role: "Writing companion",
    status: "At camp",
    color: "#e7a6c6",
    initials: "M",
    purpose: "Helps shape a thoughtful first draft.",
    tools: ["Archive Key · Read selected notes", "Ink & Quill · Draft writing"],
  },
];

export const libraryItems: LibraryItem[] = [
  {
    id: "capture-patterns",
    title: "Capture patterns worth keeping",
    kind: "Note",
    source: "Your notes",
    detail: "Keep the shelf calm, searchable, and kind to future you.",
    status: "active",
    project: "Momentum",
  },
  {
    id: "cozy-interfaces",
    title: "Cozy interface references",
    kind: "Link",
    source: "example.com",
    detail: "A saved reference for small, low-noise workspaces.",
    status: "active",
    project: "Momentum",
  },
  {
    id: "home-lab-video",
    title: "Home lab setup walkthrough",
    kind: "Video",
    source: "video.example",
    detail: "A demo video saved for a later comparison.",
    status: "active",
    project: "Home lab",
  },
  {
    id: "old-idea",
    title: "Old idea to revisit",
    kind: "Note",
    source: "Your notes",
    detail: "A parked thought from an earlier chapter.",
    status: "archived",
  },
];

export const statusTone: Record<string, string> = {
  Ready: "purple",
  Away: "green",
  "In progress": "green",
  Review: "gold",
  Done: "purple",
  "Back from a quest": "gold",
  "Away on a quest": "green",
  "At camp": "purple",
  "Needs approval": "gold",
  Blocked: "gold",
  Failed: "gold",
  Disconnected: "purple",
  Active: "green",
  Exploring: "purple",
};

export const projects = [
  {
    id: "momentum",
    name: "Momentum",
    status: "Active",
    description: "Build the first responsive Hideout and Library.",
  },
  {
    id: "home-lab",
    name: "Home lab",
    status: "Exploring",
    description: "Compare tools for a private home server.",
  },
] as const;
