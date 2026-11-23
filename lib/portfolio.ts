import type { Project, Quest } from "./workspace";

export type Priority = 0 | 1 | 2 | 3 | 4;
export type TargetWindow = { start: string | null; end: string | null };
export type PortfolioOrder = "priority" | "target_start" | "updated";
export type PortfolioQuest = Quest & {
  activeRun: { id: string; status: string } | null;
  blocked: boolean;
};
export type PortfolioProject = Project & { quests: PortfolioQuest[] };
export type PortfolioView = {
  projects: PortfolioProject[];
  standaloneQuests: PortfolioQuest[];
  order: PortfolioOrder;
};

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export function isPriority(value: unknown): value is Priority {
  return Number.isInteger(value) && Number(value) >= 0 && Number(value) <= 4;
}

export function isDateOnly(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_ONLY.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function isTargetWindow(value: unknown): value is TargetWindow {
  if (!value || typeof value !== "object") return false;
  const target = value as Record<string, unknown>;
  if (Object.keys(target).some((key) => key !== "start" && key !== "end"))
    return false;
  const { start, end } = target;
  if (start !== null && !isDateOnly(start)) return false;
  if (end !== null && !isDateOnly(end)) return false;
  return start === null || end === null || start <= end;
}

export function portfolioSortKey(item: Project | Quest, order: PortfolioOrder) {
  if (order === "target_start")
    return [
      item.targetStartDate === null ? 1 : 0,
      item.targetStartDate ?? "",
      -item.priority,
      item.updatedAt,
      item.id,
    ] as const;
  if (order === "updated")
    return [
      -Date.parse(item.updatedAt),
      -item.priority,
      item.targetStartDate === null ? 1 : 0,
      item.targetStartDate ?? "",
      item.id,
    ] as const;
  return [
    -item.priority,
    item.targetStartDate === null ? 1 : 0,
    item.targetStartDate ?? "",
    -Date.parse(item.updatedAt),
    item.id,
  ] as const;
}

export function comparePortfolioItems(
  a: Project | Quest,
  b: Project | Quest,
  order: PortfolioOrder,
) {
  const aa = portfolioSortKey(a, order);
  const bb = portfolioSortKey(b, order);
  for (let i = 0; i < aa.length; i++) {
    if (aa[i] < bb[i]) return -1;
    if (aa[i] > bb[i]) return 1;
  }
  return 0;
}
