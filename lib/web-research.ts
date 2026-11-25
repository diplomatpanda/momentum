import { createHash } from "node:crypto";

export type PublicWebResearch = {
  query: string;
  output: string;
  contentSha256: string;
};

export type PublicWebResearchEvent = {
  type: string;
  payload: Record<string, unknown>;
};

export function priorPublicWebResearch(
  query: string,
  events: PublicWebResearchEvent[],
) {
  const completed = events.find(
    (event) =>
      event.type === "web_research_completed" &&
      event.payload.query === query &&
      typeof event.payload.output === "string" &&
      typeof event.payload.contentSha256 === "string" &&
      createHash("sha256")
        .update(query)
        .update("\0")
        .update(event.payload.output)
        .digest("hex") === event.payload.contentSha256,
  );
  if (completed)
    return {
      status: "reusable" as const,
      result: {
        query,
        output: completed.payload.output as string,
        contentSha256: completed.payload.contentSha256 as string,
      },
    };
  if (events.some((event) => event.type === "web_research_started"))
    return { status: "interrupted" as const };
  return { status: "new" as const };
}

const MAX_OUTPUT_BYTES = 8_000;

export async function checkPublicWebResearchService(
  fetcher: typeof fetch = fetch,
) {
  const endpoint = process.env.MOMENTUM_PREVIEW_URL?.trim();
  if (!endpoint) return false;
  try {
    const response = await fetcher(new URL("/health", endpoint), {
      signal: AbortSignal.timeout(1_500),
      redirect: "error",
      headers: { accept: "application/json" },
    });
    const body = (await response.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    return response.ok && body?.status === "ok" && body.search === true;
  } catch {
    return false;
  }
}

/** Ask the isolated preview service for a bounded public-web search result. */
export async function searchPublicWeb(
  query: string,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<PublicWebResearch> {
  const endpoint = process.env.MOMENTUM_PREVIEW_URL?.trim();
  if (!endpoint) throw new Error("Public web search is not configured.");
  const normalized = query.trim().replace(/[\u0000-\u001f\u007f]/g, " ");
  if (!normalized || normalized.length > 300)
    throw new Error("The public web search query is invalid.");
  const response = await fetcher(new URL("/search", endpoint), {
    method: "POST",
    redirect: "error",
    signal,
    headers: {
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({ query: normalized }),
  });
  const payload = (await response.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (
    !response.ok ||
    payload?.ok !== true ||
    payload.query !== normalized ||
    typeof payload.output !== "string" ||
    Buffer.byteLength(payload.output, "utf8") > MAX_OUTPUT_BYTES ||
    typeof payload.contentSha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(payload.contentSha256)
  )
    throw new Error("Public web search is unavailable.");
  const checksum = createHash("sha256")
    .update(normalized)
    .update("\0")
    .update(payload.output)
    .digest("hex");
  if (checksum !== payload.contentSha256)
    throw new Error("Public web search returned an invalid result.");
  return {
    query: normalized,
    output: payload.output,
    contentSha256: checksum,
  };
}
