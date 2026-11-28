import { VaultOrigins } from "../../../../components/vault-origins";
import { listQuestGroups } from "../../../../lib/db/quest-groups";
import { notFound } from "next/navigation";
import {
  ProjectPage,
  WorkspaceUnavailable,
} from "../../../../components/workspace-quests";
import { isItemId } from "../../../../lib/db/http";
import {
  getProjectOverview,
  getWorkspace,
  listProjectAreas,
} from "../../../../lib/db/workspace";
import { readMilestoneCompletionTrail } from "../../../../lib/db/completion-trail";
import { WorkspaceLibraryLinks } from "../../../../components/workspace-library";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Project" };

export default async function ProjectRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!isItemId(id)) notFound();
  let view;
  try {
    view = await getProjectOverview(id);
  } catch {
    return <WorkspaceUnavailable />;
  }
  if (!view) notFound();
  const [workspace, areas] = await Promise.all([
    getWorkspace().catch(() => ({ projects: [], quests: [] })),
    listProjectAreas().catch(() => []),
  ]);
  const completionTrails = Object.fromEntries(
    await Promise.all(
      view.milestones.map(
        async (milestone) =>
          [
            milestone.id,
            (await readMilestoneCompletionTrail(id, milestone.id)) ?? [],
          ] as const,
      ),
    ),
  );
  const groups = await listQuestGroups(id).catch(() => null);
  return (
    <ProjectPage
      key={id}
      view={{ ...view, completionTrails }}
      groups={groups}
      areas={areas}
      projects={workspace.projects}
    >
      <VaultOrigins id={id} kind="project" />
      <WorkspaceLibraryLinks
        kind="project"
        destinationId={id}
        links={
          view.linkedSources
            ? { source: null, items: view.linkedSources }
            : null
        }
        archived={view.project.state === "archived"}
      />
    </ProjectPage>
  );
}
