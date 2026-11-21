import { notFound } from "next/navigation";
import {
  ProjectPage,
  WorkspaceUnavailable,
} from "../../../../components/workspace-quests";
import { isItemId } from "../../../../lib/db/http";
import { getProjectView } from "../../../../lib/db/workspace";
import { WorkspaceLibraryLinks } from "../../../../components/workspace-library";

import { getWorkspaceLibrary } from "../../../../lib/db/workspace-library";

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
    view = await getProjectView(id);
  } catch {
    return <WorkspaceUnavailable />;
  }
  if (!view) notFound();
  const links = await getWorkspaceLibrary("project", id).catch(() => null);
  return (
    <ProjectPage key={id} view={view}>
      <WorkspaceLibraryLinks
        kind="project"
        destinationId={id}
        links={links}
        archived={view.project.state === "archived"}
      />
    </ProjectPage>
  );
}
