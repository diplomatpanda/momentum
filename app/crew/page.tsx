import { LiveCrew } from "../../components/live-crew";
import { getCrew } from "../../lib/db/crew";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Crew" };

export default async function CrewPage() {
  let agents;
  try {
    agents = await getCrew();
  } catch {
    return (
      <section className="library-detail">
        <span className="eyebrow">Saved companions</span>
        <h1>Crew unavailable</h1>
        <p>Reload when the local workspace database is ready.</p>
      </section>
    );
  }
  return <LiveCrew initialAgents={agents} />;
}
