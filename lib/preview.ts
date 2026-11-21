const failureCodes = [
  "invalid_url",
  "host_not_allowed",
  "private_address",
  "unsupported_content",
  "too_large",
  "timeout",
  "network_error",
  "http_error",
  "busy",
] as const;
type PreviewFailureCode = (typeof failureCodes)[number];

export type PreviewFetchResult =
  | {
      ok: true;
      sourceUrl: string;
      finalUrl: string;
      title: string | null;
      excerpt: string | null;
      contentSha256: string;
    }
  | { ok: false; code: PreviewFailureCode; message: string };

function unavailable(message: string): PreviewFetchResult {
  return { ok: false, code: "network_error", message };
}

/** The web process sends the saved URL to the isolated service. */
export async function fetchPreview(
  source: string,
  requestSignal?: AbortSignal,
): Promise<PreviewFetchResult> {
  const endpoint = process.env.MOMENTUM_PREVIEW_URL?.trim();
  if (!endpoint)
    return unavailable("Source preview service is not configured.");
  const deadline = AbortSignal.timeout(6000);
  const signal = requestSignal
    ? AbortSignal.any([deadline, requestSignal])
    : deadline;
  try {
    const response = await fetch(new URL("/preview", endpoint), {
      method: "POST",
      redirect: "error",
      signal,
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ url: source }),
    });
    const result = (await response.json()) as PreviewFetchResult | null;
    if (
      result?.ok === false &&
      failureCodes.includes(result.code) &&
      typeof result.message === "string" &&
      result.message.length <= 160
    )
      return result;
    if (
      response.ok &&
      result?.ok === true &&
      result.sourceUrl === source &&
      typeof result.finalUrl === "string" &&
      new URL(result.finalUrl).protocol === "https:" &&
      (result.title === null ||
        (typeof result.title === "string" && result.title.length <= 240)) &&
      (result.excerpt === null ||
        (typeof result.excerpt === "string" && result.excerpt.length <= 800)) &&
      typeof result.contentSha256 === "string" &&
      /^[a-f0-9]{64}$/.test(result.contentSha256)
    )
      return result;
    return unavailable("Preview service returned an invalid response.");
  } catch {
    return signal.aborted
      ? {
          ok: false,
          code: "timeout",
          message: "Preview service did not respond in time.",
        }
      : unavailable("Preview service could not be reached.");
  }
}
