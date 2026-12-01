import { getDb } from "./client";
import { WorkspaceError } from "../workspace";

const privateHost = (hostname: string) => {
  const host = hostname.toLowerCase().replace(/[\[\]]/g, "");
  if (host === "localhost" || host.endsWith(".local") || host === "::1")
    return true;
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host))
    return true;
  const match = host.match(/^172\.(\d{1,3})\./);
  return Boolean(match && Number(match[1]) >= 16 && Number(match[1]) <= 31);
};

function safeNativeLink(value: string | null) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !privateHost(url.hostname)
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

/** Retained as a compatibility helper; native readers never load an iframe. */
export function approvedReviewReaderUrl(
  value: string | null,
  preview?: {
    status: string;
    sourceUrl: string;
    finalUrl: string | null;
  } | null,
) {
  if (
    !preview ||
    preview.status !== "ready" ||
    preview.sourceUrl !== value ||
    !preview.finalUrl
  )
    return null;
  if (!value || !value.startsWith("https://")) return null;
  const sourceUrl = new URL(value);
  if (
    [...sourceUrl.searchParams.keys()].some((key) =>
      /(?:token|key|secret|password|passwd|auth|signature|sig|credential|session|code)/i.test(
        key,
      ),
    )
  )
    return null;
  if (
    /(?:^|\/)(?:token|api[-_]?key|secret|session|auth)(?:\/|$)/i.test(
      sourceUrl.pathname,
    )
  )
    return null;
  try {
    const finalUrl = new URL(preview.finalUrl);
    const host = finalUrl.hostname.toLowerCase();
    if (
      finalUrl.protocol !== "https:" ||
      finalUrl.username ||
      finalUrl.password ||
      finalUrl.port ||
      privateHost(host) ||
      /^[0-9a-f:.]+$/i.test(host) ||
      /^\d+(?:\.\d+){3}$/.test(host)
    )
      return null;
    return finalUrl.toString();
  } catch {
    return null;
  }
}

async function readNativeReview(itemId: string) {
  const { sql } = getDb();
  const [row] = await sql`
    SELECT i.id, i.content_item_id, i.raw_text, i.state,
           c.title, c.body, c.original_url
    FROM movement_review_items i
    JOIN content_items c ON c.owner_key=i.owner_key AND c.id=i.content_item_id
    WHERE i.owner_key='local' AND i.id=${itemId} AND i.state <> 'deleted'
      AND c.status='active'
  `;
  if (!row) return null;
  const body = String(row.body ?? row.raw_text ?? "");
  const rawBytes = Buffer.from(body, "utf8");
  return {
    id: String(row.id),
    contentItemId: String(row.content_item_id),
    title: String(row.title ?? "Review item"),
    body:
      rawBytes.byteLength <= 32_768
        ? body
        : rawBytes.subarray(0, 32_768).toString("utf8"),
    openUrl: safeNativeLink(
      row.original_url == null ? null : String(row.original_url),
    ),
  };
}

function nativeReader(item: Awaited<ReturnType<typeof readNativeReview>>) {
  if (!item) return null;
  return {
    item: { id: item.id, contentItemId: item.contentItemId },
    reader: {
      mode: "native-text" as const,
      url: null,
      embedAvailable: false,
      requiresClick: false,
      openUrl: item.openUrl,
      fallbackUrl: `/library/${item.contentItemId}`,
      framePolicy: null,
      assistantInput: "review-text-only" as const,
    },
    preview: null,
    text: item.body,
    title: item.title,
  };
}

export async function getMovementReviewReader(itemId: string) {
  return nativeReader(await readNativeReview(itemId));
}

export async function openMovementReviewReader(itemId: string) {
  return nativeReader(await readNativeReview(itemId));
}

export async function refreshMovementReviewReader(
  itemId: string,
  requestId: string,
  signal?: AbortSignal,
) {
  void requestId;
  void signal;
  const result = await getMovementReviewReader(itemId);
  if (!result) throw new WorkspaceError("Review item not found.", 404);
  return result;
}
