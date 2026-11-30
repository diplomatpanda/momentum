export function literalSearchMatch(query: string) {
  return new RegExp(query.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"), "iu");
}

export function searchExcerpt(text: string | null | undefined, query: string) {
  if (!text || !query.trim()) return undefined;
  const match = literalSearchMatch(query).exec(text);
  if (!match) return undefined;
  const start = Math.max(0, match.index - 40);
  const end = Math.min(text.length, start + 128);
  const excerpt = text.slice(start, end).trim().replace(/\s+/g, " ");
  return (start ? "…" : "") + excerpt + (end < text.length ? "…" : "");
}
