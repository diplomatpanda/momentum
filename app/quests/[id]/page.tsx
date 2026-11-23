import { notFound } from "next/navigation";
import {
  QuestPage,
  WorkspaceUnavailable,
} from "../../../components/workspace-quests";
import { isItemId } from "../../../lib/db/http";
import { getQuestView } from "../../../lib/db/workspace";
import { WorkspaceLibraryLinks } from "../../../components/workspace-library";

import { getWorkspaceLibrary } from "../../../lib/db/workspace-library";

import { getQuestRuns } from "../../../lib/db/runs";
import { isUnresolvedRun } from "../../../lib/runs";
import { QuestSimulationAssignment } from "../../../components/simulation-run";
import { SimulationHistory } from "../../../components/simulation-history";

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
  const [links, simulations] = await Promise.all([
    getWorkspaceLibrary("quest", id).catch(() => null),
    getQuestRuns(id).catch(() => null),
  ]);
  const project = view.projects.find(
    (candidate) => candidate.id === view.quest.projectId,
  );
  const projectAllowsAssignment =
    !project || ["idea", "exploring", "active"].includes(project.state);
  let disabledReason: string | undefined;
  if (!simulations) disabledReason = "Simulations are unavailable.";
  else if (simulations.runs.some(isUnresolvedRun))
    disabledReason = "Resolve the current run first.";
  else if (!projectAllowsAssignment)
    disabledReason = "Resume the project before assigning a simulation.";
  else if (view.quest.status !== "ready" || view.quest.blockedReason)
    disabledReason = "Assignment requires a Ready, unblocked quest.";
  else if (view.quest.prerequisiteBlocked)
    disabledReason =
      "Complete the quest’s prerequisites before assigning a simulation.";
  else if (!simulations.options.workerAvailable)
    disabledReason = "The simulation worker is unavailable.";
  const liveAvailable =
    simulations?.options.harnesses.some(
      (harness) => harness.available && !harness.simulated,
    ) ?? false;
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
          <QuestSimulationAssignment
            questId={id}
            disabledReason={disabledReason}
            liveAvailable={liveAvailable}
          />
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
