import {
  QuestsWorkspace,
  WorkspaceUnavailable,
} from "../../components/workspace-quests";
import { getContentItem } from "../../lib/db/library";
import { isItemId } from "../../lib/db/http";
import { getWorkspace } from "../../lib/db/workspace";
import { getPortfolio } from "../../lib/db/portfolio";
import {
  listProjectTemplates,
  listQuestTemplates,
} from "../../lib/db/templates";

export const dynamic = "force-dynamic";

export default async function QuestsPage({
  searchParams,
}: {
  searchParams: Promise<{
    new?: string | string[];
    sourceItemId?: string | string[];
  }>;
}) {
  const [workspace, portfolio, params, projectTemplates, questTemplates] =
    await Promise.all([
      getWorkspace().catch(() => null),
      getPortfolio().catch(() => null),
      searchParams,
      listProjectTemplates().catch(() => []),
      listQuestTemplates().catch(() => []),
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
      portfolio={portfolio}
      projectTemplates={projectTemplates}
      questTemplates={questTemplates}
      initialNewProject={initialNewProject}
      initialSourceItem={sourceReference}
      initialSourceIssue={sourceIssue}
    />
  );
}
