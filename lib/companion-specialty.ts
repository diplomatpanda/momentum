export function matchingSpecialties(
  title: string,
  specialties: readonly string[],
) {
  const terms = new Set(title.toLowerCase().match(/[\p{L}\p{N}]+/gu));
  return specialties.filter((value) =>
    value
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .some((term) => term.length > 2 && terms.has(term)),
  );
}
