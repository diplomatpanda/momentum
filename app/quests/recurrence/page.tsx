import { RecurrenceWorkspace } from "../../../components/recurrence-workspace";
import { getWorkspace } from "../../../lib/db/workspace";
import {
  listProjectTemplates,
  listQuestTemplates,
} from "../../../lib/db/templates";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Recurrence" };

export default async function RecurrencePage() {
  const [workspace, projectTemplates, questTemplates] = await Promise.all([
    getWorkspace().catch(() => ({ projects: [], quests: [] })),
    listProjectTemplates().catch(() => []),
    listQuestTemplates().catch(() => []),
  ]);

  return (
    <RecurrenceWorkspace
      projects={workspace.projects.filter(
        (project) => project.state !== "archived",
      )}
      projectTemplates={projectTemplates}
      questTemplates={questTemplates}
    />
  );
}
