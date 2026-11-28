import Link from "next/link";
import { notFound } from "next/navigation";
import { Avatar } from "../../../components/art";
import { CrewSimulationAssignment } from "../../../components/simulation-run";
import { SimulationHistory } from "../../../components/simulation-history";
import { WorkshopButton } from "../../../components/workshop-button";
import { CompanionHarnessSetting } from "../../../components/companion-harness-setting";
import { getAgent, getCompanionHarnessChoices } from "../../../lib/db/crew";
import { getAssignmentQuests, getCompanionRuns } from "../../../lib/db/runs";
import { isItemId } from "../../../lib/db/http";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Companion" };

export default async function CrewProfilePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!isItemId(id)) notFound();
  let agent;
  let runs;
  let quests;
  let harnessChoices;
  try {
    [agent, runs, quests, harnessChoices] = await Promise.all([
      getAgent(id),
      getCompanionRuns(id),
      getAssignmentQuests(),
      getCompanionHarnessChoices(),
    ]);
  } catch {
    return (
      <section className="library-detail">
        <h1>Crew unavailable</h1>
        <p>Reload when the local workspace database is ready.</p>
        <Link href="/crew">Back to Crew</Link>
      </section>
    );
  }
  if (!agent) notFound();
  return (
    <section className="library-detail crew-profile">
      <Link className="back-link" href="/crew">
        ← Back to Crew
      </Link>
      <div className="crew-profile-hero">
        <Avatar agent={agent.templateId} size="lg" />
        <div>
          <span className="eyebrow">Companion profile</span>
          <h1>{agent.name}</h1>
          <p className="screen-description">{agent.role}</p>
        </div>
      </div>
      <div className="record-meta crew-profile-meta">
        <span className="status-pill status-purple">
          {agent.simulationAvailable
            ? "Simulation available"
            : "Simulation unavailable"}
        </span>
        <span className="status-pill status-green">
          {agent.enabled ? "Enabled" : "Not recruited"}
        </span>
      </div>
      <div className="simulation-actions">
        {agent.enabled && (
          <WorkshopButton agentId={agent.id} agentName={agent.name} />
        )}
        {agent.simulationAvailable && (
          <CrewSimulationAssignment agentId={agent.id} quests={quests} />
        )}
      </div>
      <div className="panel crew-profile-panel">
        <span className="eyebrow">Purpose</span>
        <p>{agent.purpose}</p>
        <h2>Specialties</h2>
        <p>{agent.specialties.join(" · ")}</p>
        <h2>Instructions</h2>
        <p>{agent.instructions}</p>
        <h2>Availability</h2>
        {!agent.simulationAvailable && <p>{agent.simulationReason}</p>}
        <CompanionHarnessSetting agent={agent} choices={harnessChoices} />
        <div className="section-title">
          <h2>Runs</h2>
          <Link
            href={`/runs?lane=history&agentId=${encodeURIComponent(agent.id)}`}
          >
            View all <span aria-hidden="true">›</span>
          </Link>
        </div>
        <SimulationHistory runs={runs} />
      </div>
    </section>
  );
}
