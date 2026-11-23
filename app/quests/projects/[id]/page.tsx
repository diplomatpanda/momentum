import { notFound } from "next/navigation";
import {
  ProjectPage,
  WorkspaceUnavailable,
} from "../../../../components/workspace-quests";
import { isItemId } from "../../../../lib/db/http";
import { getProjectOverview } from "../../../../lib/db/workspace";
import { WorkspaceLibraryLinks } from "../../../../components/workspace-library";

export const dynamic = "force-dynamic";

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
  return (
    <ProjectPage key={id} view={view}>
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
