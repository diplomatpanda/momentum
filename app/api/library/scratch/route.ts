import { listScratchPage } from "../../../../lib/db/library";
import { isItemId, libraryUnavailable } from "../../../../lib/db/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const rawLimit = Number(params.get("limit") ?? 25);
    const sort = params.get("sort") ?? "newest";
    if (!Number.isSafeInteger(rawLimit) || rawLimit < 1 || rawLimit > 100)
      return Response.json(
        { error: "Invalid Scratch page size." },
        { status: 400 },
      );
    if (sort !== "newest" && sort !== "oldest")
      return Response.json(
        { error: "Invalid Scratch order." },
        { status: 400 },
      );
    const rawAfter = params.get("after");
    let after: { capturedAt: string; id: string } | undefined;
    if (rawAfter) {
      const separator = rawAfter.lastIndexOf("|");
      const capturedAt = rawAfter.slice(0, separator);
      const id = rawAfter.slice(separator + 1);
      if (
        separator < 1 ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(capturedAt) ||
        !isItemId(id)
      )
        return Response.json(
          { error: "Invalid Scratch cursor." },
          { status: 400 },
        );
      after = { capturedAt, id };
    }
    return Response.json(
      await listScratchPage({
        query: params.get("q") ?? undefined,
        limit: rawLimit,
        sort,
        after,
      }),
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return libraryUnavailable();
  }
}
