import Link from "next/link";
import { ScreenHeading } from "../../components/screens";
import { MovementGuide } from "../../components/movement-guide";
import { getAssistantRequestHistory } from "../../lib/db/assistant";

export const dynamic = "force-dynamic";
export default async function MovementPage() {
  let requests: Awaited<ReturnType<typeof getAssistantRequestHistory>> = [];
  try {
    requests = await getAssistantRequestHistory();
  } catch {
    /* client shows unavailable state */
  }
  return (
    <section className="movement-page" aria-labelledby="movement-title">
      <Link className="back-link" href="/">
        ← Back to Hideout
      </Link>
      <ScreenHeading
        titleId="movement-title"
        eyebrow="Workspace guide"
        title="Movement"
        description="Ask one grounded question using only the Momentum records you select."
      />
      <MovementGuide initialRequests={requests} />
    </section>
  );
}
