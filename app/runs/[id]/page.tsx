import { notFound } from "next/navigation";
import Link from "next/link";
import { LibraryEnrichmentRun } from "../../../components/library-enrichment-run";
import { SimulationRun } from "../../../components/simulation-run";
import { isItemId } from "../../../lib/db/http";
import { getRunKind } from "../../../lib/db/enrichment-runs";
import { MovementRun } from "../../../components/movement-run";
import { UnsupportedRun } from "../../../components/unsupported-run";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Run detail" };

export default async function RunPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!isItemId(id)) notFound();
  let kind: Awaited<ReturnType<typeof getRunKind>> = null;
  try {
    kind = await getRunKind(id);
  } catch {
    // Keep the existing client-side unavailable state when the database is down.
  }
  return (
    <>
      <nav className="run-detail-navigation" aria-label="Run navigation">
        <Link className="simulation-previous-link" href="/runs">
          All runs
        </Link>
      </nav>
      {kind === "assistant_guide" ||
      kind === "assistant_guide_live" ||
      kind === "assistant_briefing" ||
      kind === "assistant_coordinator" ? (
        <MovementRun runId={id} />
      ) : kind === "unsupported" ? (
        <UnsupportedRun runId={id} />
      ) : kind === "library_enrichment" ? (
        <LibraryEnrichmentRun runId={id} />
      ) : (
        <SimulationRun runId={id} />
      )}
    </>
  );
}
