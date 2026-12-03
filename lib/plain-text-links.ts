type PlainTextSegment = { text: string; href?: string };

const candidate = /\b(?:https?:\/\/|www\.)[^\s<>"`]+/gi;
const closingPairs: Readonly<Record<string, string>> = {
  ")": "(",
  "]": "[",
  "}": "{",
};

export function plainTextLinks(text: string): PlainTextSegment[] {
  const segments: PlainTextSegment[] = [];
  let cursor = 0;
  for (const match of text.matchAll(candidate)) {
    const raw = match[0];
    const excessClosings: Record<string, number> = {};
    let end = raw.length;
    while (end > 0) {
      const last = raw[end - 1];
      if (!/[.,;:!?]/.test(last)) {
        const opening = closingPairs[last];
        if (!opening) break;
        excessClosings[last] ??=
          raw.split(last).length - raw.split(opening).length;
        if (excessClosings[last] <= 0) break;
        excessClosings[last]--;
      }
      end--;
    }
    const label = raw.slice(0, end);
    const href = /^www\./i.test(label) ? "https://" + label : label;
    if (!URL.canParse(href)) continue;
    if (match.index > cursor)
      segments.push({ text: text.slice(cursor, match.index) });
    segments.push({ text: label, href });
    cursor = match.index + label.length;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor) });
  return segments;
}
