import { notFound } from "next/navigation";
import { SimulationRun } from "../../../components/simulation-run";
import { isItemId } from "../../../lib/db/http";

export const dynamic = "force-dynamic";

export default async function RunPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!isItemId(id)) notFound();
  return <SimulationRun runId={id} />;
}
