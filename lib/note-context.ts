export type AnchorStatus = "none" | "resolved" | "ambiguous" | "missing";

export type NoteContext = {
  status: AnchorStatus;
  lineNumber: number | null;
  line: string | null;
  context: string[];
};

export type SourceOccurrence = NoteContext & {
  status: "resolved" | "missing";
};

const MAX_CONTEXT_LINES = 5;
const MAX_CONTEXT_LINE_LENGTH = 1000;

function headingSlug(value: string) {
  return value
    .trim()
    .replace(/\s+#+\s*$/, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s+/g, "-");
}

function bounded(value: string) {
  return value.length > MAX_CONTEXT_LINE_LENGTH
    ? `${value.slice(0, MAX_CONTEXT_LINE_LENGTH - 1)}…`
    : value;
}

function window(lines: string[], index: number) {
  const start = Math.max(0, index - 2);
  const end = Math.min(lines.length, start + MAX_CONTEXT_LINES);
  return lines.slice(start, end).map(bounded);
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Match an authored Obsidian-style block (`^id`) or heading fragment without
 * guessing. Duplicate anchors are explicitly ambiguous. The returned strings
 * are plain text; callers must render them as text, never as HTML.
 */
export function findNoteAnchor(
  body: string,
  fragment: string | null,
): NoteContext {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  if (!fragment)
    return { status: "none", lineNumber: null, line: null, context: [] };

  const raw = fragment.trim().replace(/^#/, "");
  if (!raw)
    return { status: "missing", lineNumber: null, line: null, context: [] };
  const block = raw.startsWith("^");
  const key = block ? raw.slice(1).trim() : headingSlug(raw);
  const matches: number[] = [];
  lines.forEach((line, index) => {
    if (block) {
      if (new RegExp(`(?:^|\\s)\\^${escapeRegExp(key)}(?:\\s|$)`).test(line))
        matches.push(index);
      return;
    }
    const heading = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading && headingSlug(heading[1]) === key) matches.push(index);
  });
  if (matches.length !== 1) {
    return {
      status: matches.length ? "ambiguous" : "missing",
      lineNumber: null,
      line: null,
      context: [],
    };
  }
  const index = matches[0];
  return {
    status: "resolved",
    lineNumber: index + 1,
    line: bounded(lines[index]),
    context: window(lines, index),
  };
}

/** Return only a bounded plain-text window around a stable line locator. */
export function findNoteOccurrence(
  body: string,
  locator: string,
): SourceOccurrence {
  const match = /^line:(\d+)(?::(\d+))?$/.exec(locator.trim());
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const lineNumber = match ? Number(match[1]) : NaN;
  if (
    !Number.isSafeInteger(lineNumber) ||
    lineNumber < 1 ||
    lineNumber > lines.length
  ) {
    return { status: "missing", lineNumber: null, line: null, context: [] };
  }
  const index = lineNumber - 1;
  return {
    status: "resolved",
    lineNumber,
    line: bounded(lines[index]),
    context: window(lines, index),
  };
}
