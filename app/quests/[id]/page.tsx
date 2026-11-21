import { notFound } from "next/navigation";
import {
  QuestPage,
  WorkspaceUnavailable,
} from "../../../components/workspace-quests";
import { isItemId } from "../../../lib/db/http";
import { getQuestView } from "../../../lib/db/workspace";
import { WorkspaceLibraryLinks } from "../../../components/workspace-library";

import { getWorkspaceLibrary } from "../../../lib/db/workspace-library";

export const dynamic = "force-dynamic";

export default async function QuestRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!isItemId(id)) notFound();
  let view;
  try {
    view = await getQuestView(id);
  } catch {
    return <WorkspaceUnavailable />;
  }
  if (!view) notFound();
  const links = await getWorkspaceLibrary("quest", id).catch(() => null);
  return (
    <QuestPage key={id} view={view}>
      <WorkspaceLibraryLinks
        kind="quest"
        destinationId={id}
        links={links}
        archived={view.projects.some(
          (project) =>
            project.id === view.quest.projectId && project.state === "archived",
        )}
      />
    </QuestPage>
  );
}
