import { notFound } from "next/navigation";
import {
  QuestPage,
  WorkspaceUnavailable,
} from "../../../components/workspace-quests";
import { isItemId } from "../../../lib/db/http";
import { getQuestView } from "../../../lib/db/workspace";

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
  return <QuestPage key={id} view={view} />;
}
