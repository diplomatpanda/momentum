export const MAX_TAG_LENGTH = 40;
export const MAX_TAGS = 12;

export class TagValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TagValidationError";
  }
}

/** Normalize user-authored labels at the API boundary. */
export function normalizeTags(input: unknown): string[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input))
    throw new TagValidationError("Tags must be an array of labels.");

  const normalized = new Set<string>();
  for (const value of input) {
    if (typeof value !== "string")
      throw new TagValidationError("Each tag must be text.");
    if (/\p{Cc}/u.test(value))
      throw new TagValidationError("Tags cannot contain control characters.");
    const tag = value.trim().replace(/\s+/gu, " ").toLowerCase();
    if (!tag) continue;
    if (tag.length > MAX_TAG_LENGTH)
      throw new TagValidationError(
        `Tags must be ${MAX_TAG_LENGTH} characters or fewer.`,
      );
    normalized.add(tag);
  }
  if (normalized.size > MAX_TAGS)
    throw new TagValidationError(`Use no more than ${MAX_TAGS} tags.`);
  return [...normalized].sort((a, b) => a.localeCompare(b));
}
