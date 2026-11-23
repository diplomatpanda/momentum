import type {
  PortfolioBatchInput,
  PortfolioBatchResult,
} from "./db/portfolio-batch";
import type {
  PortfolioOrder,
  PortfolioQuest,
  PortfolioView,
} from "./portfolio";
import type { Project, Quest, QuestStatus } from "./workspace";

export const MAX_PORTFOLIO_BATCH_OPERATIONS = 24;
export type PortfolioDraft = {
  priority?: Project["priority"];
  targetWindow?: { start: string | null; end: string | null };
  status?: QuestStatus;
};
export type PortfolioDrafts = Record<string, PortfolioDraft>;

type Row = Project | PortfolioQuest;

export function portfolioKey(kind: "project" | "quest", id: string) {
  return `${kind}:${id}`;
}

function rows(view: PortfolioView) {
  const result = new Map<string, { kind: "project" | "quest"; row: Row }>();
  for (const project of view.projects) {
    result.set(portfolioKey("project", project.id), {
      kind: "project",
      row: project,
    });
    for (const quest of project.quests)
      result.set(portfolioKey("quest", quest.id), {
        kind: "quest",
        row: quest,
      });
  }
  for (const quest of view.standaloneQuests)
    result.set(portfolioKey("quest", quest.id), { kind: "quest", row: quest });
  return result;
}

export function buildPortfolioOperations(
  view: PortfolioView,
  drafts: PortfolioDrafts,
  selected: ReadonlySet<string>,
): PortfolioBatchInput["operations"] {
  const available = rows(view);
  return [...selected]
    .sort()
    .slice(0, MAX_PORTFOLIO_BATCH_OPERATIONS)
    .flatMap((key) => {
      const target = available.get(key);
      const patch = drafts[key];
      if (!target || !patch) return [];
      return [
        {
          kind: target.kind,
          id: target.row.id,
          version: target.row.version,
          patch,
        },
      ];
    });
}

function applyDraft(row: Row, draft: PortfolioDraft, version: number): Row {
  return {
    ...row,
    ...(draft.priority === undefined ? {} : { priority: draft.priority }),
    ...(draft.targetWindow === undefined
      ? {}
      : {
          targetStartDate: draft.targetWindow.start,
          targetEndDate: draft.targetWindow.end,
        }),
    ...(draft.status === undefined ? {} : { status: draft.status }),
    version,
  };
}

export function applyPortfolioBatchResult(
  view: PortfolioView,
  drafts: PortfolioDrafts,
  selected: ReadonlySet<string>,
  result: PortfolioBatchResult,
) {
  const applied = new Map(
    result.applied.map((item) => [
      portfolioKey(item.kind, item.id),
      item.version,
    ]),
  );
  const conflicts = new Map(
    result.conflicts.map((item) => [portfolioKey(item.kind, item.id), item]),
  );
  const update = (kind: "project" | "quest", row: Row): Row => {
    const key = portfolioKey(kind, row.id);
    const conflict = conflicts.get(key);
    if (conflict?.current) return { ...row, ...conflict.current } as Row;
    const version = applied.get(key);
    return version === undefined || !drafts[key]
      ? row
      : applyDraft(row, drafts[key], version);
  };
  const nextView: PortfolioView = {
    ...view,
    projects: view.projects.map((project) => ({
      ...(update("project", project) as Project),
      quests: project.quests.map(
        (quest) => update("quest", quest) as PortfolioQuest,
      ),
    })),
    standaloneQuests: view.standaloneQuests.map(
      (quest) => update("quest", quest) as PortfolioQuest,
    ),
  };
  const nextDrafts = Object.fromEntries(
    Object.entries(drafts).filter(([key]) => conflicts.has(key)),
  );
  const nextSelected = new Set(
    [...selected].filter((key) => conflicts.has(key)),
  );
  return { view: nextView, drafts: nextDrafts, selected: nextSelected };
}

export function portfolioOrderLabel(order: PortfolioOrder) {
  return order === "target_start"
    ? "Target date"
    : order === "updated"
      ? "Recently updated"
      : "Priority";
}

export function portfolioRowLabel(kind: "project" | "quest", row: Row) {
  return kind === "project" ? (row as Project).name : (row as Quest).title;
}
