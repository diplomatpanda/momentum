// Pure, bounded comparison helpers for the read-only vault embed manifest.
// The manifest remains schema v1; these fields are additive and disposable.

export const MAX_EMBED_RECONCILIATION = 256;

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function occurrenceKey(occurrence) {
  return `${occurrence?.sourceKey ?? ""}\u0000${occurrence?.occurrenceLocator ?? ""}`;
}

function sortOccurrences(first, second) {
  return (
    cmp(first.sourceKey ?? "", second.sourceKey ?? "") ||
    cmp(first.occurrenceLocator ?? "", second.occurrenceLocator ?? "")
  );
}

function metadataEqual(previous, current) {
  return (
    previous.status === current.status &&
    (previous.sha256 ?? null) === (current.sha256 ?? null) &&
    (previous.size ?? null) === (current.size ?? null) &&
    (previous.sourcePath ?? null) === (current.sourcePath ?? null) &&
    (previous.reason ?? null) === (current.reason ?? null) &&
    (previous.anchorStatus ?? null) === (current.anchorStatus ?? null) &&
    (previous.rawReference ?? null) === (current.rawReference ?? null) &&
    (previous.rawTarget ?? null) === (current.rawTarget ?? null) &&
    (previous.rawFragment ?? null) === (current.rawFragment ?? null) &&
    (previous.rawPipe ?? previous.rawLabel ?? null) ===
      (current.rawPipe ?? current.rawLabel ?? null) &&
    (previous.position ?? null) === (current.position ?? null) &&
    (previous.displayWidthPx ?? null) === (current.displayWidthPx ?? null) &&
    (previous.altText ?? null) === (current.altText ?? null) &&
    (previous.caption ?? null) === (current.caption ?? null)
  );
}

function summary(previous, current, reason, status) {
  return {
    sourceKey: current.sourceKey,
    occurrenceLocator: current.occurrenceLocator,
    position: current.position ?? null,
    status,
    reason,
    previousSourceChecksum: previous?.sourceChecksum ?? null,
    sourceChecksum: current.sourceChecksum ?? null,
    previousSha256: previous?.sha256 ?? null,
    sha256: current.sha256 ?? null,
    previousSize: previous?.size ?? null,
    size: current.size ?? null,
  };
}

/**
 * Compare one dry-run's authored attachment occurrences with a prior run.
 * This never chooses a replacement for missing/ambiguous metadata or when the
 * source note itself changed. Results are capped to keep review output safe.
 */
export function compareEmbedOccurrences(
  previousOccurrences,
  currentOccurrences,
  { limit = MAX_EMBED_RECONCILIATION } = {},
) {
  const boundedLimit =
    Number.isSafeInteger(limit) && limit >= 0
      ? Math.min(limit, MAX_EMBED_RECONCILIATION)
      : MAX_EMBED_RECONCILIATION;
  const previous = Array.isArray(previousOccurrences)
    ? [...previousOccurrences].sort(sortOccurrences)
    : [];
  const current = Array.isArray(currentOccurrences)
    ? [...currentOccurrences].sort(sortOccurrences)
    : [];
  const previousByKey = new Map();
  const duplicatePrevious = new Set();
  for (const item of previous) {
    const key = occurrenceKey(item);
    if (previousByKey.has(key)) duplicatePrevious.add(key);
    else previousByKey.set(key, item);
  }

  const result = {
    unchanged: [],
    replacements: [],
    review: [],
    truncated: false,
  };
  const add = (bucket, value) => {
    const total =
      result.unchanged.length +
      result.replacements.length +
      result.review.length;
    if (total >= boundedLimit) {
      result.truncated = true;
      return;
    }
    result[bucket].push(value);
  };

  for (const item of current) {
    const key = occurrenceKey(item);
    const prior = previousByKey.get(key);
    if (!prior) continue;
    if (duplicatePrevious.has(key)) {
      add("review", summary(prior, item, "duplicate-occurrence-key", "review"));
      continue;
    }
    if (prior.sourceChecksum !== item.sourceChecksum) {
      add("review", summary(prior, item, "source-checksum-changed", "review"));
      continue;
    }
    if (metadataEqual(prior, item)) {
      add("unchanged", summary(prior, item, "unchanged-checksum", "unchanged"));
      continue;
    }
    if (
      prior.status === "hashed" &&
      item.status === "hashed" &&
      prior.sha256 &&
      item.sha256 &&
      prior.sha256 !== item.sha256
    ) {
      add(
        "replacements",
        summary(prior, item, "changed-checksum", "replacement-proposed"),
      );
      continue;
    }
    add("review", summary(prior, item, "metadata-changed", "review"));
  }
  return result;
}
