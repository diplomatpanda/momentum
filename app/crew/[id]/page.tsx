import Link from "next/link";
import { notFound } from "next/navigation";
import { Avatar } from "../../../components/art";
import { WorkshopButton } from "../../../components/workshop-button";
import { getAgent } from "../../../lib/db/crew";
import { isItemId } from "../../../lib/db/http";

export const dynamic = "force-dynamic";

export default async function CrewProfilePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!isItemId(id)) notFound();
  let agent;
  try {
    agent = await getAgent(id);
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
          <span className="status-dot" />
          Disconnected
        </span>
        <span className="status-pill status-purple">
          Simulation unavailable
        </span>
        <span className="status-pill status-green">
          {agent.enabled ? "Enabled" : "Not recruited"}
        </span>
      </div>
      {agent.enabled && (
        <WorkshopButton agentId={agent.id} agentName={agent.name} />
      )}
      <div className="panel crew-profile-panel">
        <span className="eyebrow">Purpose</span>
        <p>{agent.purpose}</p>
        <h2>Availability</h2>
        <p>
          {agent.connectionReason} {agent.simulationReason}
        </p>
        <h2>Runs</h2>
        <p>No runs yet.</p>
      </div>
    </section>
  );
}
