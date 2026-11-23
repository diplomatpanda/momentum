import { getPortfolio } from "../../../lib/db/portfolio";
import { workspaceUnavailable } from "../../../lib/db/http";
import type { PortfolioOrder } from "../../../lib/portfolio";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const rawOrder = url.searchParams.get("order") ?? "priority";
  const order: PortfolioOrder = [
    "priority",
    "target_start",
    "updated",
  ].includes(rawOrder)
    ? (rawOrder as PortfolioOrder)
    : "priority";
  const includeArchived = url.searchParams.get("archived") === "true";
  try {
    return Response.json(await getPortfolio(order, includeArchived), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return workspaceUnavailable();
  }
}
