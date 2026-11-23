/**
 * The M20 export/restore canonical JSON domain.
 *
 * Keep this module dependency-free so TypeScript callers can use the exact
 * same encoding as the export scripts without importing a database or a
 * Node-only implementation.
 */
function sortedKeys(value) {
  // Array#sort's comparator deliberately compares UTF-16 code units, which
  // is the ordering used by the original M20 implementation.
  return Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function canonicalJson(value) {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("nonfinite JSON number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    return `{${sortedKeys(value)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  throw new Error("unsupported JSON value");
}
