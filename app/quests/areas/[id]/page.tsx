import { VaultOrigins } from "../../../../components/vault-origins";
import { notFound } from "next/navigation";
import { ProjectAreaPage } from "../../../../components/project-area-page";
import { getProjectArea } from "../../../../lib/db/workspace";
import { isItemId } from "../../../../lib/db/http";

export const dynamic = "force-dynamic";

export default async function AreaRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!isItemId(id)) notFound();
  const view = await getProjectArea(id).catch(() => null);
  if (!view) notFound();
  return (
    <>
      <ProjectAreaPage
        area={view.area}
        projects={view.projects}
        subtreeQuests={view.subtreeQuests}
        subtreeGroups={view.subtreeGroups}
      />
      <VaultOrigins id={id} kind="project-area" />
    </>
  );
}
