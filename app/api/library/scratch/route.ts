import { listScratchPage } from "../../../../lib/db/library";
import { libraryUnavailable } from "../../../../lib/db/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const rawOffset = Number(params.get("offset") ?? 0);
    const rawLimit = Number(params.get("limit") ?? 25);
    const sort = params.get("sort") ?? "newest";
    if (!Number.isSafeInteger(rawOffset) || rawOffset < 0)
      return Response.json(
        { error: "Invalid Scratch offset." },
        { status: 400 },
      );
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
    return Response.json(
      await listScratchPage({
        query: params.get("q") ?? undefined,
        offset: rawOffset,
        limit: rawLimit,
        sort,
      }),
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return libraryUnavailable();
  }
}
