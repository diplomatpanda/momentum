import { notFound } from "next/navigation";
import Link from "next/link";
import { LibraryEnrichmentRun } from "../../../components/library-enrichment-run";
import { SimulationRun } from "../../../components/simulation-run";
import { isItemId } from "../../../lib/db/http";
import {
  getRunKind,
  getRetainedRunMetadata,
} from "../../../lib/db/enrichment-runs";
import { MovementRun } from "../../../components/movement-run";
import { UnsupportedRun } from "../../../components/unsupported-run";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Run detail" };

export default async function RunPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ list?: string }>;
}) {
  const { id } = await params;
  const { list } = await searchParams;
  const back =
    typeof list === "string"
      ? "/runs?" + new URLSearchParams(list).toString()
      : "/runs";
  if (!isItemId(id)) notFound();
  let kind: Awaited<ReturnType<typeof getRunKind>> = null;
  let metadata: Awaited<ReturnType<typeof getRetainedRunMetadata>> = null;
  try {
    kind = await getRunKind(id);
    if (kind === "unsupported") metadata = await getRetainedRunMetadata(id);
  } catch {
    return (
      <main className="workspace-panel">
        <h1>Run unavailable</h1>
        <p role="alert">The run could not be loaded.</p>
        <a className="secondary-button" href={"/runs/" + id}>
          Try again
        </a>
        <Link href={back}>All runs</Link>
      </main>
    );
  }
  if (!kind) notFound();
  return (
    <>
      <nav className="run-detail-navigation" aria-label="Run navigation">
        <Link className="simulation-previous-link" href={back}>
          All runs
        </Link>
      </nav>
      {kind === "assistant_guide" ||
      kind === "assistant_guide_live" ||
      kind === "assistant_briefing" ||
      kind === "assistant_coordinator" ? (
        <MovementRun runId={id} />
      ) : kind === "unsupported" ? (
        <UnsupportedRun runId={id} metadata={metadata} />
      ) : kind === "library_enrichment" ? (
        <LibraryEnrichmentRun runId={id} />
      ) : (
        <SimulationRun runId={id} list={list} />
      )}
    </>
  );
}
