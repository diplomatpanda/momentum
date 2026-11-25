import { getDb } from "./client";
import {
  getLibraryPreview,
  beginLibraryPreview,
  saveLibraryPreview,
} from "./previews";
import { fetchPreview } from "../preview";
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

const ipLiteral = (hostname: string) =>
  /^[0-9a-f:.]+$/i.test(hostname) || /^\d+(?:\.\d+){3}$/.test(hostname);

const sensitiveQuery = (url: URL) =>
  [...url.searchParams.keys()].some((key) =>
    /(?:token|key|secret|password|passwd|auth|signature|sig|credential|session|code)/i.test(
      key,
    ),
  );
const sensitivePath = (url: URL) =>
  /(?:^|\/)(?:token|api[-_]?key|secret|session|auth)(?:\/|$)/i.test(
    url.pathname,
  );

function safeExternalUrl(value: string | null) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      privateHost(url.hostname) ||
      sensitiveQuery(url) ||
      sensitivePath(url)
    )
      return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** Embed only a successful, HTTPS, same-source preview approved by the reader service. */
export function approvedReviewReaderUrl(
  value: string | null,
  preview?: {
    status: string;
    sourceUrl: string;
    finalUrl: string | null;
  } | null,
) {
  const source = safeExternalUrl(value);
  if (
    !source ||
    !preview ||
    preview.status !== "ready" ||
    preview.sourceUrl !== source ||
    !preview.finalUrl
  )
    return null;
  try {
    const finalUrl = new URL(preview.finalUrl);
    if (
      finalUrl.protocol !== "https:" ||
      finalUrl.username ||
      finalUrl.password ||
      finalUrl.port ||
      ipLiteral(finalUrl.hostname) ||
      privateHost(finalUrl.hostname)
    )
      return null;
    return finalUrl.toString();
  } catch {
    return null;
  }
}

async function readReviewLink(itemId: string) {
  const { sql } = getDb();
  const [row] = await sql`
    SELECT i.id,i.content_item_id,i.raw_text,i.state,c.title,c.original_url
    FROM movement_review_items i
    JOIN content_items c ON c.owner_key=i.owner_key AND c.id=i.content_item_id
    WHERE i.owner_key='local' AND i.id=${itemId} AND i.state <> 'deleted'
      AND c.status='active'
  `;
  if (!row) return null;
  const originalUrl =
    row.original_url == null ? null : String(row.original_url);
  const rawText = String(row.raw_text);
  const rawBytes = Buffer.from(rawText, "utf8");
  return {
    id: String(row.id),
    contentItemId: String(row.content_item_id),
    title: String(row.title || "Review item"),
    rawText:
      rawBytes.byteLength <= 32_768
        ? rawText
        : rawBytes.subarray(0, 32_768).toString("utf8"),
    originalUrl,
    embedUrl: null,
    openUrl: safeExternalUrl(originalUrl),
    fallbackUrl: `/library/${String(row.content_item_id)}`,
  };
}

export async function getMovementReviewReader(itemId: string) {
  const item = await readReviewLink(itemId);
  if (!item) return null;
  const preview = await getLibraryPreview(item.contentItemId);
  const embedUrl = approvedReviewReaderUrl(
    item.originalUrl,
    preview
      ? {
          status: preview.status,
          sourceUrl: preview.sourceUrl,
          finalUrl: preview.finalUrl,
        }
      : null,
  );
  return {
    item: { id: item.id, contentItemId: item.contentItemId },
    reader: {
      mode: embedUrl ? "iframe" : "fallback",
      // The UI must keep the iframe unloaded until the owner clicks. The
      // URL is already provider-approved, but no frame network request occurs
      // on this passive GET.
      url: embedUrl,
      embedAvailable: Boolean(embedUrl),
      requiresClick: Boolean(embedUrl),
      openUrl: item.openUrl,
      fallbackUrl: item.fallbackUrl,
      framePolicy: {
        sandbox: "",
        referrerPolicy: "no-referrer",
        clickToLoad: true,
        networkIsolation:
          "Browser iframe network cannot be server-fenced; use the bounded server preview when isolation is required.",
      },
      // The frame is a presentation aid only. It never becomes assistant input.
      assistantInput: "review-excerpt-only" as const,
    },
    preview: preview
      ? {
          sourceUrl: safeExternalUrl(preview.sourceUrl),
          finalUrl: embedUrl ? preview.finalUrl : null,
          title: preview.title,
          excerpt: preview.excerpt,
          status: preview.status,
          contentSha256: preview.contentSha256,
          fetchedAt: preview.fetchedAt?.toISOString() ?? null,
        }
      : null,
  };
}

export async function openMovementReviewReader(itemId: string) {
  const item = await readReviewLink(itemId);
  if (!item) return null;
  const preview = await getLibraryPreview(item.contentItemId);
  const embedUrl = approvedReviewReaderUrl(
    item.originalUrl,
    preview
      ? {
          status: preview.status,
          sourceUrl: preview.sourceUrl,
          finalUrl: preview.finalUrl,
        }
      : null,
  );
  const reader = await getMovementReviewReader(itemId);
  return reader
    ? {
        ...reader,
        reader: {
          ...reader.reader,
          url: embedUrl,
          requiresClick: false,
        },
      }
    : null;
}

export async function refreshMovementReviewReader(
  itemId: string,
  requestId: string,
  signal?: AbortSignal,
) {
  const item = await readReviewLink(itemId);
  if (!item) throw new WorkspaceError("Review item not found.", 404);
  if (!item.originalUrl || !item.openUrl)
    throw new WorkspaceError(
      "This Review item has no approved external link.",
      400,
    );
  if (
    !(await beginLibraryPreview(
      item.contentItemId,
      item.originalUrl,
      requestId,
    ))
  )
    throw new WorkspaceError("The saved Review item changed.", 409);
  const result = await fetchPreview(item.originalUrl, signal);
  const preview = await saveLibraryPreview(
    item.contentItemId,
    item.originalUrl,
    requestId,
    result,
  );
  if (!preview)
    throw new WorkspaceError("This reader request was replaced.", 409);
  return getMovementReviewReader(itemId);
}
