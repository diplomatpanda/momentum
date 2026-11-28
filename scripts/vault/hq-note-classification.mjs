const SUBTYPES = [
  "journal",
  "memory",
  "person",
  "runbook",
  "reference",
  "tool",
  "gallery",
  "resource",
  "link",
];

function lower(value) {
  return String(value ?? "").toLocaleLowerCase("en-US");
}

function values(value) {
  return (Array.isArray(value) ? value : [value])
    .map((item) => lower(item).replace(/^#+/u, "").trim())
    .filter(Boolean);
}

function hasMedia(body) {
  return /!?(?:\[\[[^\]]+\.(?:png|jpe?g|gif|webp|heic)\]\]|!\[[^\]]*\]\([^)]*\))/iu.test(
    String(body ?? ""),
  );
}

/**
 * Derive the displayed Note subtypes from authored metadata and source shape.
 * Authored references remain available to the graph importer, while the Link
 * subtype is reserved for explicit links and saved URLs.
 */
export function classifyNote({
  relativePath = "",
  title = "",
  fields = {},
  body = "",
  archived = false,
  mediaCount = 0,
} = {}) {
  const pathLower = lower(relativePath);
  const explicit = new Set(
    values(fields.tags)
      .concat(values(fields.type), values(fields.format))
      .filter((value) => SUBTYPES.includes(value) || value === "inspiration"),
  );
  const subtypes = new Set();
  if (archived) subtypes.add("archived");
  if (explicit.has("journal") || pathLower.includes("journal"))
    subtypes.add("journal");
  if (
    explicit.has("memory") ||
    pathLower.includes("memory") ||
    pathLower.includes("memories")
  )
    subtypes.add("memory");
  if (
    explicit.has("person") ||
    pathLower.includes("person") ||
    pathLower.includes("people") ||
    pathLower.includes("network")
  )
    subtypes.add("person");
  if (explicit.has("runbook") || pathLower.includes("runbook"))
    subtypes.add("runbook");

  const namedReference =
    explicit.has("reference") ||
    pathLower.includes("style ref") ||
    /(?:^|[\\/])references?(?:[\\/]|$)/iu.test(pathLower);
  if (namedReference) subtypes.add("reference");

  const media = Number(mediaCount) > 0 || hasMedia(body);
  const gallery = explicit.has("gallery") || media;
  if (gallery) subtypes.add("gallery");

  const savedUrl =
    Boolean(fields.url) ||
    Boolean(fields.original_url) ||
    /^https?:\/\//iu.test(String(title));
  if (explicit.has("link") || savedUrl) subtypes.add("link");
  if (explicit.has("tool")) subtypes.add("tool");

  const resource =
    explicit.has("resource") ||
    explicit.has("tool") ||
    explicit.has("gallery") ||
    explicit.has("link") ||
    explicit.has("inspiration") ||
    namedReference ||
    gallery ||
    savedUrl ||
    pathLower.includes("attachment");
  if (resource) subtypes.add("resource");
  if (!subtypes.size) subtypes.add("note");
  return [...subtypes].sort();
}

/** Convert the preview's classification into persisted subtype tags. */
export function noteSubtypeTags(subtypes = [], fields = {}) {
  const explicit = new Set(
    values(fields.type)
      .concat(values(fields.format))
      .filter((value) => SUBTYPES.includes(value)),
  );
  const selected = new Set(
    [...subtypes]
      .map((value) => lower(value))
      .filter((value) => SUBTYPES.includes(value)),
  );
  for (const subtype of explicit) selected.add(subtype);
  return [...selected].sort().map((subtype) => `subtype:${subtype}`);
}
