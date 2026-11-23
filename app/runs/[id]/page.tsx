import { notFound } from "next/navigation";
import Link from "next/link";
import { LibraryEnrichmentRun } from "../../../components/library-enrichment-run";
import { SimulationRun } from "../../../components/simulation-run";
import { isItemId } from "../../../lib/db/http";
import { getRunKind } from "../../../lib/db/enrichment-runs";

export const dynamic = "force-dynamic";

export default async function RunPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!isItemId(id)) notFound();
  let kind: "quest" | "library_enrichment" | null = null;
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
      {kind === "library_enrichment" ? (
        <LibraryEnrichmentRun runId={id} />
      ) : (
        <SimulationRun runId={id} />
      )}
    </>
  );
}
