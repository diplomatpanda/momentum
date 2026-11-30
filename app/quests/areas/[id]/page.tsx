import { notFound } from "next/navigation";
import { ProjectAreaPage } from "../../../../components/project-area-page";
import { getProjectArea, getWorkspace } from "../../../../lib/db/workspace";
import { isItemId } from "../../../../lib/db/http";

export const dynamic = "force-dynamic";

export default async function AreaRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!isItemId(id)) notFound();
  const [view, workspace] = await Promise.all([
    getProjectArea(id).catch(() => null),
    getWorkspace().catch(() => null),
  ]);
  if (!view) notFound();
  return (
    <>
      <ProjectAreaPage
        area={view.area}
        projects={view.projects}
        availableProjects={workspace?.projects ?? []}
        subtreeQuests={view.subtreeQuests}
        subtreeGroups={view.subtreeGroups}
      />
    </>
  );
}
