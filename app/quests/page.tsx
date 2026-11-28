import { redirect } from "next/navigation";
import { listQuestGroups } from "../../lib/db/quest-groups";
import {
  QuestsWorkspace,
  WorkspaceUnavailable,
} from "../../components/workspace-quests";
import { getContentItem } from "../../lib/db/library";
import { isItemId } from "../../lib/db/http";
import { getWorkspace } from "../../lib/db/workspace";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Quests" };

export default async function QuestsPage({
  searchParams,
}: {
  searchParams: Promise<{
    view?: string | string[];
    new?: string | string[];
    sourceItemId?: string | string[];
  }>;
}) {
  const params = await searchParams;
  if (params.view === "weekly") redirect("/#weekly-shortlist");
  const [workspace, groups] = await Promise.all([
    getWorkspace({ includeArchivedTasks: true }).catch(() => null),
    listQuestGroups().catch(() => null),
  ]);
  if (!workspace) return <WorkspaceUnavailable />;
  const initialNewProject = params.new === "project";
  const sourceItemId = Array.isArray(params.sourceItemId)
    ? params.sourceItemId[0]
    : params.sourceItemId;
  const sourceRequested = params.new === "quest";
  const sourceResult =
    sourceRequested && sourceItemId && isItemId(sourceItemId)
      ? await getContentItem(sourceItemId, false)
          .then((item) => ({ item, issue: item ? null : ("missing" as const) }))
          .catch(() => ({ item: null, issue: "unavailable" as const }))
      : sourceRequested
        ? { item: null, issue: "missing" as const }
        : { item: null, issue: null };
  const sourceItem =
    sourceResult.item?.status === "active" ? sourceResult.item : null;
  const sourceReference = sourceResult.item
    ? { id: sourceResult.item.id, title: sourceResult.item.title }
    : undefined;
  const sourceIssue =
    sourceResult.item?.status === "archived"
      ? ("archived" as const)
      : sourceResult.issue;
  return (
    <QuestsWorkspace
      key={`${initialNewProject}:${sourceItem?.id ?? sourceItemId ?? ""}:${sourceIssue ?? ""}`}
      workspace={workspace}
      groups={groups}
      initialNewProject={initialNewProject}
      initialSourceItem={sourceReference}
      initialSourceIssue={sourceIssue}
    />
  );
}
