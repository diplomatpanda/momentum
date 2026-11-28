import { redirect } from "next/navigation";
import { listQuestGroups } from "../../lib/db/quest-groups";
import {
  QuestsWorkspace,
  WorkspaceUnavailable,
} from "../../components/workspace-quests";
import { getContentItem } from "../../lib/db/library";
import { isItemId } from "../../lib/db/http";
import { getWorkspace } from "../../lib/db/workspace";
import { questSection } from "../../lib/quest-workspace-nav";

export const dynamic = "force-dynamic";
type PageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function generateMetadata({ searchParams }: PageProps) {
  const { view } = await searchParams;
  return {
    title: `Momentum · ${questSection(typeof view === "string" ? view : null).label}`,
  };
}

export default async function QuestsPage({ searchParams }: PageProps) {
  const params = await searchParams;
  if (params.view === "weekly") redirect("/#weekly-shortlist");
  if (params.view === "portfolio") {
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (Array.isArray(value)) value.forEach((item) => next.append(key, item));
      else if (value !== undefined) next.set(key, value);
    }
    next.set("view", "projects");
    redirect(`/quests?${next}`);
  }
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
