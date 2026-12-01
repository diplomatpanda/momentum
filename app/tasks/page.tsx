import { redirect } from "next/navigation";
import { listQuestGroups } from "../../lib/db/quest-groups";
import {
  TasksWorkspace,
  WorkspaceUnavailable,
} from "../../components/workspace-quests";
import { getContentItem } from "../../lib/db/library";
import { isItemId } from "../../lib/db/http";
import { getWorkspace, latestCoordinatorTaskIds } from "../../lib/db/workspace";

export const dynamic = "force-dynamic";
type PageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export const metadata = { title: "Momentum · Tasks" };

export default async function TasksPage({ searchParams }: PageProps) {
  const params = await searchParams;
  if (params.view === "weekly") redirect("/#weekly-shortlist");
  const focus = typeof params.focus === "string" ? params.focus : "";
  const [workspace, groups, focusedTaskIds] = await Promise.all([
    getWorkspace().catch(() => null),
    listQuestGroups().catch(() => null),
    focus === "new"
      ? latestCoordinatorTaskIds().catch(() => [])
      : Promise.resolve([] as string[]),
  ]);
  if (!workspace) return <WorkspaceUnavailable />;
  const initialNewProject = params.new === "project";
  const taskQuery =
    focus === "new"
      ? `__ids:${focusedTaskIds.join(",")}`
      : typeof params.taskQuery === "string"
        ? params.taskQuery
        : "";
  const projectFilter =
    typeof params.project === "string" ? params.project : "";
  const projectQuery =
    typeof params.projectQuery === "string" ? params.projectQuery : undefined;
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
    <TasksWorkspace
      key={
        initialNewProject +
        ":" +
        (sourceItem?.id ?? sourceItemId ?? "") +
        ":" +
        (sourceIssue ?? "") +
        ":" +
        taskQuery +
        ":" +
        projectFilter +
        ":" +
        (projectQuery ?? "")
      }
      workspace={workspace}
      groups={groups}
      initialNewProject={initialNewProject}
      initialSourceItem={sourceReference}
      initialSourceIssue={sourceIssue}
      initialTaskSearch={taskQuery}
      initialProjectFilter={projectFilter}
      initialProjectQuery={projectQuery}
    />
  );
}
