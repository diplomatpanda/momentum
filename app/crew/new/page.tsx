import Link from "next/link";
import { CrewProfileEditor } from "../../../components/crew-profile-editor";
import { listCrewAssets } from "../../../lib/db/crew-assets";

export const dynamic = "force-dynamic";

export default async function NewCrewPage() {
  const assets = await listCrewAssets().catch(() => []);
  return (
    <section className="library-detail">
      <Link className="back-link" href="/crew">
        ← Back to Crew
      </Link>
      <span className="eyebrow">Crew profile</span>
      <h1>Create agent</h1>
      <p className="screen-description">
        Choose a role, instructions, and reusable assets.
      </p>
      <CrewProfileEditor assets={assets} />
    </section>
  );
}
