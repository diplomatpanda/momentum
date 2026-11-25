import { createHash } from "node:crypto";

export type MovementReviewEntry = {
  occurrenceKey: string;
  position: number;
  rawText: string;
  checked: boolean;
  unresolvedReference: boolean;
  originalUrl: string | null;
};

export type MovementReviewParse = {
  formatVersion: "movement-review-v1";
  sourceChecksum: string;
  entries: MovementReviewEntry[];
};

export const MAX_MOVEMENT_REVIEW_ENTRIES = 500;

function safeUrl(text: string) {
  const value = text.trim();
  try {
    const url = new URL(value);
    return !url.username &&
      !url.password &&
      (url.protocol === "http:" || url.protocol === "https:")
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export function extractOriginalUrl(text: string) {
  const markdown = text.match(/\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/i)?.[1];
  if (markdown) return safeUrl(markdown);
  const autolink = text.match(/<(https?:\/\/[^>\s]+)>/i)?.[1];
  if (autolink) return safeUrl(autolink);
  const bare = text.match(/(?:^|\s)(https?:\/\/[^\s)]+)(?:$|\s)/i)?.[1];
  return bare ? safeUrl(bare.replace(/[.,;:!?]+$/, "")) : null;
}

/**
 * Parse authored list syntax only. Query-looking text is never evaluated. A
 * line is an entry when it begins with a bullet, a numbered marker, or a
 * checkbox marker; all remaining text is retained byte-for-byte apart from
 * the list marker and surrounding whitespace.
 */
export function parseMovementReviewSource(source: string): MovementReviewParse {
  const sourceChecksum = createHash("sha256")
    .update(source, "utf8")
    .digest("hex");
  const entries: MovementReviewEntry[] = [];
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  let fenced = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const match = line.match(
      /^\s*(?:(?:[-*+]\s+)|(?:\d+[.)]\s+))(?:(\[[ xX]\])\s+)?(.*?)\s*$/,
    );
    if (!match) continue;
    const rawText = match[2] ?? "";
    if (!rawText) continue;
    const checked = match[1]?.toLowerCase() === "[x]";
    const position = entries.length + 1;
    // The occurrence key is stable for the same source version and authored
    // order, while repeated text remains distinct.
    const occurrenceKey = `line-${position}`;
    entries.push({
      occurrenceKey,
      position,
      rawText,
      checked,
      originalUrl: extractOriginalUrl(rawText),
      unresolvedReference:
        /\[\[[^\]]+\]\]/.test(rawText) ||
        /\[[^\]]+\]\((?!https?:\/\/)[^)]*\)/i.test(rawText),
    });
  }
  return { formatVersion: "movement-review-v1", sourceChecksum, entries };
}

export function reviewSourceFingerprint(
  sourceId: string,
  checksum: string,
  version: number,
) {
  return createHash("sha256")
    .update(`${sourceId}\u001f${checksum}\u001f${version}`, "utf8")
    .digest("hex");
}
