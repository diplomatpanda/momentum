import { notFound } from "next/navigation";
import {
  ProjectPage,
  WorkspaceUnavailable,
} from "../../../../components/workspace-quests";
import { isItemId } from "../../../../lib/db/http";
import { getProjectView } from "../../../../lib/db/workspace";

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
  return <ProjectPage key={id} view={view} />;
}
