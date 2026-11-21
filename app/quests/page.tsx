import {
  QuestsWorkspace,
  WorkspaceUnavailable,
} from "../../components/workspace-quests";
import { getWorkspace } from "../../lib/db/workspace";

export const dynamic = "force-dynamic";

export default async function QuestsPage({
  searchParams,
}: {
  searchParams: Promise<{ new?: string | string[] }>;
}) {
  const [workspace, params] = await Promise.all([
    getWorkspace().catch(() => null),
    searchParams,
  ]);
  if (!workspace) return <WorkspaceUnavailable />;
  const initialNewProject = params.new === "project";
  return (
    <QuestsWorkspace
      key={String(initialNewProject)}
      workspace={workspace}
      initialNewProject={initialNewProject}
    />
  );
}
