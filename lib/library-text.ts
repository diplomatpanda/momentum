/**
 * Return the readable portion of imported Markdown without changing the
 * canonical body stored for the Library item.
 *
 * Vault imports preserve the original text, including YAML frontmatter. Cards
 * and suggestions should lead with note content instead of metadata, while
 * detail pages can continue to show the exact source.
 */
export function stripInitialFrontmatter(value: string): string {
  const text = value.replace(/^\uFEFF/, "");
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return value;
  const closing = lines.findIndex(
    (line, index) => index > 0 && /^(?:---|\.\.\.)\s*$/.test(line),
  );
  if (
    closing < 0 ||
    !lines
      .slice(1, closing)
      .some((line) => /^[\w-]+[\w -]*:(?:\s|$)/.test(line))
  )
    return value;
  return lines
    .slice(closing + 1)
    .join("\n")
    .replace(/^\s+/, "");
}

export function readableLibraryExcerpt(value: string, limit = 800): string {
  return stripInitialFrontmatter(value).trim().slice(0, limit);
}
