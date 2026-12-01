import { notFound } from "next/navigation";
import Link from "next/link";
import {
  QuestPage,
  WorkspaceUnavailable,
} from "../../../components/workspace-quests";
import { isItemId } from "../../../lib/db/http";
import { listTaskPrerequisiteChoices } from "../../../lib/db/tasks";
import { getTaskQuest } from "../../../lib/db/quest-groups";
import { getDb } from "../../../lib/db/client";
import { getQuestView } from "../../../lib/db/workspace";
import { WorkspaceLibraryLinks } from "../../../components/workspace-library";

import { getWorkspaceLibrary } from "../../../lib/db/workspace-library";

import { getQuestRuns } from "../../../lib/db/runs";
import { QuestSimulationAssignment } from "../../../components/simulation-run";
import { SimulationHistory } from "../../../components/simulation-history";
import { WeeklyAddButton } from "../../../components/weekly-add-button";
import { RestoreTaskButton } from "../../../components/restore-task-button";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Task" };

type QuestPerson = {
  id: string;
  displayName: string;
  organization: string | null;
};

async function listQuestPeople(questId: string): Promise<QuestPerson[]> {
  const rows = await getDb().sql<
    {
      id: string;
      display_name: string;
      organization: string | null;
    }[]
  >`
    SELECT p.id, p.display_name, p.organization
    FROM person_relationships r
    JOIN people p
      ON p.id = r.person_id AND p.owner_key = r.owner_key
    JOIN quests q
      ON q.id = r.quest_id AND q.owner_key = r.owner_key
    WHERE r.owner_key = 'local'
      AND r.quest_id = ${questId}
      AND r.removed_at IS NULL
    ORDER BY p.normalized_display_name, p.id
  `;
  return rows.map((row) => ({
    id: String(row.id),
    displayName: String(row.display_name),
    organization: row.organization === null ? null : String(row.organization),
  }));
}

export default async function TaskRoute({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const fromValue = query?.from;
  const returnValue = query?.return;
  const from = Array.isArray(fromValue) ? fromValue[0] : fromValue;
  const returnUrl = Array.isArray(returnValue) ? returnValue[0] : returnValue;
  if (!isItemId(id)) notFound();
  let view;
  try {
    view = await getQuestView(id);
  } catch {
    return <WorkspaceUnavailable />;
  }
  if (!view) notFound();
  const [links, simulations, questPeople, group, prerequisiteChoices] =
    await Promise.all([
      getWorkspaceLibrary("quest", id).catch(() => null),
      getQuestRuns(id).catch(() => null),
      listQuestPeople(id).catch(() => []),
      getTaskQuest(id).catch(() => null),
      view.quest.archivedAt
        ? []
        : listTaskPrerequisiteChoices().catch(() => []),
    ]);
  let disabledReason: string | undefined;
  if (!simulations) disabledReason = "Simulations are unavailable.";
  else disabledReason = simulations.options.disabledReason;
  const liveAvailable =
    simulations?.options.harnesses.some(
      (harness) => harness.available && !harness.simulated,
    ) ?? false;
  return (
    <QuestPage
      key={id}
      view={view}
      group={group}
      origin={from === "weekly" || from === "search" ? from : "tasks"}
      returnHref={returnUrl?.startsWith("/") ? returnUrl : undefined}
      prerequisiteChoices={prerequisiteChoices}
    >
      {view.quest.archivedAt ? (
        <RestoreTaskButton id={id} version={view.quest.version} />
      ) : (
        <WeeklyAddButton kind="task" id={id} />
      )}
      <WorkspaceLibraryLinks
        kind="quest"
        destinationId={id}
        links={links}
        archived={
          Boolean(view.quest.archivedAt) ||
          view.projects.some(
            (project) =>
              project.id === view.quest.projectId &&
              project.state === "archived",
          )
        }
      />
      {questPeople.length > 0 && (
        <section
          className="workspace-panel"
          aria-labelledby="quest-people-heading"
        >
          <h2 id="quest-people-heading">People</h2>
          <p className="workspace-subtitle">
            People explicitly linked to this task.
          </p>
          <ul className="workspace-record-links">
            {questPeople.map((person) => (
              <li key={person.id}>
                <Link
                  href={`/library?view=people&person=${encodeURIComponent(person.id)}#person-${person.id}`}
                >
                  {person.displayName}
                </Link>
                {person.organization && <span>{person.organization}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section
        className="workspace-panel"
        aria-labelledby="quest-simulations-heading"
      >
        <div className="workspace-heading">
          <h2 id="quest-simulations-heading">
            {liveAvailable || simulations?.runs.some((run) => !run.simulated)
              ? "Agent runs"
              : "Simulated runs"}
          </h2>
          {!view.quest.archivedAt && (
            <QuestSimulationAssignment
              questId={id}
              disabledReason={disabledReason}
              liveAvailable={liveAvailable}
            />
          )}
        </div>
        {simulations ? (
          <SimulationHistory runs={simulations.runs} />
        ) : (
          <p>Run history is unavailable.</p>
        )}
      </section>
    </QuestPage>
  );
}
