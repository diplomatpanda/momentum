import { VaultOrigins } from "../../../components/vault-origins";
import { notFound, permanentRedirect } from "next/navigation";
import { QuestGroupPage } from "../../../components/quest-groups";
import { WorkspaceUnavailable } from "../../../components/workspace-quests";
import { isItemId } from "../../../lib/db/http";
import {
  getQuestGroup,
  listQuestGroupChoices,
} from "../../../lib/db/quest-groups";
import { getQuestView, getWorkspace } from "../../../lib/db/workspace";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Quest" };

export default async function QuestRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!isItemId(id)) notFound();
  let group;
  let legacyTask;
  try {
    group = await getQuestGroup(id);
    legacyTask = !group && (await getQuestView(id));
  } catch {
    return <WorkspaceUnavailable />;
  }
  if (legacyTask) permanentRedirect(`/tasks/${id}`);
  if (!group) notFound();
  const [workspace, choices] = await Promise.all([
    getWorkspace().catch(() => null),
    group.archived ? [] : listQuestGroupChoices().catch(() => null),
  ]);
  return (
    <>
      <QuestGroupPage
        group={group}
        projects={workspace?.projects ?? []}
        choices={choices}
      />
      <VaultOrigins id={id} kind="quest-group" />
    </>
  );
}
