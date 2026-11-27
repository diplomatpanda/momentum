import Link from "next/link";
import { ScreenHeading } from "../../components/screens";
import {
  MovementWorkspace,
  type MovementMode,
} from "../../components/movement-workspace";
import { getMovementHistory } from "../../lib/db/movement-live";

export const dynamic = "force-dynamic";
export const metadata = { title: "Momentum · Movement" };
export default async function MovementPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const modeValue = params.mode;
  const requestedMode = Array.isArray(modeValue) ? modeValue[0] : modeValue;
  const mode: MovementMode =
    requestedMode === "briefing" || requestedMode === "coordinator"
      ? requestedMode
      : "guide";
  const previousRunValue = params.previousRunId ?? params.runId;
  const previousRunId = Array.isArray(previousRunValue)
    ? previousRunValue[0]
    : previousRunValue;
  let requests: Awaited<ReturnType<typeof getMovementHistory>> = [];
  let historyUnavailable = false;
  try {
    requests = await getMovementHistory(mode);
  } catch {
    historyUnavailable = true;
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
        action={
          <Link className="secondary-button" href="/movement/review">
            Review imported records
          </Link>
        }
      />
      <MovementWorkspace
        initialRequests={requests}
        initialHistoryUnavailable={historyUnavailable}
        initialMode={mode}
        previousRunId={previousRunId}
      />
    </section>
  );
}
