import { getDb } from "./client";
import { readQuestPrerequisites } from "./quest-prerequisites";
import { mapQuestRow } from "./workspace-projections";
import type {
  PortfolioOrder,
  PortfolioProject,
  PortfolioQuest,
  PortfolioView,
} from "../portfolio";
import { comparePortfolioItems } from "../portfolio";
import type { Project } from "../workspace";
import { openRunPredicate } from "./run-state";

type Row = Record<string, unknown>;

function date(value: unknown) {
  return value instanceof Date ? value.toISOString() : String(value);
}
function dateOnly(value: unknown) {
  return value == null ? null : String(value).slice(0, 10);
}
function priority(value: unknown): 0 | 1 | 2 | 3 | 4 {
  const parsed = Number(value ?? 0);
  return ([0, 1, 2, 3, 4] as const).includes(parsed as 0 | 1 | 2 | 3 | 4)
    ? (parsed as 0 | 1 | 2 | 3 | 4)
    : 0;
}
function mapProject(row: Row): Project {
  return {
    id: String(row.id),
    name: String(row.name),
    description: String(row.description ?? ""),
    state: String(row.state) as Project["state"],
    archivedFromState: row.archived_from_state
      ? (String(row.archived_from_state) as Exclude<
          Project["state"],
          "archived"
        >)
      : null,
    checkpoint: row.checkpoint_at
      ? {
          lastDecision: String(row.last_decision ?? ""),
          nextAction: String(row.next_action ?? ""),
          savedAt: date(row.checkpoint_at),
        }
      : null,
    resumeQuestId: row.resume_quest_id ? String(row.resume_quest_id) : null,
    priority: priority(row.priority),
    targetStartDate: dateOnly(row.target_start_date),
    targetEndDate: dateOnly(row.target_end_date),
    createdAt: date(row.created_at),
    updatedAt: date(row.updated_at),
    version: Number(row.version),
    sourceTemplate:
      row.source_template_id &&
      row.source_template_kind &&
      row.source_template_version
        ? {
            id: String(row.source_template_id),
            kind: String(row.source_template_kind) as "project" | "quest",
            version: Number(row.source_template_version),
          }
        : null,
    parentProjectId: row.parent_project_id
      ? String(row.parent_project_id)
      : null,
    parentProjectName: row.parent_project_name
      ? String(row.parent_project_name)
      : null,
    areaId: row.area_id ? String(row.area_id) : null,
    directAreaId: row.area_id ? String(row.area_id) : null,
    areaName: row.area_name ? String(row.area_name) : null,
    inheritedArea: false,
    breadcrumbs: [],
  };
}

export async function getPortfolio(
  order: PortfolioOrder = "priority",
  includeArchived = false,
): Promise<PortfolioView> {
  const { sql } = getDb();
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const [projectRows, questRows] = await Promise.all([
      tx`SELECT * FROM projects
         WHERE owner_key='local' ${includeArchived ? tx`` : tx`AND state <> 'archived'`}`,
      tx`SELECT q.*,
          r.id AS active_run_id, r.status AS active_run_status
         FROM quests q
         LEFT JOIN LATERAL (
           SELECT r_latest.id,r_latest.status
           FROM agent_runs r_latest
           WHERE r_latest.owner_key='local' AND r_latest.quest_id=q.id
             AND ${openRunPredicate(tx, "r_latest")}
           ORDER BY r_latest.created_at DESC,r_latest.id DESC
           LIMIT 1
         ) r ON true
         WHERE q.owner_key='local' AND q.archived_at IS NULL`,
    ]);
    const quests = questRows.map(mapQuestRow);
    const edges = await readQuestPrerequisites(
      tx,
      quests.map((q) => q.id),
    );
    const byQuest = new Map<string, typeof edges>();
    for (const edge of edges)
      byQuest.set(edge.questId, [...(byQuest.get(edge.questId) ?? []), edge]);
    const portfolioQuests: PortfolioQuest[] = quests.map((quest, index) => {
      const source = questRows[index] as Row;
      const prerequisites = byQuest.get(quest.id) ?? [];
      return {
        ...quest,
        prerequisites,
        prerequisiteBlocked: prerequisites.some(
          (edge) => edge.prerequisiteStatus !== "done",
        ),
        activeRun: source.active_run_id
          ? {
              id: String(source.active_run_id),
              status: String(source.active_run_status),
            }
          : null,
        blocked:
          Boolean(quest.blockedReason) ||
          prerequisites.some((edge) => edge.prerequisiteStatus !== "done"),
      };
    });
    const projects = projectRows.map(mapProject);
    const byProject = new Map(projects.map((project) => [project.id, project]));
    const grouped = new Map<string, PortfolioQuest[]>();
    const standalone: PortfolioQuest[] = [];
    for (const quest of portfolioQuests) {
      if (!quest.projectId) standalone.push(quest);
      else if (byProject.has(quest.projectId))
        grouped.set(quest.projectId, [
          ...(grouped.get(quest.projectId) ?? []),
          quest,
        ]);
    }
    const nested: PortfolioProject[] = projects.map((project) => ({
      ...project,
      quests: (grouped.get(project.id) ?? []).sort((a, b) =>
        comparePortfolioItems(a, b, order),
      ),
    }));
    nested.sort((a, b) => comparePortfolioItems(a, b, order));
    standalone.sort((a, b) => comparePortfolioItems(a, b, order));
    return { projects: nested, standaloneQuests: standalone, order };
  });
}
